// Derived views only. The original entry ID remains the unit of sync and recovery.
const sx = id => document.getElementById(id);
const shelfModes = {all:'全部',pending:'待办',sprout:'发芽',done:'已完成',clip:'收藏',published:'已发表',loose:'未归档',onenote:'导入资料'};
let shelfMode='all', shelfTopic='', shelfLimit=40, shelfTimer, filingBase;
let indexSource, shelfIndex=[];
const foldText = value => String(value||'').normalize('NFKC').toLowerCase();
const isOrdinary = e => e && !e.deleted_at && !e.encrypted && !['journal','__meta__','secret'].includes(e.category);
const shelfTopics = {八字:['八字','四柱'],心理学:['心理学','心理咨询'],元认知:['元认知'],梦境:['梦境','梦见','做梦','噩梦'],AI回答:['ai回答','ai 回答']};
function libraryRows(){
  if(indexSource===allEntries)return shelfIndex;
  indexSource=allEntries;
  shelfIndex=allEntries.filter(isOrdinary).map(e=>{
    const tags=mergeEntryTags(e.tags,extractTags(e.content));
    const title=foldText(e.title), body=foldText((e.content||'')+' '+(e.mind?.result?.clean||''));
    const folder=String(e.folder||'');
    const other=foldText([folder,e.source_url,parseEntryDateStr(e.created_at),CATS[normalizeCat(e.category)]?.label,...tags].join(' '));
    return {e,title,body,folder,other,tags,tagSet:new Set(tags.map(foldText))};
  });
  return shelfIndex;
}
function folderPath(raw){
  const path=String(raw||'').split('/').map(v=>v.trim()).filter(Boolean);
  if(path.length>6 || path.some(p=>p==='.' || p==='..') || path.join('/').length>100)
    throw Error('目录最多 6 层、100 字，请检查名称');
  return path.join('/');
}
function folders(){
  const set=new Set();
  for(const {folder} of libraryRows())if(folder){
    const parts=folder.split('/');
    for(let i=1;i<=parts.length;i++)set.add(parts.slice(0,i).join('/'));
  }
  return [...set].sort((a,b)=>a.localeCompare(b,'zh'));
}
function folderChoices(){
  sx('folderChoices').replaceChildren(...folders().map(v=>new Option(v,v)));
}
function setShelfOptions(id,options){
  const el=sx(id), old=el.value;
  el.replaceChildren(...options.map(([value,label])=>new Option(label,value)));
  if(options.some(([v])=>v===old))el.value=old;
}
function refreshShelf(){
  const tags=new Map();
  for(const row of libraryRows())for(const tag of row.tags)tags.set(tag,(tags.get(tag)||0)+1);
  setShelfOptions('shelfFolder',[['','所有目录'],...folders().map(v=>[v,v])]);
  setShelfOptions('shelfType',[['','所有分类'],...CAT_KEYS.filter(k=>!['journal','secret'].includes(k)).map(k=>[k,CATS[k].label])]);
  setShelfOptions('shelfTag',[['','所有标签'],...[...tags].sort((a,b)=>b[1]-a[1]).map(([k,n])=>[k,'#'+k+' · '+n])]);
  renderShelf();
}
function findNotes(query,{mode='all',folder='',type='',tag='',topic=''}={}){
  const terms=foldText(query).trim().split(/\s+/).filter(Boolean);
  const found=[];
  for(const row of libraryRows()){
    const {e,title,other,body,tagSet}=row;
    if(mode==='sprout' && !['sprout','topic'].includes(e.mind?.kind) && (typeof Sprout==='undefined'||!Sprout.refs(e).length))continue;
    if(mode==='clip' && !e.clip || mode==='published' && !e.published || mode==='loose' && row.folder ||
       mode==='onenote' && e.device!=='onenote-import')continue;
    if((mode==='pending'||mode==='done') && noteTaskState(e)!==mode)continue;
    if(folder && row.folder!==folder && !row.folder.startsWith(folder+'/'))continue;
    if(type && normalizeCat(e.category)!==type || tag && !tagSet.has(foldText(tag)))continue;
    if(topic && !shelfTopics[topic].some(t=>title.includes(t)||body.includes(t)||other.includes(t)))continue;
    let score=0, pos=-1, match=true;
    for(const word of terms){
      if(word.startsWith('#')){
        if(!tagSet.has(word.slice(1))){match=false;break}
        score+=6;continue;
      }
      const loc=body.indexOf(word);
      if(loc!==-1 && pos===-1)pos=loc;
      if(title.includes(word))score+=8;
      else if(tagSet.has(word))score+=6;
      else if(other.includes(word))score+=3;
      else if(loc!==-1)score++;
      else {match=false;break}
    }
    if(match)found.push({row,score,pos});
  }
  return found.sort((a,b)=>b.score-a.score);
}
// A task is a flag on the note itself. No duplicate text, tags or LifeOS records.
function noteTaskState(e){
  return isOrdinary(e) && ['pending','done'].includes(e.task_status) ? e.task_status : '';
}
function taskBadgeHTML(e){
  const state=noteTaskState(e);
  return state?'<span class="sx-task-badge" data-state="'+state+'">'+(state==='pending'?'待办':'已完成')+'</span>':'';
}
function taskControlsHTML(e,compact=false){
  if(!isOrdinary(e))return '';
  const state=noteTaskState(e),done=state==='done';
  const action=done?'重新列为待办':state?'标为已完成':'加入待办';
  const attrs='type="button" data-note="'+escapeHTML(e.id)+'" data-state="'+state+'" onclick="setNoteTask(this)"';
  const icon=state?'<i aria-hidden="true">'+(done?'✓':'')+'</i>':'＋';
  const button='<button class="sx-task-toggle" '+attrs+' data-next="'+(done||!state?'pending':'done')+
    '" aria-label="'+action+'" title="'+action+'">'+icon+(compact?'':done?'已完成':'待办')+'</button>';
  return button+(state&&!compact?'<button class="sx-task-remove" '+attrs+' data-next="">移除待办</button>':'');
}
const taskWrites=new Set();
async function setNoteTask(button){
  const {note,state,next}=button.dataset;
  if(taskWrites.has(note) || draftSession || readerState.editing)return;
  const base=allEntries.find(e=>e.id===note);
  if(!isOrdinary(base)||noteTaskState(base)!==state)return showToast('笔记状态已变化，请重新打开确认');
  if(!['','pending','done'].includes(next) || state===next)return;
  const updated={...base,updated_at:new Date().toISOString()};
  if(next)updated.task_status=next;
  else delete updated.task_status;
  taskWrites.add(note);
  button.disabled=true;
  try{
    const id=await guardedEdit(base,updated,'更改待办前');
    await loadLocalEntries();
    renderAll();
    syncWithServer(false);
    if(readerState.id===note && !draftSession && !readerState.editing && !sx('readerScroll').querySelector('.reader-title-input'))
      await openReader(id);
    showToast(id!==note?'原文已变化，已另存副本':next==='done'?'已完成':next?'已加入目录的待办':'已移除待办，笔记仍保留');
  }catch(_){showToast('待办状态未确认，请重新打开笔记核对')}
  finally{taskWrites.delete(note);button.disabled=false}
}
function resultCard({row:{e,folder,tags},pos}){
  const card=document.createElement('button');
  card.className='sx-result';
  const title=document.createElement('strong'), meta=document.createElement('small'), excerpt=document.createElement('span');
  const content=e.content||'';
  title.textContent=e.title || content.split('\n',1)[0].replace(/^#+\s*/,'').slice(0,60) || '图片笔记';
  meta.textContent=[parseEntryDateStr(e.created_at),folder||CATS[normalizeCat(e.category)]?.label,e.published?'已发表':'',e.clip?'收藏':'',
    e.conflict_of?'冲突副本':'',...tags.slice(0,3).map(t=>'#'+t)].filter(Boolean).join('  ·  ');
  const prefix=content.startsWith(title.textContent)?title.textContent.length:0;
  const start=Math.max(prefix,pos-32);
  excerpt.textContent=(start>prefix?'…':'')+content.slice(start,start+135).trim().replace(/\s+/g,' ')+(content.length>start+135?'…':'');
  card.append(meta,title,excerpt);
  card.onclick=()=>openReader(e.id);
  const state=noteTaskState(e);
  if(!state)return card;
  const line=document.createElement('div');
  line.className='sx-task-row';
  line.innerHTML=taskControlsHTML(e,true);
  const toggle=line.querySelector('button');
  toggle.setAttribute('aria-label',toggle.title+' · '+title.textContent);
  line.append(card);
  return line;
}
function shelfChips(id,map,active,change){
  sx(id).replaceChildren(...Object.entries(map).map(([k,v])=>{
    const button=document.createElement('button');
    button.textContent=v;
    button.setAttribute('aria-pressed',String(active===k));
    button.onclick=()=>{change(k);resetShelf()};
    return button;
  }));
}
function renderShelf(){
  shelfChips('shelfModes',shelfModes,shelfMode,k=>shelfMode=k);
  shelfChips('shelfTopics',Object.fromEntries(Object.keys(shelfTopics).map(k=>[k,k])),shelfTopic,k=>shelfTopic=shelfTopic===k?'':k);
  const rows=findNotes(sx('shelfQuery').value,{mode:shelfMode,folder:sx('shelfFolder').value,type:sx('shelfType').value,tag:sx('shelfTag').value,topic:shelfTopic});
  sx('shelfStats').textContent=rows.length+' 篇'+(shelfTopic?' · '+shelfTopic+' 主题':'');
  sx('shelfMore').hidden=rows.length<=shelfLimit;
  sx('shelfList').replaceChildren(...rows.slice(0,shelfLimit).map(resultCard));
  if(!rows.length)sx('shelfList').textContent=shelfMode==='sprout'?'打开普通笔记，点「发芽」找回相关旧文。保存的追问会出现在这里。':shelfMode==='pending'?'没有匹配的待办。写笔记时勾选「待办」，也可以在阅读页点「＋待办」。':
    shelfMode==='done'?'没有匹配的已完成笔记。点待办旁的圆圈即可完成。':'没有匹配的笔记。试试减少筛选条件，或在文章阅读页点「整理」。';
}
function resetShelf(){shelfLimit=40;renderShelf()}
function queueShelf(){clearTimeout(shelfTimer);shelfTimer=setTimeout(resetShelf,120)}
function clearShelf(){
  for(const id of ['shelfQuery','shelfFolder','shelfType','shelfTag'])sx(id).value='';
  shelfTopic='';shelfMode='all';resetShelf();
}
function editFiling(){
  filingBase=allEntries.find(e=>e.id===readerState.id);
  if(!isOrdinary(filingBase))return;
  folderChoices();
  sx('filingPath').value=filingBase.folder||'';
  sx('filingClip').checked=!!filingBase.clip;
  sx('filingPublished').checked=!!filingBase.published;
  sx('filingError').textContent='';
  sx('fileDialog').showModal();
}
async function saveFiling(){
  const base=filingBase;
  if(!base || !isOrdinary(base))return;
  try{
    const folder=folderPath(sx('filingPath').value);
    const next={...base,folder,published:sx('filingPublished').checked,clip:sx('filingClip').checked,updated_at:new Date().toISOString()};
    filingBase=null;
    const id=await guardedEdit(base,next,'整理前');
    sx('fileDialog').close();
    await loadLocalEntries();renderAll();
    if(readerState.id===base.id)await openReader(id);
    showToast(id===base.id?'已更新目录与状态':'原文已变化，已另存副本');
    syncWithServer(false);
  }catch(err){filingBase=base;sx('filingError').textContent=err.message||'整理失败，请重试'}
}
function filingHTML(e){
  if(!isOrdinary(e))return '';
  const source=cleanSource(e.source_url);
  return '<div class="sx-filing"><button onclick="editFiling()">整理</button>'+taskControlsHTML(e)+(typeof Sprout==='undefined'?'':Sprout.launch(e))+
    '<button type="button" onclick="moveEntryToPrivate(\''+escapeHTML(e.id)+'\')">设为私密</button>'+
    [e.folder,e.clip?'收藏':'',e.published?'已发表':''].filter(Boolean).map(x=>'<span>'+escapeHTML(String(x))+'</span>').join('')+
    (source?'<a target="_blank" rel="noopener noreferrer" href="'+escapeHTML(source)+'">打开原文 ↗</a>':'')+'</div>';
}
function cleanSource(text){
  try{
    const url=new URL(text);
    if(!['http:','https:'].includes(url.protocol) || url.username || url.password)return '';
    return url.href;
  }catch(_){return ''}
}
function assignComposerFiling(){
  const enabled=currentView!=='blog';
  showComposerPrivacy(!enabled);
  sx('composePublished').checked=false;
  sx('composeTask').checked=false;
  sx('composeFolder').value=currentView==='library'?sx('shelfFolder').value:'';
  if(enabled)folderChoices();
}
function composerFiling(){
  if(composerCat==='journal'||composerCat==='secret')return {};
  return {folder:folderPath(sx('composeFolder').value),published:sx('composePublished').checked,
    ...(sx('composeTask').checked?{task_status:'pending'}:{})};
}

// Clipboard reads happen only in a direct user gesture. Never fetch pasted links.
let clipping=false;
async function saveClip(value,source='',files=[]){
  const text=value.trim();
  const link=cleanSource(source || (text.match(/https?:\/\/[^\s<>"，。；]+/i)||[])[0]);
  if(source && !link)throw Error('请检查原文链接');
  if(/[?&](token|access_token|key|password|code|auth|signature|api_key|session)=/i.test(text+' '+link))throw Error('链接可能含凭据，已停止收藏');
  if(!text && !files.length && !link)throw Error('请粘贴文字、链接或图片');
  if(autoClassify(text)==='secret' || /(?:gh[pousr]_|github_pat_|sk-[a-zA-Z0-9]{12}|Bearer\s+\S{12})/i.test(text))
    throw Error('可能包含私密凭据，未收藏。请去掉敏感信息');
  const images=[];
  for(const file of files){
    const img=await compressImageFile(file);
    if(!img)throw Error('图片无法压缩，未收藏');
    images.push(await storeAttachment(img,false));
  }
  const body=text||link;
  const signature=await sha256Hex(new TextEncoder().encode(JSON.stringify([body,link,images.map(i=>i.hash)])));
  const now=new Date().toISOString();
  const entry={id:genId(),title:body.split('\n',1)[0].replace(/^#+\s*/,'').slice(0,60)||'图片收藏',
    content:body,category:'note',tags:extractTags(body),images,device:'clip',clip:true,clip_hash:signature,
    folder:currentView==='library'?sx('shelfFolder').value:'',source_url:link,created_at:now,updated_at:now,deleted_at:null};
  // Check and insert in one transaction, including clips from another tab.
  const duplicate=await new Promise((resolve,reject)=>{
    const tx=idb.transaction('entries','readwrite'),store=tx.objectStore('entries'),r=store.getAll();
    let prior;
    r.onsuccess=()=>{
      prior=r.result.find(e=>isOrdinary(e)&&e.clip&&e.clip_hash===signature&&e.content===body);
      if(!prior)store.add(entry);
    };
    tx.oncomplete=()=>resolve(prior);
    tx.onabort=()=>reject(tx.error||Error('保存失败'));
  });
  await loadLocalEntries();renderAll();
  if(sx('clipDialog').open)sx('clipDialog').close();
  sx('clipText').value='';sx('clipSource').value='';
  if(duplicate){showToast('已收藏过，未重复添加');return}
  showToast(link&&cleanSource(body)===link?'书签已存本机 · 未抓取网页':'已存本机 · 在目录的收藏中查看',()=>deleteEntry(entry.id));
  syncWithServer(false);
}
function manualClip(message=''){
  if(!sx('clipDialog').open)sx('clipDialog').showModal();
  sx('clipError').textContent=message;
  sx('clipText').focus();
}
async function clipClipboard(){
  if(clipping || draftSession || currentView==='blog')return;
  if(sx('clipText').value || sx('clipSource').value)return manualClip();
  clipping=true;
  try{
    let text='',images=[];
    try{
      if(navigator.clipboard?.read){
        const items=await navigator.clipboard.read();
        for(const item of items){
          if(item.types.includes('text/plain'))text+=(await (await item.getType('text/plain')).text());
          else {
            const type=item.types.find(t=>t.startsWith('image/'));
            if(type)images.push(await item.getType(type));
          }
        }
      }else text=await navigator.clipboard.readText();
    }catch(_){return manualClip('请在上方手动粘贴')}
    if(!text && !images.length)return manualClip();
    await saveClip(text,'',images);
  }catch(err){showToast(err.message||'收藏失败，请重试')}
  finally{clipping=false}
}
async function submitClip(){
  if(clipping)return;
  clipping=true;
  try{await saveClip(sx('clipText').value,sx('clipSource').value.trim())}
  catch(err){sx('clipError').textContent=err.message||'未保存'}
  finally{clipping=false}
}

// HTML is parsed inside an inert template; no remote images or scripts are loaded.
function textFromHTML(raw){
  const template=document.createElement('template');
  template.innerHTML=raw;
  const root=template.content;
  const title=root.querySelector('title,h1')?.textContent.trim();
  root.querySelectorAll('style,script,noscript,title,iframe,object,svg,form').forEach(n=>n.remove());
  const omitted=root.querySelectorAll('img,audio,video').length;
  root.querySelectorAll('p,li,br,div,h1,h2,h3,tr').forEach(n=>n.after('\n'));
  return {title,omitted,text:root.textContent.trim().replace(/\n{3,}/g,'\n\n')};
}
async function prepareImport(files){
  const pending=[],seen=new Set(allEntries.map(e=>e.import_hash).filter(Boolean));
  let skipped=0,omitted=0;
  for(const file of files){
    if(!/\.(?:md|txt|html?)$/i.test(file.name)){skipped++;continue}
    const raw=await file.text();
    const parsed=/\.html?$/i.test(file.name)?textFromHTML(raw):{text:raw.trim()};
    const title=parsed.title||file.name.replace(/\.[^.]+$/,'');
    const body=parsed.text;
    if(!body || body.includes('\uFFFD') || autoClassify(body)==='secret'){skipped++;continue}
    const hash=await sha256Hex(new TextEncoder().encode(JSON.stringify([title,body])));
    if(seen.has(hash)){skipped++;continue}
    seen.add(hash);omitted+=parsed.omitted||0;
    const ts=new Date(file.lastModified||Date.now()).toISOString();
    pending.push({id:genId(),title,content:body,category:'note',tags:extractTags(body),device:'onenote-import',
      import_hash:hash,images:[],created_at:ts,updated_at:new Date().toISOString(),deleted_at:null});
  }
  return {pending,skipped,omitted};
}
let importingText=false;
async function importTextBatch(files){
  if(!files?.length||importingText)return;
  importingText=true;
  try{
    const {pending,skipped,omitted}=await prepareImport([...files]);
    if(!pending.length)return showToast('没有可导入的文本，已跳过重复、空白、敏感或不支持的文件');
    const dialog=sx('importDialog');
    folderChoices();
    sx('batchFolder').value='OneNote';
    sx('batchSummary').textContent='待导入 '+pending.length+' 篇，跳过重复、敏感或无法读取的文件 '+skipped+' 份，忽略媒体元素 '+omitted+' 个。';
    dialog.querySelector('[value=import]').textContent=isMacOrigin()?'备份并导入':'导入本机';
    dialog.returnValue='';
    const choice=new Promise(resolve=>dialog.addEventListener('close',()=>resolve(dialog.returnValue),{once:true}));
    dialog.showModal();
    if(await choice!=='import')return;
    const folder=folderPath(sx('batchFolder').value);
    if(isMacOrigin())await archiveRequest('save');
    let count=0;
    await new Promise((resolve,reject)=>{
      const tx=idb.transaction('entries','readwrite'),store=tx.objectStore('entries'),req=store.getAll();
      req.onsuccess=()=>{
        const known=new Set(req.result.map(e=>e.import_hash));
        for(const e of pending)if(!known.has(e.import_hash)){store.add({...e,folder});count++}
      };
      tx.oncomplete=resolve;tx.onabort=()=>reject(Error('写入失败，已取消整批导入'));
    });
    await loadLocalEntries();renderAll();syncWithServer(false);
    showToast('已导入 '+count+' 篇，跳过 '+(files.length-count)+' 份');
  }catch(err){showToast(err.message||'导入未完成，请检查备份与空间')}
  finally{importingText=false}
}
const isMacOrigin=()=>['localhost','127.0.0.1'].includes(location.hostname);
async function showStorageBudget(bytes){
  const el=sx('storageEstimate');
  if(!el)return;
  let estimate;
  try{estimate=await navigator.storage?.estimate()}catch(_){}
  const usage=Math.max(bytes,estimate?.usage||0);
  const warning=usage>=100*1024*1024 || usage>=.8*estimate?.quota;
  el.textContent=(estimate?.quota?'站点估算占用 '+formatBytes(estimate.usage)+'，额度约 '+formatBytes(estimate.quota)+'。':'当前浏览器未提供站点额度。')+
    (warning?'建议检查备份和图片空间，不会自动删除。':'100 MB 提醒，不限制保存。');
  el.classList.toggle('sx-warning',warning);
}
let archiveBusy=false,archiveSeq=0;
async function archiveRequest(action,name){
  const res=await fetch('/api/archives',action?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,name})}:{cache:'no-store'});
  if(!res.headers.get('content-type')?.includes('application/json'))throw Error('请完全退出再重开随心记，启用 V23 备份服务');
  const json=await res.json();
  if(!res.ok||!json.ok)throw Error(json.error||'备份未完成');
  return json;
}
function versionLabel(name){
  return name.replace(/^(....)(..)(..)-(..)(..)(..)-(\d+)-.*$/,'$1-$2-$3 $4:$5:$6');
}
function archiveHealth(data){
  if(!data.available)return {warning:'未连接 iCloud 云盘',detail:'未检测到 iCloud 云盘，请先另存到硬盘或网盘。'};
  const stat=data.upload, error=data.last.error;
  const local=error?'Mac 上次备份失败。'+error+'。':data.last.ok?'已写入 Mac 本机备份目录。':'';
  let warning=error?'Mac 备份未完成':'';
  let detail='iCloud 暂未确认上传状态，请稍后刷新。';
  if(!data.versions.length)detail='请先备份到 iCloud 本机目录，或另存到独立硬盘。';
  else if(stat?.total>0){
    const {total,uploaded,failed,issues}=stat;
    const counts='最近版本已上传 '+uploaded+'/'+total+' 个文件';
    if(failed){
      const reason=issues?.quota?'iCloud 空间不足':issues?.account?'iCloud 账户需验证':
        issues?.network?'无法连接 iCloud':'iCloud 上传异常';
      const action=issues?.quota?'建议先另存到硬盘。在「系统设置 → Apple 账户 → iCloud」管理空间后，点「刷新」核对。':
        '请检查 Apple 账户与网络，稍后刷新或另存到硬盘。';
      // A full iCloud account stays visible in Settings, without a recurring banner.
      // Keep independent failures visible even when other files also hit the quota.
      const alert=issues?.account?'iCloud 账户需验证':issues?.network?'无法连接 iCloud':
        issues?.quota===failed && !issues?.other?'':'iCloud 上传异常';
      warning=warning||alert;
      detail=reason+'。'+counts+'，'+failed+' 个失败。'+action;
    }else if(uploaded===total){
      detail='macOS 报告 iCloud '+counts+'。尚未在另一台设备验证。';
    }else{
      detail='iCloud '+counts+'，'+(stat.uploading?'正在上传 '+stat.uploading+' 个。':'其余文件待确认。')+'请稍后刷新。';
    }
  }
  return {warning,detail:local+detail};
}
let lastArchiveCheck=0;
async function loadArchiveStatus(background=false){
  if(!isMacOrigin() || archiveBusy || !sx('safePanel'))return;
  const seq=++archiveSeq;
  lastArchiveCheck=Date.now();
  if(!background)sx('safePanel').hidden=false;
  try{
    const data=await archiveRequest();
    if(seq!==archiveSeq)return;
    const {warning,detail}=archiveHealth(data);
    const warn=sx('sxCloudAlert');
    if(warn){
      warn.hidden=!warning;
      warn.textContent=warning?warning+' · 查看备份 ›':'';
    }
    if(sx('safePanel').hidden)return;
    const v=data.versions;
    setShelfOptions('archiveList',v.map(file=>[file,versionLabel(file)]));
    sx('drillBtn').disabled=!v.length;
    sx('archiveSummary').textContent=v.length?'最近版本 · '+versionLabel(v[0])+' · 共 '+v.length+' 份':'还没有可演练的版本';
    const el=sx('cloudHealth');
    el.textContent=detail;
    el.classList.toggle('sx-warning',!!warning || !!data.upload?.failed);
  }catch(err){
    if(seq!==archiveSeq || sx('safePanel').hidden)return;
    sx('archiveSummary').textContent='暂时无法核对 Mac 备份状态，请稍后刷新。';
    sx('cloudHealth').textContent='';
    sx('drillBtn').disabled=true;
  }
}
async function runArchive(action){
  if(archiveBusy)return;
  archiveBusy=true;
  ++archiveSeq;
  const out=sx('archiveResult'), panel=sx('safePanel');
  panel.querySelectorAll('button').forEach(b=>b.disabled=true);
  out.textContent=action==='drill'?'正在临时目录还原并逐项校验…':'正在核对 Mac 磁盘数据…';
  try{
    if(action!=='drill'){
      if(syncRunning)await syncRunning;
      const db=await diskRequest({read_only:true});
      const disk=new Map(db.entries.map(e=>[e.id,canonical(e)]));
      const local=await idbGetAll('entries');
      if(local.length!==disk.size || local.some(e=>disk.get(e.id)!==canonical(e)))
        throw Error('这台设备还有未核对的内容，请先点同步，再备份。');
    }
    const name=sx('archiveList').value;
    const data=await archiveRequest(action,name);
    if(data.cancelled){out.textContent='已取消另存';return}
    const info=data.verified||data;
    const summary=info.rows+' 条库记录（含回收站与配置），'+info.media+' 个图片文件';
    out.textContent=action==='drill'?versionLabel(name)+' 演练通过 · '+summary+'，原库未改动。':
      action==='copy'?'已另存并校验 · '+summary+'。文件位于所选目录下的「随心记便携备份」。':
      '已写入 iCloud 本机目录并校验 · '+summary+'。请单独核对上传状态。';
  }catch(err){out.textContent=err.message||'操作未完成，请重试'}
  finally{
    archiveBusy=false;
    panel.querySelectorAll('button').forEach(b=>b.disabled=false);
    await loadArchiveStatus();
  }
}

function checkArchiveHealth(){
  if(!isMacOrigin() || document.hidden || Date.now()-lastArchiveCheck<30000)return;
  return loadArchiveStatus(true);
}
if(typeof window!=='undefined' && isMacOrigin()){
  window.addEventListener('online',checkArchiveHealth);
  window.addEventListener('focus',checkArchiveHealth);
  document.addEventListener('visibilitychange',checkArchiveHealth);
}
