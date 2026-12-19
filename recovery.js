// Local checkpoints. History and the change it protects use the same transaction.
const HISTORY_LIMIT = 50;
const isBlogRow = row => !!(row && (row.encrypted || row.category === 'journal'));
function checkpoint(tx, row, reason) {
  if (!row || row.category === '__meta__' || row.deleted_at) return;
  if (isBlogRow(row) && (!row.encrypted || row.content || row.title || row.tags?.length)) return;
  const store = tx.objectStore('history');
  const read = store.get(row.id);
  read.onsuccess = () => {
    const versions = read.result?.versions || [];
    if (canonical(versions[0]?.row) === canonical(row)) return;
    versions.unshift({at:new Date().toISOString(),reason,row});
    store.put({id:row.id, versions:versions.slice(0,HISTORY_LIMIT)});
  };
}

let draftSession = null;
const draftSaves = new Map();
const photoWrites = new WeakMap();
function draftKey(id, blog) { return (blog?'blog:':'note:') + id; }
function draftStatus(session,label) {
  if (session !== draftSession) return;
  const el=document.getElementById(session.edit?'readerTopMeta':'composerEditHint');
  if (el) {
    el.style.display=label?'block':'none';
    el.textContent=label;
  }
}
function captureDraft(s) {
  const body=document.getElementById(s.edit?'readerEditBody':'composerInput');
  const title=document.getElementById(s.edit?'readerEditTitle':'composerTitleInput');
  if (!body || !title) return null;
  const filing=s.edit || s.blog ? {} : {
    folder:document.getElementById('composeFolder').value,
    published:document.getElementById('composePublished').checked,
    task:composerCat!=='secret' && document.getElementById('composeTask').checked
  };
  return {...filing,allowAI:!s.edit&&!!document.getElementById("mi-auto")?.checked,title:title.value,body:body.value,expanded:!s.edit && longMode(),cursor:body.selectionStart??body.value.length,
    cat:s.edit?readerState.cat:composerCat,tags:s.edit?[...readerState.tags]:[],
    base:s.edit?readerState.base?.updated_at:null,images:[...(s.edit?readerState.images:draftImages)]};
}
function draftFingerprint(d) {
  return JSON.stringify({...d,cursor:0,images:d.images.map(im=>im.hash)});
}
async function draftPhoto(im,blog) {
  if (!im.blob) { const {url,existing,...meta}=im; return meta; }
  if (!photoWrites.has(im)) {
    const write=storeAttachment(im,blog);
    photoWrites.set(im,write);
    write.catch(()=>photoWrites.delete(im));
  }
  return photoWrites.get(im);
}
function deleteDraft(id) {
  return new Promise((resolve,reject)=>{
    const tx=idb.transaction('drafts','readwrite');
    tx.objectStore('drafts').delete(id);
    tx.oncomplete=resolve;
    tx.onabort=()=>reject(tx.error);
  });
}
function queueDraft(s,func) {
  const task=(draftSaves.get(s.key)||Promise.resolve()).catch(()=>{}).then(func);
  draftSaves.set(s.key,task);
  const done=()=>{if(draftSaves.get(s.key)===task)draftSaves.delete(s.key)};
  task.then(done,done);
  return task;
}
function scheduleDraft() {
  const s=draftSession;
  if (!s?.ready || s.saving) return;
  s.dirty=true;
  clearTimeout(s.timer);
  draftStatus(s,'正在存草稿…');
  s.timer=setTimeout(()=>flushDraft(s),450);
}
async function flushDraft(s=draftSession) {
  if (!s || s!==draftSession || !s.ready || s.saving) return true;
  if (s.readError) return !s.dirty;
  clearTimeout(s.timer);
  const data=captureDraft(s);
  if (!data) return false;
  const key=s.blog?blogCryptoKey:null;
  if (s.blog && !key) return false;
  const sig=draftFingerprint(data);
  if (!s.dirty && sig===s.last && data.cursor===s.lastCursor) return true;
  s.dirty=false;
  // Capture the key and start sealing new photos before a lock clears the editor.
  const originalRow=s.edit?readerState.base:null;
  // A new ordinary photo lives only in its draft until the destination is known.
  // Switching to Blog can then replace the draft without leaving an unsealed media row.
  const media=Promise.all(data.images.map(im=>{
    if (!s.edit && !s.blog && im.blob) {
      const {url,existing,...photo}=im;
      return photo;
    }
    return draftPhoto(im,s.blog);
  }));
  media.catch(()=>{});
  try {
    await queueDraft(s,async()=>{
      if (sig===s.original || (!s.edit && !data.body && !data.title && !data.images.length)) {
        await deleteDraft(s.key);
        s.recordAt=undefined;
      } else {
        data.images=await media;
        if (s.seedHash) data.seedHash=s.seedHash;
        if (originalRow) data.baseHash=await digestRow(originalRow);
        const value=s.blog?await aesEncryptJSON(key,data):data;
        const at=new Date().toISOString();
        await idbPut('drafts',{id:s.key,note:s.id,blog:s.blog,at,value});
        s.recordAt=at;
      }
      s.last=sig;
    });
    s.lastCursor=data.cursor;
    if (!s.dirty) draftStatus(s,sig===s.original?'未修改':'草稿已存本机');
    return true;
  } catch (_) {
    s.dirty=true;
    draftStatus(s,'保存失败 · 请勿关闭');
    return false;
  }
}
async function readDraft(record,key) {
  if (!record?.blog) return record?.value;
  if (!key) throw Error('Blog 已锁定');
  return aesDecryptJSON(key,record.value.iv,record.value.ct);
}
async function beginDraft(id,blog,edit) {
  const s={id,blog,edit,key:draftKey(id,blog),ready:false};
  draftSession=s;
  const start=captureDraft(s);
  const initial=draftFingerprint(start);
  s.original=s.last=initial;
  if (!edit && (start.body || start.title)) s.original=s.last='';
  const key=blogCryptoKey;
  try {
    // V14 kept the original text in localStorage. Remember which text
    // was migrated, without discarding it or appending it on each reload.
    if (!edit && !blog && start.body) s.seedHash=await digestRow(start.body);
    await draftSaves.get(s.key);
    const record=await idbGet('drafts',s.key);
    if (record && record.blog!==blog) throw Error('草稿类型不匹配');
    s.recordAt=record?.at;
    const data=await readDraft(record,key);
    if (s!==draftSession || (blog && key!==blogCryptoKey)) return;
    if (data) {
      const imgs=await Promise.all(data.images.map(async im=>{
        const url=im.sealed?await blogPhotoURL(im.hash):
          im.blob?URL.createObjectURL(im.blob):await getMediaObjectURL(im.hash);
        return {...im,url,existing:true};
      }));
      const diverged=edit && (data.baseHash ? data.baseHash!==await digestRow(readerState.base) : data.base!==readerState.base.updated_at);
      if (s!==draftSession || (blog && key!==blogCryptoKey)) return;
      if (draftFingerprint(captureDraft(s))!==initial) return;
      const body=document.getElementById(edit?'readerEditBody':'composerInput');
      document.getElementById(edit?'readerEditTitle':'composerTitleInput').value=data.title;
      const appendSeed=s.seedHash && s.seedHash!==data.seedHash && start.body!==data.body;
      body.value=appendSeed ? data.body+'\n'+start.body : data.body;
      s.cursor=data.cursor;
      if (edit) {
        readerState.tags=data.tags;
        readerState.cat=blog?'journal':normalizeCat(data.cat);
        readerState.images=imgs;
        if (diverged) readerState.base={...readerState.base,updated_at:data.base,restoredDraft:true};
        const c=CATS[readerState.cat];
        document.getElementById('readerEditCatLabel').textContent=c.label;
        document.getElementById('readerEditCatDot').style.background=c.color;
        rerenderReaderTagSection();
      } else {
        if(data.allowAI===false&&document.getElementById('mi-auto'))document.getElementById('mi-auto').checked=false;
        setLongMode(!!data.expanded,false);
        if(!blog){
          document.getElementById('composeFolder').value=data.folder||'';
          document.getElementById('composePublished').checked=!!data.published;
          document.getElementById('composeTask').checked=data.task===true && data.cat!=='secret';
        }
        draftImages=imgs;
        selectComposerCat(blog?'journal':data.cat,true);
        renderComposerMedia();
        updateSendReadyUI();
      }
      s.last=s.seedHash && s.seedHash!==data.seedHash ? '' : draftFingerprint(captureDraft(s));
      draftStatus(s,diverged?'已恢复 · 完成后保留两版':'已恢复本机草稿');
    } else if (blog) await restoreBlogDraft(id);
  } catch (_) {
    s.readError=true;
    draftStatus(s,'无法读取草稿，请检查空间');
  } finally {
    s.ready=true;
    if (s===draftSession && draftFingerprint(captureDraft(s))!==s.last) scheduleDraft();
  }
  return s.cursor;
}
async function finishDraft(s) {
  if (!s) return;
  if (s.readError) {draftSession=null;return;}
  clearTimeout(s.timer);
  if (draftSession===s) draftSession=null;
  if (s.blog) clearBlogDraft(s.id);
  try { await queueDraft(s,()=>deleteDraft(s.key)); }
  catch (_) { showToast('已保存，请检查残留草稿'); }
}
document.addEventListener('input',e=>{
  if (['readerEditBody','readerEditTitle','composerInput','composerTitleInput'].includes(e.target.id)) scheduleDraft();
});
document.addEventListener('visibilitychange',()=>{if(document.hidden) flushDraft()});
window.addEventListener('pagehide',()=>flushDraft());

