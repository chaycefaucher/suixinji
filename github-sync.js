function getGitHubConfig() {
  try {
    const raw = localStorage.getItem('suixinji_github_cfg');
    return raw ? JSON.parse(raw) : { repo: '', branch: 'main', key: '' };
  } catch (_) {
    return { repo: '', branch: 'main', key: '' };
  }
}

function hydrateGitHubConfigUI() {
  const cfg = getGitHubConfig();
  const r = document.getElementById('ghRepoInput');
  const b = document.getElementById('ghBranchInput');
  const t = document.getElementById('ghTokenInput');
  if (r) r.value = cfg.repo || '';
  if (b) b.value = cfg.branch || 'main';
  if (t) t.value = cfg.key || '';
}

function saveGitHubConfig() {
  const repo = (document.getElementById('ghRepoInput').value || '')
    .trim()
    .replace(/^https?:\/\/github\.com\//i, '')
    .replace(/\.git$/i, '')
    .replace(/^\/|\/$/g, '');
  const branch = (document.getElementById('ghBranchInput').value || '').trim() || 'main';
  const key = (document.getElementById('ghTokenInput').value || '').trim();
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || repo.split('/').some(x=>x==='.' || x==='..') || !key) {
    showToast('请填写「用户名/私有仓库名」和 GitHub Token');
    return;
  }
  cloudRetryAt=0;
  localStorage.setItem('suixinji_github_cfg', JSON.stringify({ repo, branch, key }));
  showToast('已保存配置，正在同步…');
  syncWithServer(true);
}

function utf8ToB64(str) {
  const bytes = new TextEncoder().encode(str);
  const chunks = [];
  for (let i = 0; i < bytes.length; i += 8192) {
    chunks.push(String.fromCharCode.apply(null, bytes.subarray(i, i + 8192)));
  }
  return btoa(chunks.join(''));
}

