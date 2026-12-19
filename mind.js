// Notes stay authoritative. Only a newly authored or explicitly requested note can submit a job.
const Mind=(()=>{
const endpoint='https://sxj-notes-7cf19.domire-sxj-7cf19.workers.dev';
const el=(t,c='',s='')=>{const n=document.createElement(t);n.className=c;n.textContent=s;return n};
const button=(s,fn,c='')=>{const b=el('button',c,s);b.type='button';b.onclick=async()=>{if(b.disabled)return;b.disabled=true;try{await fn()}catch(e){showToast(e.message||'操作未完成');const msg=b.closest('dialog')?.querySelector('.mi-error');if(msg)msg.textContent=e.message}finally{b.disabled=false}};return b};
const line=(...kids)=>{const n=el('div','mi-line');n.append(...kids);return n};
const opt=k=>localStorage.getItem('mind-'+k)!=='off';
const safe=e=>e&&!e.deleted_at&&!e.id.startsWith('__')&&!e.conflict_of&&(e.encrypted?e.category==='journal'&&blogUnlocked&&blogPlainCache.has(e.id):Sprout.readable(e));
const decode=e=>e.encrypted?getBlogDecryptedEntry(e):e;
const raw=id=>allEntries.find(e=>e.id===id);
const get=id=>safe(raw(id))?decode(raw(id)):null;
const rows=()=>allEntries.filter(safe).map(decode);
const title=e=>String(e.title||e.mind?.result?.title||e.content||'无标题').slice(0,48);
const date=e=>parseEntryDateStr(e.created_at);
const uri=(p,data={})=>fetch('./api/local/'+p,{method:'POST',headers:{'Content-Type':'application/json','X-SXJ-Local':'desk'},body:JSON.stringify(data),cache:'no-store'}).then(r=>{if(!r.ok)throw Error('请重新打开 Mac 版');return r.json()});
let token='',dialog,keys,busy=false,timer,starting=false;
const v=crypto.subtle;
function popup(name){
 if(dialog){dialog.close();dialog.remove()}
 const d=dialog=el('dialog','mi-dialog');d.setAttribute('aria-label',name);
 const msg=el('div','mi-error');msg.role='status';
 d.append(line(el('h2','',name),button('关闭',()=>d.close(),'mi-right')),msg);
 document.body.append(d);d.onclose=()=>{d.remove();if(d===dialog)dialog=null};d.showModal();return d
}
function locked(){
 if(dialog){dialog.close();dialog.remove();dialog=null}
 sx('mi-actions')?.replaceChildren();
 if(readerState.id&&!readerState.editing&&isOrdinary(raw(readerState.id)))setTimeout(()=>mount(readerState.id),0);
}
function readJobs(){try{return JSON.parse(localStorage.getItem('mind-queue')||'[]')}catch{return []}}
function jobFor(id){return readJobs().find(j=>j.note===id)}
function remember(j,remove=false){
 const items=readJobs().filter(x=>x.note!==j.note);
 if(!remove)items.push(j);
 localStorage.setItem('mind-queue',JSON.stringify(items));
}
async function post(data,key=token){
 const r=await fetch(endpoint+(data.op==='redeem'?'/pair':''),{method:'POST',body:JSON.stringify(data),headers:{...(key?{Authorization:'Bearer '+key}:{}),'Content-Type':'application/json'},credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(18000)});
 const o=await r.json();if(o.error)throw Object.assign(Error(o.error),{stop:true});if(!r.ok)throw Error('暂未连接');return o;
}
function deviceKeys(){
 if(!keys)keys=new Promise((resolve,reject)=>{
  const r=indexedDB.open('sxj-note-keys',1);r.onupgradeneeded=()=>r.result.createObjectStore('local');
  r.onerror=()=>reject(r.error);r.onsuccess=()=>{
   const db=r.result,read=db.transaction('local').objectStore('local').get('device');
   read.onerror=()=>reject(read.error);read.onsuccess=async()=>{
    if(read.result)return resolve(read.result);
    try{
     const pair=await v.generateKey({name:'RSA-OAEP',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},false,['decrypt','encrypt']);
     const tx=db.transaction('local','readwrite');tx.objectStore('local').add(pair,'device');tx.oncomplete=()=>resolve(pair);tx.onabort=()=>reject(Error('请重开随心记'));
    }catch(e){reject(e)}
   }
  }
 });return keys
}
async function unbox(b){
 const d=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));
 const key=await v.decrypt({name:'RSA-OAEP'},(await deviceKeys()).privateKey,d(b.wrapped));
 const aes=await v.importKey('raw',key,'AES-GCM',false,['decrypt']);
 return JSON.parse(new TextDecoder().decode(await v.decrypt({name:'AES-GCM',iv:d(b.iv)},aes,d(b.data))));
}
const sensitive=e=>!e?.content?.trim()||e.mind?.blocked||e.clip||e.source_url||e.tags?.some(t=>/^#?(AI回答|隐私|财务|仅本机)$/.test(t))||/(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_\w{12,}|github_pat_|#仅本机|#财务|#隐私|BEGIN .*PRIVATE KEY)/i.test(e.content);
function suggestions(e){
 if(!opt('cross'))return [];
 const project=x=>({id:x.id,title:x.title||'',content:x.content||'',tags:x.tags||[],category:'idea'});
 return Sprout.rank(project(e),rows().filter(o=>!sensitive(o)&&!o.mind?.kind&&!o.sprout&&(e.encrypted||!o.encrypted)).map(project)).slice(0,5).map((h,i)=>{
   const z=h.e.content,p=Math.max(0,z.indexOf(h.word)-80);
   return {ref:'R'+(i+1),text:z.slice(p,p+240),id:h.e.id}
 });
}
const trim=(s,n=150)=>typeof s==='string'?s.trim().slice(0,n):'';
function sanitize(o,e,refs){
 const valid=a=>(Array.isArray(a)?a:[]).filter(x=>trim(x?.quote,220).length>=2&&e.content.includes(trim(x.quote,220)));
 const items=(a,n)=>valid(a).filter(x=>trim(x.text)).slice(0,n).map(x=>({text:trim(x.text,240),quote:trim(x.quote,220)}));
 const relations=[];
 for(const x of valid(o.relations)){
   const r=refs.find(a=>a.ref===x.ref),s=trim(x.oldQuote,220),peer=get(r?.id);
   if(!r||!peer||(!e.encrypted&&peer.encrypted)||s.length<2||!r.text.includes(s)||!peer.content.includes(s)||sensitive(peer)||!trim(x.reason))continue;
   relations.push({id:r.id,type:trim(x.type,10),reason:trim(x.reason),quote:trim(x.quote,220),oldQuote:s});
 }
 if(!trim(o.clean,36000))throw Object.assign(Error('整理稿为空，请重试'),{stop:true});
 return {title:trim(o.title,60),clean:trim(o.clean,36000),tags:(Array.isArray(o.tags)?o.tags:[]).map(t=>trim(t,18).replace(/[^\p{L}\p{N}_-]/gu,'')).filter(t=>t&&!/^(收藏|剪藏|AI回答|隐私|财务|密钥|仅本机|待办|已发布)$/i.test(t)).slice(0,4),todos:items(o.todos,4),sprouts:items(o.sprouts,2),relations:relations.slice(0,3)};
}
// Atomic compare-and-swap. A stale AI reply never creates a conflict duplicate.
async function commit(changes,guards=[]){
 const prepared=[];
 for(const [orig,next] of changes){
   const row={...next,updated_at:new Date().toISOString()};
   prepared.push([orig,row.category==='journal'?await encryptJournalEntryForSave(row):row]);
 }
 const checks=guards.concat(prepared.map(([orig,n])=>orig||{id:n.id,absent:true}));
 await new Promise((resolve,reject)=>{
   const tx=idb.transaction(['entries','history'],'readwrite'),st=tx.objectStore('entries');
   let n=checks.length;
   for(const r of checks){
     const q=st.get(r.id);q.onsuccess=()=>{
       if(r.absent?q.result!=null:canonical(q.result)!==canonical(r)){tx.abort();return}
       if(!--n)for(const [a,b] of prepared){if(a)checkpoint(tx,a,'整理或关联前');st.put(b)}
     };
   }
   tx.oncomplete=resolve;tx.onabort=()=>reject(Object.assign(Error('记录已变化，请重新打开'),{stop:true}));
 });
 await loadLocalEntries();renderAll();syncWithServer(false);
}
async function change(e,fn,guards=[]){
 const a=raw(e.id);
 if(!get(e.id)||a.updated_at!==e.updated_at)throw Error('请重新打开记录');
 const next=structuredClone(e);next.mind??={};fn(next.mind,next);
 await commit([[a,next]],guards);
}
function refresh(id){
 if(readerState.id===id&&!readerState.editing&&sx('readerOverlay').classList.contains('open')&&!sx('readerTitleHeading')?.isContentEditable)mount(id)
}
async function schedule(e,force=false){
 if(!e||sensitive(e))return;
 if(!force&&(e.mind?.kind||e.sprout||(e.encrypted&&!opt('private'))))return;
 const job={id:genId(),note:e.id,stamp:e.updated_at,force,tries:0};
 remember(job);refresh(e.id);wake();
}
function wake(ms=100){clearTimeout(timer);timer=setTimeout(processNext,ms)}
async function processNext(){
 if(busy||!token||!opt('enabled')||!navigator.onLine||!idb||document.hidden)return;
 const j=readJobs().find(j=>!j.error&&get(j.note)&&(!raw(j.note).encrypted||opt('private')));
 if(!j)return;
 const e=get(j.note);busy=true;let delay=200;
 const active=()=>jobFor(j.note)?.id===j.id;
 try{
   if(e.updated_at!==j.stamp||sensitive(e)){remember(j,true);return}
   if(readerState.id===j.note&&readerState.editing){delay=5000;return}
   if(!j.parts){
     const parts=e.content.match(/[\s\S]{1,5600}/gu)||[];
     if(parts.length>16)throw Object.assign(Error('请按章节拆分超长日记'),{stop:true});
     const candidates=suggestions(e);
     j.parts=parts.map(()=>({id:genId()}));
     const ids=candidates.map(r=>r.id);
     if(e.encrypted)j.sealed=await aesEncryptJSON(blogCryptoKey,{ids});else j.ids=ids;
     // Only opaque handles on disk; quotes are rebuilt after unlock.
     remember(j);
   }
   const parts=e.content.match(/[\s\S]{1,5600}/gu)||[];
   const ids=j.sealed?(await aesDecryptJSON(blogCryptoKey,j.sealed.iv,j.sealed.ct)).ids:j.ids;
   const refs=ids.map((id,i)=>{const peer=get(id);if(!peer||!opt('cross')||sensitive(peer)||(!e.encrypted&&peer.encrypted))return null;
     const word=Sprout.terms(e.content).find(t=>peer.content.includes(t));const start=Math.max(0,peer.content.indexOf(word)-80);
     return {ref:'R'+(i+1),id,text:peer.content.slice(start,start+240)}
   }).filter(Boolean);
   const publicKey=await v.exportKey('jwk',(await deviceKeys()).publicKey);
   const results=[];
   for(const [i,p] of j.parts.entries()){
     if(!active()||get(e.id)?.updated_at!==j.stamp||!opt('enabled')||e.encrypted&&!opt('private'))return;
     let r=p.sent?await post({op:'get',id:p.id}):null;
     if(!r||r.absent)r=await post({op:'run',id:p.id,text:parts[i],date:date(e),refs:refs.map(({ref,text})=>({ref,text})),publicKey});
     if(!r.busy)p.sent=true;
     if(!active()||!get(e.id))return;
     if(r.waiting||r.busy){j.sent=!!r.waiting;j.tries=0;remember(j);delay=2300;refresh(e.id);return}
     results.push(sanitize(await unbox(r.box),e,refs));
   }
   if(!active()||get(e.id)?.updated_at!==j.stamp||!opt('enabled')||e.encrypted&&!opt('private'))return;
   if(readerState.id===j.note&&readerState.editing){delay=5000;return}
   const merged={...results[0],clean:results.map(x=>x.clean).join('\n\n')};
   for(const k of ['todos','sprouts','relations'])merged[k]=results.flatMap(x=>x[k]).slice(0,8);
   await change(e,(m,n)=>{
     if(m.result)m.previous=m.result;
     m.result=merged;delete m.stale;
     if(!n.title&&merged.title)n.title=merged.title;
     n.tags=[...new Set([...(n.tags||[]),...merged.tags])];
   });
   if(active())remember(j,true);
   for(const p of j.parts)post({op:'ack',id:p.id}).catch(()=>{});
   if(!draftSession&&!dialog)showToast('日记已整理 · 原文已保留',()=>{if(get(e.id))openReader(e.id)},'查看');
 }catch(err){
   if(active()&&get(j.note)){
     if(err.stop||++j.tries>=4)j.error=err.stop?err.message:'网络或服务暂不可用，请重试';
     remember(j);delay=4000;
   }
 }finally{busy=false;refresh(j.note);wake(delay)}
}


function direct(e,list=rows()){
 return list.filter(x=>x.id!==e.id&&(e.mind?.links?.includes(x.id)||x.mind?.links?.includes(e.id)))
}
function family(e,list=rows()){
 return list.filter(x=>x.id!==e.id&&(e.mind?.parents?.includes(x.id)||x.mind?.parents?.includes(e.id)||x.mind?.exported===e.id||e.mind?.exported===x.id))
}
function atlas(e){
 const pool=allEntries.filter(Sprout.eligible),links=direct(e,pool);
 return [...links,...family(e,pool).filter(x=>!links.includes(x))].map(other=>({other,saved:other,direct:true,reason:links.includes(other)?'已建立双向关联':e.mind?.parents?.includes(other.id)?'想法来源':'从这条记录衍生',question:'打开笔记查看来源或继续发芽'}));
}
async function connect(a,b,detach=false){
 let x=get(a),y=get(b);if(!x||!y||a===b)throw Error('请先解锁或刷新');
 if(detach){
  const changes=[x,y].filter(t=>t.mind?.links?.includes(t===x?b:a)).map(t=>[raw(t.id),{...t,mind:{...t.mind,links:t.mind.links.filter(z=>z!==(t===x?b:a))}}]);
  if(changes.length)await commit(changes)
 }else if(!direct(x).some(t=>t.id===b)){
  if(y.encrypted&&!x.encrypted)[x,y]=[y,x];
  await change(x,m=>{m.links=[...new Set([...(m.links||[]),y.id])]},[raw(y.id)]);
 }
 refresh(readerState.id);
}
function selectPeer(e){
 const d=popup('关联旧文'),input=el('input'),box=el('div');
 input.type='search';input.placeholder='搜标题或原话';d.append(input,box);
 const linked=new Set(direct(e).map(z=>z.id));const list=rows().filter(t=>t.id!==e.id&&!linked.has(t.id));
 input.oninput=()=>{box.replaceChildren(...list.filter(t=>(title(t)+t.content).includes(input.value.trim())).slice(0,25).map(t=>button((t.encrypted?'私密 · ':'')+date(t)+'　'+title(t),async()=>{await connect(e.id,t.id);d.close()},'mi-item')));if(!box.children.length)box.textContent='没有匹配的笔记'};
 input.oninput();input.focus()
}
function editor(e){
 const d=popup('编辑整理稿'),input=el('textarea');input.value=e.mind.result.clean;input.rows=11;
 d.append(input,button('保存修改',async()=>{if(!input.value.trim())throw Error('请保留正文');
 await change(e,m=>{m.previous=structuredClone(m.result);m.result.clean=input.value.trim();m.result.manual=true});d.close();refresh(e.id)},'mi-primary'))
}
function derive(e,type,text='',peer,skipKey){
 const outgoing=type==='export',todo=type==='todo',topic=type==='topic'||outgoing;
 const d=popup(outgoing?'转入普通选题库':todo?'确认待办':topic?'保存选题':'写下新的想法');
 const body=el('textarea');body.rows=4;body.value=text;body.placeholder=todo?'要做的事情':'想继续追问什么？';
 d.append(el('p','',outgoing?'普通库将只收到以下文字。请先删去私密信息，来源仅在解锁后可见。':'来源 · '+title(e)),body);
 const picks=[];
 if(!todo&&!outgoing){
   const options=[peer,...direct(e),...rows().filter(t=>e.mind?.result?.relations?.some(r=>r.id===t.id))].filter(Boolean);
   for(const t of [...new Map(options.map(x=>[x.id,x])).values()]){
     const label=el('label'),check=el('input');check.type='checkbox';check.checked=t.id===peer?.id;
     label.append(check,document.createTextNode(' 共同来源 · '+(t.encrypted?'私密 · ':'')+title(t)));d.append(label);picks.push([check,t]);
   }
 }
 const save=async makeTopic=>{
   if(!body.value.trim())throw Error('请写下内容');
   const sources=[e,...picks.filter(([c])=>c.checked).map(([,x])=>x)];
   if(sources.some(x=>get(x.id)?.updated_at!==x.updated_at))throw Error('来源已有变化，请重新打开');
   const priv=!outgoing&&sources.some(x=>x.encrypted);
   const parents=outgoing?[]:sources.map(x=>x.id);
   const t=new Date().toISOString(),id=genId();
   const kind=todo?'todo':makeTopic?'topic':'sprout';
   const duplicate=rows().find(x=>x.mind?.kind===kind&&!!x.encrypted===!!priv&&x.content===body.value.trim()&&(outgoing||x.mind.parents?.includes(e.id)));
   if(duplicate){d.close();await openReader(duplicate.id);return}
   const newRow={id,created_at:t,updated_at:t,device:phoneEditor()?'iphone':'mac',category:priv?'journal':makeTopic?'topic':'idea',
      title:'',content:body.value.trim(),tags:makeTopic?['选题']:[],images:[],deleted_at:null,mind:{kind,parents,blocked:!!e.mind?.blocked}};
   if(todo&&!priv)newRow.task_status='pending';
   const batch=[[null,newRow]];
   if(skipKey||outgoing){
     const next=structuredClone(e);next.mind??={};
     if(skipKey)next.mind.skip=[...new Set([...(next.mind.skip||[]),skipKey])];
     if(outgoing)next.mind.exported=id;
     batch.push([raw(e.id),next]);
   }
   await commit(batch,sources.map(x=>raw(x.id)));d.close();refresh(e.id);
   showToast(priv?'已加密保存到私密日志':todo?'已加入待办':makeTopic?'已存选题':'已存发芽',()=>openReader(id),'查看')
 };
 const actions=line(button(outgoing?'确认转出':todo?'加入待办':topic?'保存选题':'保存发芽',()=>save(topic),'mi-primary'));
 if(!topic&&!todo)actions.append(button('作为选题',()=>save(true)));d.append(actions);
}
function mount(id){
 const e=get(id),top=sx('mi-top'),zone=sx('mi-actions');
 if(!top||!zone||readerState.editing)return;
 top.replaceChildren();zone.replaceChildren();if(!e)return;
 const m=e.mind||{},a=m.result,j=jobFor(id),body=sx('readerScroll').querySelector('.reader-body');
 if(!body)return;
 const controls=line(),actions=line();top.append(controls);zone.append(actions);
 if(a&&!m.stale){
   const heading=sx('readerTitleHeading');if(heading&&!heading.isContentEditable)heading.textContent=e.title||title(e);
   const clean=el('div','mi-clean',a.clean);top.append(clean);body.hidden=true;
   const toggle=button('看原话',()=>{body.hidden=!body.hidden;clean.hidden=!body.hidden;toggle.textContent=body.hidden?'看原话':'看整理稿'});
   controls.append(el('span','mi-kicker',a.manual?'已手改':'AI 整理'),toggle,button('改稿',()=>editor(e)));
   if(m.previous)controls.append(button('换回上版',async()=>{await change(e,x=>{[x.result,x.previous]=[x.previous,x.result]});refresh(id)}))
 }else{body.hidden=false;if(m.stale&&a){const history=el('details');history.append(el('summary','','原文已改 · 查看上次整理稿'),el('p','mi-clean',a.clean));top.append(history)}}
 if(j)top.append(el('p','mi-caption',j.error||(j.sent?'云端已受理 · 等待取回':'原文已存 · 等待提交')+(!token?'，请配对设备':'')));
 if(!sensitive(e)){
  actions.append(button(j?.error?'重试':a?'重新整理':'AI 整理',async()=>{
    if(!token||!opt('enabled')||(e.encrypted&&!opt('private')))return settings();
    if(j&&!j.error)return showToast('已加入队列');
    if(a?.manual&&!confirm('会保留手改版供恢复，继续重新整理？'))return;
    await schedule(e,true)
  },'mi-primary'));
 }else actions.append(el('small','',m.blocked?'仅本机处理':'保留原文 · 未启用云端整理'));
 actions.append(button('＋ 关联',()=>selectPeer(e)),button('发芽',()=>derive(e,'sprout')),button('当日日记',()=>day(date(e))));
 if(e.encrypted&&m.kind==='sprout')actions.append(button('转为私密选题',async()=>{await change(e,(x,n)=>{x.kind='topic';n.tags=[...new Set([...n.tags,'选题'])]});refresh(id)}));
 if(m.kind==='todo'&&e.encrypted)actions.append(button(m.done?'已完成 · 撤销':'完成私密待办',async()=>{await change(e,x=>x.done=!x.done);refresh(id)}));
 if(e.encrypted&&m.kind==='topic'&&!get(m.exported))actions.append(button('转为普通选题',()=>derive(e,'export',e.content)));
 if(!e.clip&&!e.source_url)actions.append(button(m.blocked?'允许云端整理':'仅保存原文',async()=>{
   if(j)remember(j,true);await change(e,x=>x.blocked=!x.blocked);refresh(id);if(m.blocked&&!token)settings()
 }));
 const peers=direct(e),kin=family(e);
 if(peers.length||kin.length)zone.append(el('h3','','有关的记录'));
 for(const x of [...peers,...kin.filter(y=>!peers.some(p=>p.id===y.id))]){
   const linked=peers.some(y=>y.id===x.id),kind=linked?'双向':m.parents?.includes(x.id)?'来源':x.mind?.kind==='todo'?'待办':'衍生';
   const l=line(button((x.encrypted?'私密 · ':'')+kind+'　'+title(x),()=>openReader(x.id),'mi-link'));
   if(linked)l.append(button('一起发芽',()=>derive(e,'sprout','',x)),button('解除',()=>connect(id,x.id,true)));
   zone.append(l)
 }
 if(!a||m.stale)return;
 const skipped=k=>m.skip?.includes(k);
 const skip=k=>button('忽略',async()=>{await change(e,x=>x.skip=[...(x.skip||[]),k]);refresh(id)});
 for(const r of a.relations||[]){
   const x=get(r.id),k='r'+r.id;
   if(!x||skipped(k)||peers.some(t=>t.id===r.id)||!x.content.includes(r.oldQuote)||sensitive(x))continue;
   const card=el('section','mi-suggestion');card.append(el('span','mi-kicker','发现关联 · '+r.type),el('p','',r.reason),el('blockquote','','“'+r.quote+'”\n↔ “'+r.oldQuote+'”'),button(date(x)+' · '+title(x),()=>openReader(x.id),'mi-link'),line(button('建立关联',()=>connect(id,x.id),'mi-primary'),button('一起发芽',()=>derive(e,'sprout','',x)),skip(k)));zone.append(card);
 }
 for(const [key,kind,name] of [['todos','todo','待办'],['sprouts','sprout','发芽']])for(const t of a[key]||[]){
   const k=kind+t.text;if(skipped(k))continue;
   const card=el('section','mi-suggestion');
   card.append(el('span','mi-kicker',name+'建议'),el('p','',t.text),el('blockquote','','原话 · '+t.quote),line(button(kind==='todo'?'确认待办':'继续发芽',()=>derive(e,kind,t.text,null,k),'mi-primary'),skip(k)));zone.append(card)
 }
}


function day(when=toLocalDateStr(new Date())){
 const d=popup('当日日记'),picker=el('input'),view=el('div'),label=el('span','mi-caption');
 picker.type='date';picker.value=when;picker.onchange=()=>day(picker.value);
 const jump=n=>{const x=new Date(when+'T12:00:00');x.setDate(x.getDate()+n);day(toLocalDateStr(x))};
 d.append(line(button('‹ 前一天',()=>jump(-1)),picker,button('后一天 ›',()=>jump(1)),button('今天',()=>day())),label,view);
 const parts=rows().filter(e=>date(e)===when&&!e.clip&&!e.mind?.kind&&!e.sprout).reverse();
 const todo=rows().filter(x=>x.encrypted&&x.mind?.kind==='todo'&&!x.mind.done);
 label.textContent=parts.length+' 段记录 · '+parts.filter(x=>x.mind?.result&&!x.mind.stale).length+' 段已整理 · '+(blogUnlocked?'含解锁的私密日志':'私密日志需解锁');
 for(const x of parts){
  const a=x.mind?.stale?null:x.mind?.result;
  const block=el('section','mi-day'),para=el('p','mi-clean',a?.clean||x.content);
  const bar=line(el('span','mi-kicker',formatHHMM(x.created_at)+(x.encrypted?'　私密':'')+(a?' · 整理稿':'')),
     button('打开记录',()=>{d.close();openReader(x.id)},'mi-right'));
  if(a){let orig=false;const t=button('原话',()=>{orig=!orig;para.textContent=orig?x.content:a.clean;t.textContent=orig?'整理稿':'原话'});bar.append(t)}
  block.append(bar,para);
  if(a)for(const [k,items] of [['todo',a.todos],['sprout',a.sprouts]])for(const o of items||[])
   if(!x.mind.skip?.includes(k+o.text))block.append(button((k==='todo'?'待办':'发芽')+' · '+o.text,()=>derive(x,k,o.text,null,k+o.text),'mi-item'));
  view.append(block)
 }
 if(!parts.length)view.append(el('p','','这一天还没有可读记录。'));
 if(!blogUnlocked)view.append(button('解锁私密日志',()=>{d.close();requestOpenBlog()}));
 if(todo.length)d.append(el('h3','','私密待办 · 全部未完成'),...todo.map(t=>button(t.content,()=>{d.close();openReader(t.id)},'mi-item')))
}
function settings(){
 const d=popup('AI 与设备'),status=el('p','mi-stat','正在检查连接…');
 d.append(status,el('p','mi-caption','DeepSeek Flash · 每月 8 元上限按高峰价预估，含在途预留。真实扣费以模型账单为准。'));
 if(isMacOrigin()){
   d.append(button('生成手机配对码',async()=>{
     if(!token)throw Error('请重新启动 Mac 随心记');
     const {code}=await post({op:'pair'});const row=el('section','mi-pair');
     row.append(el('strong','',code.slice(0,4)+' '+code.slice(4)),el('small','','5 分钟内有效，仅可使用一次。手机打开「同步与数据 → AI 与设备」输入。'));
     d.querySelector('.mi-pair')?.remove();status.after(row);
     setTimeout(()=>row.remove(),300000)
   },'mi-primary'));
 }else{
   const input=el('input');input.type='password';input.inputMode='numeric';input.placeholder='Mac 上的 8 位配对码';input.autocomplete='one-time-code';
   d.append(input,button('配对并验证',async()=>{
    let key=input.value.trim().replace(/ /g,'');
    if(/^\d{8}$/.test(key))key=(await post({op:'redeem',code:key},'')).token;
    if(!/^[a-zA-Z0-9_-]{24}$/.test(key))throw Error('请填写随心记配对码，不要填写 API 密钥');
    await post({op:'stats'},key);token=key;localStorage.setItem('mind-device',token);if(sx('mi-join'))sx('mi-join').hidden=true;settings();wake()
   },'mi-primary'));
   if(token)d.append(button('解除本机配对',()=>{localStorage.removeItem('mind-device');token='';sx('mi-join').hidden=false;settings()}))
 }
 if(token)post({op:'stats'}).then(r=>status.textContent='已连接 · '+r.month+'　'+r.n+' 次任务　¥ '+(r.micro/1e6).toFixed(4)).catch(()=>status.textContent='暂时未连通，请检查网络和配对');
 else status.textContent='未配对 · 在 Mac 个人助理 → AI 与设备，生成手机配对码。';
 for(const [k,name] of [['enabled','启用云端 AI'],['auto','新记录保存时自动整理'],['private','允许整理私密日志'],['cross','允许参考相关旧文摘录']]){
   const l=el('label','mi-pref',name),c=el('input');c.type='checkbox';c.checked=opt(k);c.onchange=()=>{localStorage.setItem('mind-'+k,c.checked?'on':'off');wake()};l.append(c);d.append(l);
 }
 d.append(el('p','mi-caption','提交正文和最多 5 段旧文给 Cloudflare 与 DeepSeek。仅保存的记录、收集箱和健康数据不会自动提交。服务商可能按政策使用去标识化输入输出。关闭开关不能撤回已提交的任务。'));
 const jobs=readJobs().filter(j=>get(j.note));
 if(jobs.length)d.append(el('h3','','本机待处理'),...jobs.map(j=>button(title(get(j.note))+' · '+(j.error||'等待整理'),()=>{d.close();openReader(j.note)},'mi-item')));
}
async function start(){
 if(starting)return;starting=true;
 try{token=isMacOrigin()?(await uri('token')).token||'':localStorage.getItem('mind-device')||''}catch{}
 
 if(!token&&!isMacOrigin())sx('mi-join').hidden=false;
 addEventListener('online',()=>wake());addEventListener('pageshow',()=>wake());
 document.addEventListener('visibilitychange',()=>{if(!document.hidden)wake()});
 wake();
}
function prepare(){
 const c=sx('mi-auto');if(!c)return;
 c.checked=opt('auto')&&opt('enabled')&&!!token&&(composerCat!=='journal'||opt('private'));
 c.onchange=()=>{if(c.checked&&(!token||!opt('enabled')||composerCat==='journal'&&!opt('private'))){c.checked=false;settings()}scheduleDraft()};
}
function stamp(e){
 if(e.content?.trim()&&!editingEntryId&&e.category!=='secret'){
   e.mind={blocked:!sx('mi-auto').checked};
 }
}
function after(id){
 const e=get(id);
 if(e&&!sensitive(e))schedule(e).catch(()=>showToast('原文已存 · 请手动整理'))
}
function edit(e,old){
 if(e.mind&&e.content!==old.content){
   e.mind={...e.mind,stale:true,skip:[]}
 }
}
return {start,stamp,prepare,after,edit,settings,day,mount,locked,wake,atlas,connect,uri,rows,title,get,button,el,line,jobFor};
})();