let recoveryEpoch=0;
function closeRecovery() {
  recoveryEpoch++;
  const modal=document.getElementById('recoveryDialog');
  if (modal?.open) modal.close();
  document.getElementById('recoveryList')?.replaceChildren();
  document.getElementById('recoveryQuery').value='';
  document.getElementById('recoveryQuery').oninput=null;
}
async function readableVersion(row,key) {
  if (!isBlogRow(row)) return row;
  if (!key || !row.encrypted) throw Error('不可读取');
  return {...row,...await aesDecryptJSON(key,row.iv,row.ct)};
}
async function restoreVersion(current,version) {
  if (!current || !version || current.id!==version.id || isBlogRow(current)!==isBlogRow(version)) throw Error('版本无效');
  if (isBlogRow(current)) {
    const key=blogCryptoKey;
    await readableVersion(version,key);
    if (!key || key!==blogCryptoKey) throw Error('已锁定');
  }
  const next={...version,deleted_at:null,updated_at:new Date().toISOString()};
  const id=await guardedEdit(current,next,'恢复前');
  await loadLocalEntries();
  renderAll();
  syncWithServer(false);
  return id;
}
async function openRecovery(mode,blog=false,noteId=readerState.id) {
  if (draftSession || (blog && !blogUnlocked)) return;
  const epoch=++recoveryEpoch,key=blog?blogCryptoKey:null;
  const valid=()=>epoch===recoveryEpoch && (!blog || (blogUnlocked && key===blogCryptoKey));
  const dialog=document.getElementById('recoveryDialog'), list=document.getElementById('recoveryList');
  const query=document.getElementById('recoveryQuery'), title=document.getElementById('recoveryTitle');
  const history=mode==='history', drafts=mode==='drafts';
  const current=history?allEntries.find(e=>e.id===noteId):null;
  if (history && (!current || isBlogRow(current)!==blog)) return;
  title.textContent=history?'历史版本':drafts?'本机草稿':'回收站';
  document.getElementById('recoveryHint').textContent=history?'仅此设备 · 最近 50 版 · 恢复会保留当前版本':drafts?'本机自动保存 · 完成编辑后同步正文':'按删除时间排序 · 恢复后自动尝试同步';
  query.value='';list.textContent='正在读取…';
  if (!dialog.open) dialog.showModal();
  const items=[];
  try {
    const records=history?(await idbGet('history',current.id))?.versions||[]:
      drafts?(await idbGetAll('drafts')).filter(r=>r.blog===blog):
      allEntries.filter(e=>e.deleted_at && e.category!=='__meta__' && isBlogRow(e)===blog).map(row=>({at:row.deleted_at,row}));
    for (const r of records) {
      if (!valid()) return;
      if (!drafts && isBlogRow(r.row)!==blog) continue;
      try {
        const d=drafts?await readDraft(r,key):await readableVersion(r.row,key);
        const body=drafts?d.body:d.content;
        items.push({r,body:body||'',title:d.title||body?.split('\n')[0]?.slice(0,50)||'无标题',
          task:drafts?(!blog && d.cat!=='secret' && d.task===true?'pending':''):noteTaskState(d),
          tags:(d.tags||[]).join(' #'),count:d.images?.length||0});
      } catch (_) { items.push({r,title:'此版本暂时无法解密',body:'',disabled:true}); }
    }
    if (!valid()) return;
    items.sort((a,b)=>Date.parse(b.r.at)-Date.parse(a.r.at));
    const render=()=>{
      list.replaceChildren();
      const q=query.value.trim().toLowerCase();
      const matches=items.filter(i=>(i.title+' '+i.body+' #'+i.tags).toLowerCase().includes(q));
      if (!matches.length) list.textContent=q?'没有匹配内容':history?'下次修改时会保留当前版本。':drafts?'暂无未完成草稿。':'回收站是空的。';
      let n=0;
      function more() {
        const end=Math.min(n+30,matches.length);
        for (;n<end;n++) {
          const item=matches[n],r=item.r;
          const block=document.createElement('details');
          const summary=document.createElement('summary');
          summary.textContent=item.title;
          const meta=document.createElement('small');
          meta.textContent=new Date(r.at).toLocaleString('zh-CN',{hour12:false})+' · '+(r.reason|| (drafts?'草稿':'已删除'))+' · '+item.body.length+' 字'+(item.count?' · '+item.count+' 张图':'')+
            (item.task==='pending'?' · 待办':item.task==='done'?' · 已完成':'');
          summary.appendChild(meta);
          block.appendChild(summary);
          const text=document.createElement('p');
          text.textContent=item.body+(item.tags?'\n\n#'+item.tags:'');
          block.appendChild(text);
          const action=document.createElement('button');
          action.className='pill-btn'; action.disabled=!!item.disabled;
          action.textContent=drafts?'继续写':history?'恢复此版本':'恢复笔记';
          action.onclick=async()=>{
            if (!valid()) return;
            action.disabled=true;
            try {
              if (drafts) {
                const note=allEntries.find(e=>e.id===r.note);
                if (r.note!=='new' && (!note || note.deleted_at)) throw Error('请先恢复原笔记');
                closeRecovery();
                if (r.note==='new') await openComposer();
                else await openReader(r.note,{editMode:true});
              } else {
                if (history && !confirm('恢复此版本？当前内容会保留在历史版本中。')) return;
                const id=await restoreVersion(current||r.row,r.row);
                if (!valid()) return;
                closeRecovery();
                if (history) await openReader(id);
                showToast(id===r.row.id?'已恢复到本机':'内容有变化，已保留副本');
              }
            } catch (err) { meta.textContent=err.message||'恢复失败，请重试'; }
            finally {action.disabled=false}
          };
          block.appendChild(action);
          if (drafts) {
            const discard=document.createElement('button');
            discard.className='pill-btn';discard.textContent='丢弃草稿';
            discard.onclick=async()=>{
              if (!valid() || !confirm('丢弃这份草稿？已完成的笔记不会改变。')) return;
              await deleteDraft(r.id);
              if (blog) clearBlogDraft(r.note);
              if (valid()) openRecovery(mode,blog);
            };
            block.appendChild(discard);
          }
          list.appendChild(block);
        }
        if(n<matches.length){
          const btn=document.createElement('button');
          btn.className='pill-btn';btn.textContent='显示更多 · 还有 '+(matches.length-n)+' 条';
          btn.onclick=()=>{btn.remove();more()};list.appendChild(btn);
        }
      }
      more();
    };
    query.oninput=render;
    render();
  } catch (_) { if (valid()) list.textContent='读取失败，请稍后重试。'; }
}