function b64ToUtf8(b64) {
  const bin = atob((b64 || '').replace(/\s/g, ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder('utf-8',{fatal:true}).decode(bytes);
}

function blobToB64(blob) {
  return new Promise((res,reject) => {
    const r = new FileReader();
    r.onerror = () => reject(r.error);
    r.onload = () => res(String(r.result).split(',')[1] || '');
    r.readAsDataURL(blob);
  });
}

function b64ToBlob(b64, mime) {
  const bin = atob((b64 || '').replace(/\s/g, ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mime || 'image/webp' });
}

// Retry only reads, including interruptions after receiving HTTP headers.
// A missing write response is ambiguous. Check the file before another write.
function syncIssue(stage, text, status=0, uncertain=false) {
  return Object.assign(new Error(text), {stage,status,uncertain});
}
const syncSteps={repo:'确认私库权限',db:'读取云端笔记',blob:'下载完整文件',media:'核对图片',
  write:'提交笔记',list:'检查云端版本',receipt:'发送回执',disk:'读写 Mac 磁盘'};
function httpIssue(stage, res) {
  const code=res.status;
  let why='服务暂不可用';
  if (code===401) why='授权已失效，请更新授权';
  else if (code===429 || code===403 && res.headers?.get('x-ratelimit-remaining')==='0') {
    const reset=Number(res.headers.get('x-ratelimit-reset'))*1000;
    cloudRetryAt=reset>Date.now() ? Math.min(reset+2000,Date.now()+3600000) : Date.now()+60000;
    why='请求过于频繁，稍后自动重试';
  } else if (code===403) why='请核对私库读写权限';
  else if (code===404) why='找不到仓库、分支或文件，请核对配置与权限';
  else if (code===409 || code===422) why='版本冲突或写入受限，需重新核对';
  return syncIssue(stage,syncSteps[stage]+'失败 · '+why+'（HTTP '+code+'）',code);
}
let cloudRetryAt=0;
async function githubRequest(cfg, suffix, stage, body, raw=false) {
  const write=body!=null;
  if (!/^[\w.-]+\/[\w.-]+$/.test(cfg.repo) || cfg.repo.split('/').some(x=>x==='.' || x==='..'))
    throw syncIssue('repo','仓库名无效');
  const headers={Accept:raw?'application/vnd.github.raw+json':'application/vnd.github+json',Authorization:'Bearer '+cfg.key};
  const opts={method:write?'PUT':'GET',headers,cache:'no-store',credentials:'omit',redirect:'error',referrerPolicy:'no-referrer'};
  if(write){headers['Content-Type']='application/json';opts.body=JSON.stringify(body)}
  const url='https://api.github.com/repos/'+cfg.repo+suffix;
  for(let attempt=0; ;attempt++) {
    let res;
    try{
      res=await fetch(url,{...opts,signal:AbortSignal.timeout(raw||write?60000:25000)});
      if(res.ok){
        if(raw)return new Uint8Array(await res.arrayBuffer());
        const value=await res.json();
        return {ok:true,status:res.status,json:async()=>value};
      }
      if(![408,500,502,503,504].includes(res.status)){
        if(res.status===404 && suffix.startsWith('/contents/data/media?'))return res;
        throw httpIssue(stage,res);
      }
    }catch(err){
      if(err.stage)throw err;
      if(write || attempt || navigator.onLine===false) {
        const message=navigator.onLine===false?'网络已断开':err.name==='TimeoutError'?'请求超时':'网络中断或响应不完整';
        throw syncIssue(stage,syncSteps[stage]+'时'+message,0,write);
      }
    }
    if(write || attempt || navigator.onLine===false) {
      const issue=httpIssue(stage,res);
      issue.uncertain=write;
      throw issue;
    }
    await new Promise(resolve=>setTimeout(resolve,800));
  }
}
async function ghApiFetch(cfg, path, method = 'GET', bodyObj = null) {
  const suffix='/contents/'+path+(method==='GET'?'?ref='+encodeURIComponent(cfg.branch)+'&t='+Date.now():'');
  const stage=path==='data'?'list':path.startsWith('data/media')?'media':path==='data/db.json'?(method==='PUT'?'write':'db'):'receipt';
  return githubRequest(cfg,suffix,stage,bodyObj);
}
async function requirePrivateRepo(cfg) {
  const info=await githubRequest(cfg,'','repo');
  if((await info.json()).private!==true)throw syncIssue('repo','无法确认仓库为私有，已停止同步');
}
async function gitBlobId(bytes) {
  const header=new TextEncoder().encode('blob '+bytes.length+'\0');
  const buffer=new Uint8Array(header.length+bytes.length);
  buffer.set(header);buffer.set(bytes,header.length);
  const digest=await crypto.subtle.digest('SHA-1',buffer);
  return Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
}

// Keep a separate common ancestor for disk and cloud. Never infer causality from a clock.
function validateRows(rows) {
  if (!Array.isArray(rows)) throw Error('记录格式异常，已停止写入');
  const ids = new Set();
  for (const e of rows) {
    if (!e || typeof e.id !== 'string' || !/^[\w.:~-]+$/.test(e.id) || ids.has(e.id)
        || !e.category || !Number.isFinite(Date.parse(e.updated_at))
        || (e.images != null && (!Array.isArray(e.images) || e.images.some(i => !/^[a-f0-9]{16,64}$/i.test(i.hash))))
        || (e.category === 'journal' && !e.encrypted)
        || (e.encrypted && (!e.iv || !e.ct || e.content || e.title || e.tags?.length))) {
      throw Error('记录不完整或重复，已停止写入');
    }
    ids.add(e.id);
  }
}
function canonical(row) {
  return JSON.stringify(row, (_, v) => v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map(k => [k,v[k]])) : v);
}
async function digestRow(row) {
  return sha256Hex(new TextEncoder().encode(canonical(row)));
}
async function mergeSnapshot(local, remote, key) {
  validateRows(local);
  validateRows(remote);
  const base = new Map(JSON.parse(localStorage.getItem(key) || '[]'));
  const map = new Map(remote.map(e => [e.id,e]));
  let changed = false, conflicts = 0;
  for (const e of local) {
    const r = map.get(e.id);
    if (!r) {
      if (base.has(e.id)) throw Error('远端记录异常减少，暂停写入');
      map.set(e.id,e); changed = true; continue;
    }
    if (canonical(e) === canonical(r)) continue;
    const a = await digestRow(e), b = await digestRow(r);
    const prev = base.get(e.id);
    if (prev === a) continue;
    if (e.id === '__blog_vault_meta__' && e.salt !== r.salt) throw Error('Blog 密钥不一致，已暂停');
    if (prev === b) { map.set(e.id,e); changed = true; continue; }
    if (e.category === '__meta__') throw Error('分类或日志配置冲突，已暂停写入');
    // Deterministic copy IDs prevent duplicates after a failed or repeated write.
    const keepLocal = e.deleted_at ? true : r.deleted_at ? false : a > b;
    const winner = keepLocal ? e : r, other = keepLocal ? r : e;
    map.set(e.id,winner);
    if (!(e.deleted_at && r.deleted_at)) {
      const id = 'conflict-' + (keepLocal ? b : a);
      if (!map.has(id)) {
        map.set(id,{...other, id, conflict_of:e.id, deleted_at:null});
        conflicts++;
      }
    }
    changed = true;
  }
  const rows = [...map.values()];
  const losses = previous => previous.filter(old=>{
    const next=map.get(old.id);
    if(old.id==='__blog_vault_meta__' && (!next || next.deleted_at || old.salt!==next.salt))
      throw Error('私密日志恢复信息有变化，已暂停同步');
    return !old.deleted_at && next && (next.deleted_at || ((old.content||old.ct) && !(next.content||next.ct)));
  }).length;
  if (losses(local)>=10 || losses(remote)>=10) throw Error('检测到批量删除或正文清空，已暂停同步，请先核对回收站和备份');
  const hashes = await Promise.all(rows.map(async e => [e.id, await digestRow(e)]));
  return {rows,changed,conflicts,checkpoint:()=>localStorage.setItem(key,JSON.stringify(hashes))};
}

// In one transaction, check the snapshot again before applying the remote result.
function applySnapshot(local, rows) {
  return new Promise((resolve,reject)=>{
    const tx = idb.transaction(['entries','history'],'readwrite');
    const store = tx.objectStore('entries'), req = store.getAll();
    tx.oncomplete = () => resolve(true);
    tx.onabort = () => tx.error ? reject(tx.error) : resolve(false);
    req.onsuccess = () => {
      const before = new Map(local.map(e=>[e.id,canonical(e)]));
      if (req.result.length !== local.length || req.result.some(e=>before.get(e.id)!==canonical(e))) {
        tx.abort(); return;
      }
      for (const e of rows) if (before.get(e.id)!==canonical(e)) {
        if (before.has(e.id)) checkpoint(tx,JSON.parse(before.get(e.id)),'同步前');
        store.put(e);
      }
    };
  });
}
async function checkedFile(cfg,obj) {
  if(!/^[a-f0-9]{40}$/.test(obj?.sha||''))throw syncIssue('blob','文件版本缺失，暂停同步');
  // Large files have no inline content. Download bytes directly, avoiding a
  // second base64 copy, then check the full Git object before decoding it.
  const bytes=obj.content
    ? Uint8Array.from(atob(obj.content),c=>c.charCodeAt(0))
    : await githubRequest(cfg,'/git/blobs/'+obj.sha,'blob',null,true);
  if(!bytes.length || (obj.size!=null && obj.size!==bytes.length) ||
     await gitBlobId(bytes)!==obj.sha)
    throw syncIssue('blob','下载内容不完整或版本有变化，已停止写入');
  return bytes;
}
async function putDatabase(cfg, previous, next) {
  const text=JSON.stringify(next);
  const expected=await gitBlobId(new TextEncoder().encode(text));
  try {
    const put=await ghApiFetch(cfg,'data/db.json','PUT',{
      message:'sync: '+next.updated_at,branch:cfg.branch,sha:previous,content:utf8ToB64(text)
    });
    if(!put.ok)throw httpIssue('write',put);
    const sha=(await put.json()).content?.sha;
    if(sha===expected)return sha;
    throw syncIssue('write','写入回执缺失',0,true);
  } catch(error) {
    if(!error.uncertain)throw error;
    if(navigator.onLine!==false) {
      try{
        const files=await cloudList(cfg);
        if(files.get('db.json')===expected)return expected;
      }catch(_){}
    }
    throw syncIssue('write','未能确认写入结果，稍后自动回读核对',error.status,true);
  }
}
// For the next foreground check, retain just two digests and the time.
// Local edits, a different remote SHA, or a manual sync force a full read.
function syncProofKey(cfg){return 'sxj-verified:'+cfg.repo+':'+cfg.branch}
function lastVerified(cfg){
  try{return JSON.parse(localStorage.getItem(syncProofKey(cfg))||'null')}catch(_){return null}
}
function lastVerifiedText(cfg) {
  const proof=lastVerified(cfg);
  return proof?.at?' · 上次核对 '+new Date(proof.at).toLocaleString():'';
}
function rowsDigest(rows){
  return digestRow([...rows].sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0));
}
async function runGitHubBidirectionalSync(cfg) {
  setSyncUI('syncing','正在核对云端…');
  await requirePrivateRepo(cfg);
  const res = await ghApiFetch(cfg,'data/db.json');
  if (!res.ok) throw Error('云端数据库不可读 HTTP '+res.status+'，未写入');
  const file = await res.json();
  const local=await idbGetAll('entries');
  const proof=lastVerified(cfg);
  const unchanged=!manualRequested && proof?.tip && proof.tip===file.sha && proof.digest===await rowsDigest(local);
  let plan,payload;
  if(unchanged){
    validateRows(local);
    plan={rows:local,changed:false,conflicts:0,checkpoint(){}};
  }else{
    const bytes=await checkedFile(cfg,file);
    payload=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
    if(payload?.version!==1 || !payload.entries?.length)throw Error('云端库为空或格式异常，未写入');
    plan=await mergeSnapshot(local,payload.entries,'sxj-v17:'+cfg.repo+':'+cfg.branch);
    if(local.some(e=>e.id==='__blog_vault_meta__') && !payload.entries.some(e=>e.id==='__blog_vault_meta__') && payload.entries.some(e=>e.encrypted)) throw Error('远端缺少 Blog 恢复信息');
  }
  const media=await syncGitHubMedia(cfg,plan.rows);
  let tip=file.sha;
  if(plan.changed){
    const next={...payload,entries:plan.rows,updated_at:new Date().toISOString()};
    tip=await putDatabase(cfg,file.sha,next);
  }
  const result=await commitPlan(plan,local,media);
  if(!syncAgain && !media && tip){
    try{
      const digest=unchanged?proof.digest:await rowsDigest(plan.rows);
      localStorage.setItem(syncProofKey(cfg),JSON.stringify({tip,digest,at:Date.now()}));
    }catch(_){ /* Missing optional proof simply means another full read. */ }
  }
  return {...result,tip};
}
async function syncGitHubMedia(cfg, rows) {
  const needed = new Map();
  for (const e of rows) if (!e.deleted_at) for (const im of e.images||[]) needed.set(im.hash,e.category==='journal' && !im.sealed ? {...im,privateLegacy:true} : im);
  if (!needed.size) return 0;
  const response = await ghApiFetch(cfg,'data/media');
  if (!response.ok && response.status!==404) throw Error('图片清单读取失败');
  const list = response.ok ? await response.json() : [];
  if (!Array.isArray(list) || list.length>=1000) throw Error('图片清单不完整');
  const files = new Set(list.map(f=>f.name));
  let missing = 0;
  for (const [hash,im] of needed) {
    const rec = await idbGet('media',hash);
    const name = ['webp','jpg','png','jpeg'].map(ext=>hash+'.'+ext).find(n=>files.has(n));
    if (name && rec?.blob) continue;
    try {
      if (name) {
        const r = await ghApiFetch(cfg,'data/media/'+name);
        if (!r.ok) throw Error();
        const blob = new Blob([await checkedFile(cfg,await r.json())],{type:im.mime||'image/webp'});
        if (!await validMediaBlob(hash,blob)) throw Error();
        await idbPut('media',{hash,blob,mime:im.mime,size:blob.size});
      } else if (rec?.blob) {
        if (im.privateLegacy || !await validMediaBlob(hash,rec.blob)) { missing++; continue; }
        const ext = im.mime?.includes('webp')?'webp':'jpg';
        const r = await ghApiFetch(cfg,'data/media/'+hash+'.'+ext,'PUT',{
          message:'media: '+hash.slice(0,8),branch:cfg.branch,content:await blobToB64(rec.blob)
        });
        if (!r.ok) throw Error();
      } else missing++;
    } catch (_) { missing++; }
  }
  return missing;
}
async function commitPlan(plan,local,missing) {
  if (!await applySnapshot(local,plan.rows)) {
    syncAgain = true;
    return {missing,conflicts:0};
  }
  plan.checkpoint();
  const openId=readerState.id;
  const before=openId && local.find(e=>e.id===openId);
  await loadLocalEntries();
  renderAll();
  const after=openId && allEntries.find(e=>e.id===openId);
  if (openId && readerState.id===openId && before && after && canonical(before)!==canonical(after)) {
    if (reading) stopReading();
    if (readerState.editing || draftSession || document.getElementById('readerScroll')?.querySelector('.reader-title-input')) {
      showToast('另一端已更新 · 你的编辑会单独保留');
    } else if (after.deleted_at) {closeReader();showToast('另一端已删除，可从回收站恢复');}
    else await openReader(openId);
  }
  if (openId && !readerState.editing && typeof Sprout!=='undefined') Sprout.mount();
  return {missing,conflicts:plan.conflicts};
}
async function diskRequest(body) {
  const res = await fetch('./api/sync',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify(body),signal:AbortSignal.timeout(20000)});
  if (res.status===409) throw Error('磁盘有新版本，点同步重新核对');
  if (res.status===422) throw Error('批量删除或私密日志信息异常，请先检查备份');
  if (!res.ok) throw Error('磁盘同步失败 HTTP '+res.status+'，请重启随心记');
  const data = await res.json();
  if (!data.ok) throw Error('磁盘未确认');
  return data;
}
async function syncDisk() {
  setSyncUI('syncing','正在核对本机磁盘…');
  const data = await diskRequest({read_only:true});
  if (!data.revision) throw Error('请完全退出并重开随心记以更新服务');
  const local = await idbGetAll('entries');
  const plan = await mergeSnapshot(local,data.entries,'sxj-v17:disk');
  const media = new Map((await idbGetAll('media')).map(m=>[m.hash,m]));
  const result = await diskRequest({base_revision:data.revision,entries:plan.rows,media_hashes:[...media.keys()]});
  for (const h of result.need_upload) {
    const m=media.get(h);
    const res=await fetch('./api/media/'+h,{method:'POST',headers:{'Content-Type':m.mime||'image/webp'},body:m.blob});
    if (!res.ok) throw Error('图片写入磁盘失败，请点同步重试');
    const receipt=await res.json();
    if (!receipt.ok || receipt.hash!==h || receipt.bytes!==m.blob.size)
      throw Error('图片未完整写入，请点同步重试');
  }
  for (const h of result.need_download) {
    const res=await fetch('./api/media/'+h);
    if (!res.ok) throw Error('图片读取失败');
    const blob=await res.blob();
    if (!await validMediaBlob(h,blob)) throw Error('磁盘图片不完整，请核对备份后重试');
    await idbPut('media',{hash:h,blob,mime:blob.type,size:blob.size});
    media.set(h,{blob});
  }
  const missing=new Set(plan.rows.filter(e=>!e.deleted_at).flatMap(e=>(e.images||[]).map(i=>i.hash)).filter(h=>!media.get(h)?.blob));
  return commitPlan(plan,local,missing.size);
}
// Only fixed status values reach the loopback service. No note or GitHub settings.
function reportSync(disk,cloud,stage,code=0){
  if(!['localhost','127.0.0.1'].includes(location.hostname))return;
  fetch('./api/sync-status',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({disk,cloud,stage,code}),cache:'no-store'}).catch(()=>{});
}
function syncErrorText(err,stage){
  if(err.stage)return err.message;
  if(err instanceof SyntaxError)return '返回的数据格式有误，已停止同步';
  if(err.name==='TimeoutError' || /Load failed|Failed to fetch|NetworkError|aborted/i.test(err.message||''))
    return stage==='disk'?'无法确认磁盘写入，请检查 Mac 服务':'网络中断，恢复后自动核对';
  return err.message || '请检查本机存储和网络';
}
let syncRunning=null, syncAgain=false, manualRequested=false;
function syncWithServer(manual=false) {
  manualRequested ||= manual;
  if(syncRunning){syncAgain=true;return syncRunning}
  clearTimeout(pollTimer);
  const gen=++syncGeneration;
  cloudActiveAt=Date.now();
  syncRunning=Promise.resolve().then(async()=>{
    let conflicts=0;
    do {
      syncAgain=false;
      const local=['localhost','127.0.0.1'].includes(location.hostname);
      const cfg=getGitHubConfig(), cloud=Boolean(cfg.repo && cfg.key);
      let missing=0,tip='',stage='disk',diskOK=false,cloudOK=false;
      try{
        if(local){
          const disk=await syncDisk();
          missing=disk.missing;conflicts+=disk.conflicts;
          diskOK=!missing;
        }
        if(syncAgain)continue;
        if(cloud){
          stage='db';
          if(navigator.onLine===false)throw syncIssue('repo','已离线，联网后自动同步');
          if(!manualRequested && Date.now()<cloudRetryAt)throw syncIssue('repo','GitHub 正在限流，稍后自动重试');
          const result=await runGitHubBidirectionalSync(cfg);
          conflicts+=result.conflicts;missing=result.missing;tip=result.tip;
          cloudOK=!missing && !!tip;
          if(local && !syncAgain){
            stage='disk';diskOK=false;
            const disk=await syncDisk();
            conflicts+=disk.conflicts;missing=Math.max(missing,disk.missing);
            diskOK=!disk.missing;
          }
        }
        if(syncAgain)continue;
        cloudTip=tip;cloudProfile=profileOf(cfg);mediaPending=missing;pollErrors=0;
        const label=missing ? missing+' 张图片待同步' : cloud?'云端已核对':local?'仅本机磁盘已核对':'仅本机 · 未配置云端';
        const detail=missing?'文字已合并，图片将自动重试。也可点同步。':cloud && diskOK?'Mac 磁盘和私库均已核对':'';
        setSyncUI(missing||!cloud?'offline':'synced',label,detail);
        let result=missing?'media':cloud?'verified':'local';
        if(cloud && tip && !missing && !document.hidden && navigator.onLine!==false){
          try{
            const files=await cloudList(cfg);
            if(files.get('db.json')===tip){
              const peer=await acknowledge(cfg,files,tip,local,gen);
              if(peer!=null)result=peer?'received':'waiting';
            }else{
              cloudOK=false;result='changed';
              setSyncUI('syncing','云端有更新 · 等待核对');
            }
          }catch(_){
            result='receipt';
            setSyncUI('synced','云端已核对','设备回执暂不可用，稍后自动重试');
          }
        }
        if(syncAgain)continue;
        reportSync(diskOK,cloudOK,result);
        if(conflicts)showToast('已保留 '+conflicts+' 份冲突副本');
        else if(manualRequested)showToast(result==='changed'?'云端有更新，等待核对':label);
      }catch(err){
        cloudTip='';pollErrors++;
        const msg=syncErrorText(err,stage);
        const title=stage==='disk'?'Mac 磁盘待核对':diskOK?'Mac 已保存 · 云端待核对':'本机保留 · 云端待核对';
        setSyncUI('offline',title,msg+(err.status||!err.stage||err.uncertain?'':' · 将自动重试')+(stage==='disk'?'':lastVerifiedText(cfg)));
        reportSync(diskOK,cloudOK,err.stage||stage,err.status||0);
        if(manualRequested)showToast(msg);
      }
    }while(syncAgain);
  }).finally(()=>{syncRunning=null;manualRequested=false;scheduleCloudCheck()});
  return syncRunning;
}

function guardedEdit(original, edited, reason='编辑前') {
  if (edited.category==='journal' && (!blogUnlocked || !edited.encrypted || edited.title || edited.content || edited.tags?.length))
    throw Error('请先解锁 Blog');
  return new Promise((resolve,reject)=>{
    const tx=idb.transaction(['entries','history'],'readwrite');
    const store=tx.objectStore('entries'), read=store.get(original.id);
    let saved=edited;
    read.onsuccess=()=>{
      if (canonical(read.result)!==canonical(original)) {
        if (edited.deleted_at) {
          saved=null; showToast('记录已变化，请重新确认删除'); return;
        }
        saved={...edited, id:genId(), conflict_of:original.id,deleted_at:null};
      }
      if (saved.id===original.id) checkpoint(tx,read.result,edited.deleted_at?'删除前':reason);
      store.put(saved);
    };
    tx.oncomplete=()=>resolve(saved?.id);
    tx.onabort=()=>reject(tx.error);
  });
}

// Poll the small directory listing. No repeat download of db.json while idle.
let cloudTip='', cloudProfile='', pollTimer, pollErrors=0, mediaPending=0;
let pollBusy=false, syncGeneration=0, cloudActiveAt=Date.now();
const profileOf = cfg=>cfg.repo+'@'+cfg.branch;
function scheduleCloudCheck() {
  clearTimeout(pollTimer);
  const cfg=getGitHubConfig();
  if(!cfg.repo || !cfg.key || document.hidden || navigator.onLine===false) return;
  const interval=pollErrors?Math.min(180,10*2**Math.min(5,pollErrors)):
    mediaPending?35:Date.now()-cloudActiveAt<120000?12:45;
  pollTimer=setTimeout(checkCloudTip,Math.max(interval*1000,cloudRetryAt-Date.now()));
}
async function cloudList(cfg) {
  const res=await ghApiFetch(cfg,'data');
  if(!res.ok) throw Error('版本核对失败 HTTP '+res.status);
  const list=await res.json();
  if(!Array.isArray(list) || list.length>=1000) throw Error('版本清单不完整');
  const files=new Map(list.map(f=>[f.name,f.sha]));
  if(!files.get('db.json')) throw Error('无法确认云端数据库');
  return files;
}
// Git stores the digest of "blob <size>\0" plus the content. The receipt contains
// only a database version, no user-provided text, time, or device identifier.
async function receiptHash(tip){
  return gitBlobId(new TextEncoder().encode(tip));
}
async function acknowledge(cfg,files,tip,local,gen) {
  if(files.get('db.json')!==tip || gen!==syncGeneration || syncAgain) return;
  const mobile=/iPhone|iPod|Android.*Mobile/i.test(navigator.userAgent);
  if(!local && !mobile) return;
  const mine=local?'sxj-mac-received.txt':'sxj-phone-received.txt';
  const peer=local?'sxj-phone-received.txt':'sxj-mac-received.txt';
  const hash=await receiptHash(tip);
  if(gen!==syncGeneration || syncAgain) return;
  if(files.get(mine)!==hash) {
    // Check repository privacy again before writing an acknowledgement on a later poll.
    await requirePrivateRepo(cfg);
    if(gen!==syncGeneration || syncAgain) return;
    const res=await ghApiFetch(cfg,'data/'+mine,'PUT',{message:'sync receipt',content:btoa(tip),branch:cfg.branch,sha:files.get(mine)});
    if(!res.ok) throw Error('回执待重试');
  }
  if(gen!==syncGeneration || syncAgain || document.hidden) return;
  const received=files.get(peer)===hash;
  const other=local?'手机':'Mac';
  const detail=(local?'Mac 磁盘已核对 · ':'')+(received?'对方已接收本次云端版本':'对方打开新版并接收后会更新');
  setSyncUI('synced',received?other+'已接收':'云端已核对 · 等待'+other,detail+' · '+new Date().toLocaleTimeString());
  return received;
}
async function checkCloudTip(){
  clearTimeout(pollTimer);
  if(document.hidden || navigator.onLine===false || syncRunning || pollBusy) return;
  const cfg=getGitHubConfig();
  if(!cfg.repo || !cfg.key || !/^[\w.-]+\/[\w.-]+$/.test(cfg.repo)) return;
  const gen=syncGeneration;
  pollBusy=true;
  try {
    if(!cloudTip || mediaPending || cloudProfile!==profileOf(cfg)) return await syncWithServer(false);
    const files=await cloudList(cfg);
    if(gen!==syncGeneration || document.hidden || syncRunning) return;
    if(files.get('db.json')!==cloudTip) return await syncWithServer(false);
    const peer=await acknowledge(cfg,files,cloudTip,['localhost','127.0.0.1'].includes(location.hostname),gen);
    if(peer!=null)reportSync(true,true,peer?'received':'waiting');
    pollErrors=0;
  } catch(err) {
    if(gen===syncGeneration){
      pollErrors++;
      setSyncUI('offline','自动核对待重试',syncErrorText(err,'list')+' · 稍后自动重试'+lastVerifiedText(cfg));
      reportSync(true,false,err.stage||'list',err.status||0);
    }
  } finally {pollBusy=false;scheduleCloudCheck()}
}
function startCloudChecks(){
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden) clearTimeout(pollTimer);
    else cloudActiveAt=Date.now();
  });
  window.addEventListener('offline',()=>{
    clearTimeout(pollTimer);
    setSyncUI('offline','离线 · 仅本机','恢复网络后将自动核对');
  });
  document.addEventListener('pointerdown',()=>{cloudActiveAt=Date.now()},{passive:true});
}