async function submitDraft(edit,commit) {
  const s=draftSession;
  if (!s?.ready || s.edit!==edit || s.saving) return;
  s.saving=true;
  clearTimeout(s.timer);
  const panel=document.getElementById(edit?'readerOverlay':'flomoCard');
  panel.inert=true;
  try {
    await commit(s);
  } catch (_) {
    showToast('保存未完成，请检查本机空间后重试');
    document.getElementById('flomoCard').classList.remove('sending');
    document.getElementById('saveEntryBtn').classList.remove('launching');
  } finally {
    panel.inert=false;
    s.saving=false;
    if (draftSession===s) scheduleDraft();
  }
}
async function importVersions(groups) {
  if (!Array.isArray(groups)) return;
  for (const group of groups) {
    if (!group?.id || !Array.isArray(group.versions)) continue;
    const current=await idbGet('entries',group.id);
    if (!current || current.category==='__meta__') continue;
    const valid=group.versions.filter(v=>{
      if (v?.row?.id!==current.id || isBlogRow(v.row)!==isBlogRow(current) || !Number.isFinite(Date.parse(v.at))) return false;
      try {validateRows([v.row]);return true;} catch (_) {return false;}
    });
    if (!valid.length) continue;
    await new Promise((resolve,reject)=>{
      const tx=idb.transaction('history','readwrite');
      const store=tx.objectStore('history'),read=store.get(group.id);
      read.onsuccess=()=>{
        const versions=[...(read.result?.versions||[]),...valid];
        const unique=new Map(versions.map(v=>[canonical(v.row),v]));
        store.put({id:group.id,versions:[...unique.values()].sort((a,b)=>Date.parse(b.at)-Date.parse(a.at)).slice(0,HISTORY_LIMIT)});
      };
      tx.oncomplete=resolve;
      tx.onabort=()=>reject(tx.error);
    });
  }
}
