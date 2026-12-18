// Local, reader-initiated retrieval. Only the confirmed question & two IDs travel
// as an ordinary note. Render source text from the current, readable rows only.
const Sprout = (() => {
  const leaf = '<svg viewBox="0 0 28 28" width="21" height="21" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round"><path d="M14 24Q15 13 7 10M14 20Q14 11 21 7"/><path fill="#c3d7b3" d="M12 15Q3 16 3 6Q13 6 12 15ZM16 13Q14 4 25 3Q25 13 16 13Z"/></svg>';
  const topics = [
    ['定价|溢价|价格策略','如果同样的东西卖两种价格，顾客愿意为哪一点多付钱？'],
    ['品牌|用户需求|消费者','从这两次观察里，哪一个真实的购买决定最能检验你的判断？'],
    ['剧本|戏剧|角色冲突|编剧','如果只写一场戏，哪两个人各自想要什么，为什么只能有一个人如愿？'],
    ['创作|写作|选题|灵感','如果把这两次想法写成一个开头，你会先讲哪个具体场景？'],
    ['短视频|拍摄|镜头|剪辑','只能保留一个画面来表达这两条记录的交集，你会拍什么？'],
    ['梦境|梦见|做梦|噩梦','两次记录里，醒来后留得最久的情绪有什么不同？'],
    ['八字|四柱|命理','回头对照这两次记录，哪些观察可以核实，哪些仍是推测？'],
    ['心理学|认知|思维模式|自我觉察','这两次判断背后，你默认了什么？有没有一个反例？'],
    ['投资|交易策略|估值','回看这两次判断，哪条当时就能知道的证据会让你改变主意？'],
    ['习惯|拖延|执行力','两次记录里反复卡住的是哪一步？今天能把它缩小到什么程度？']
  ].map(([words,q])=>[new RegExp(words,'u'),q]);
  const ignored = /^(?:想法|选题|笔记|记录|日记|生活|待办|收藏|已发布|今天|昨天|明天|自己|这个|那个|这样|时候|东西|现在|感觉|已经|我们|他们|还是|可以|就是|怎么|什么|如果|因为|所以|一个|一下|真的|问题|觉得|需要|以后|很多|没有|然后|有点|最近|应该|非常|可能|如何|开始|之前|起来|其实|但是|一定|一直|一下子|为什么|自己的|一个人|的时候|不知道|我觉得)$/u;
  const readable = e => isOrdinary(e) && e.privacy!=='private' &&
    !/#隐私|#财务|privacy:\s*private/i.test((e.title||'')+' '+(e.content||'')) &&
    !e.tags?.some(t=>/^#?(隐私|财务)$/.test(t)) && !e.ct && !e.iv && !e.id.startsWith('__');
  const eligible = e => readable(e) && !e.sprout && !e.conflict_of &&
    !e.clip && !e.source_url && !e.tags?.some(t=>/^#?(?:AI\s*回答|收藏|剪藏)$/i.test(t)) && !!e.content?.trim();
  const refs = e => {
    const ids=e?.sprout?.sources;
    if(e?.sprout?.v===2 && Array.isArray(ids) && ids.length===1 && typeof ids[0]==='string' && ids[0]!==e.id)return ids;
    return e?.sprout?.v===1 && Array.isArray(ids) && ids.length===2 && ids[0]!==ids[1] &&
      ids.every(id=>typeof id==='string' && id!==e.id) ? ids : [];
  };
  const clean = e => (e.content||'').replace(/https?:\/\/\S+|#[^\s#]+/giu,' ').trim();
  const tags = e => (e.tags||[]).map(t=>String(t).replace(/^#/,'').trim()).filter(t=>t && t.length<=24 && !ignored.test(t));
  const clip = (text,word) => {
    const s=text.trim(), i=s.indexOf(word);
    let start=Math.max(0,i-36);
    if(start) start=Math.max(start, s.lastIndexOf('。',i)+1,s.lastIndexOf('\n',i)+1);
    return (start?'…':'')+s.slice(start,start+105).trim()+(start+105<s.length?'…':'');
  };
  // Segment just the seed. Scan the other notes once, without a persistent index.
  function terms(seed) {
    const words=new Set(), add=w=>{
      if(w.length>=2 && w.length<=18 && !ignored.test(w) && !/^\d+$/.test(w))words.add(w);
    };
    for(const [pattern] of topics) for(const word of pattern.source.split('|'))if(seed.includes(word))add(word);
    const sample=seed.length>3500 ? seed.slice(0,1750)+' '+seed.slice(-1750) : seed;
    if(typeof Intl.Segmenter==='function'){
      for(const t of new Intl.Segmenter('zh',{granularity:'word'}).segment(sample))
        if(t.isWordLike && /^[\p{L}\p{N}]+$/u.test(t.segment))add(t.segment);
    }else for(const word of sample.match(/[a-zA-Z]{4,}|[\u3400-\u9fff]{3,}/g)||[])add(word);
    return [...words].slice(0,180);
  }
  function rank(seed,rows) {
    if(!eligible(seed))return [];
    const plain=clean(seed);
    if(!plain)return [];
    const keys=terms(plain), labels=tags(seed), seen=new Set([plain]);
    const pattern=keys.length?new RegExp(keys.sort((a,b)=>b.length-a.length).join('|'),'gu'):null;
    const counts=new Map(), hits=[];
    for(const e of rows){
      if(!eligible(e)||e.id===seed.id)continue;
      const text=clean(e);
      if(!text||seen.has(text))continue;
      seen.add(text);
      const shared=tags(e).filter(t=>labels.includes(t));
      const words=pattern?[...new Set(text.match(pattern)||[])]:[];
      if(!shared.length && !words.length)continue;
      for(const w of words)counts.set(w,1+(counts.get(w)||0));
      hits.push({e,shared,words});
    }
    const freq=w=>counts.get(w)/Math.max(1,rows.length);
    for(const hit of hits){
      const {shared,words}=hit, score=w=>Math.min(w.length,6)/(1+10*freq(w));
      const useful=words.filter(w=>freq(w)<.09||rows.length<40||topics.some(([p])=>p.test(w)));
      useful.sort((a,b)=>score(b)-score(a));
      const domain=topics.find(([p])=>useful.some(w=>p.test(w)))||topics.find(([p])=>shared.some(w=>p.test(w)));
      if(!shared.length && !domain && useful.length<2 && !(useful[0]?.length>=3))continue;
      hit.word=useful[0]||shared[0];
      hit.label=useful.find(w=>domain?.[0].test(w))||shared[0]||hit.word;
      if(useful.includes(hit.label))hit.word=hit.label;
      hit.score=shared.length*4+useful.slice(0,4).reduce((n,w)=>n+score(w),0)+(domain?2:0);
      hit.question=domain?.[1]||'关于「'+hit.label+'」，这两次记录中哪一点变了？是什么经历让你改变看法？';
    }
    return hits.filter(h=>h.score).sort((a,b)=>b.score-a.score||String(a.e.id).localeCompare(String(b.e.id))).slice(0,6);
  }
  function launch(e){
    if(readable(e)&&refs(e).length)return '<button class="sp-go sp-write" type="button">'+leaf+'继续思考</button>';
    return eligible(e)?'<button class="sp-go" type="button" aria-expanded="false" aria-controls="sp-panel">'+leaf+'发芽</button>':'';
  }
  function insert(seed,other,title,question,topic,citation){
    const time=new Date().toISOString();
    const note={id:genId(),title,content:question,category:topic&&CATS.topic?'topic':'idea',
      sprout:citation?{v:2,sources:[seed.id],citation}:{v:1,sources:[seed.id,other.id]},tags:topic?['选题']:[],images:[],
      device:/iPhone|iPad|Mobile/i.test(navigator.userAgent)?'iphone':'mac',
      created_at:time,updated_at:time,deleted_at:null};
    return new Promise((resolve,reject)=>{
      const tx=idb.transaction('entries','readwrite'), store=tx.objectStore('entries'), read=store.getAll();
      let changed=false,existing;
      read.onsuccess=()=>{
        const rows=read.result;
        if((citation?[seed]:[seed,other]).some(before=>canonical(before)!==canonical(rows.find(e=>e.id===before.id)))){
          changed=true;tx.abort();return;
        }
        existing=rows.find(e=>readable(e)&&refs(e).includes(seed.id)&&
          (citation ? e.sprout.citation?.key===citation.key : refs(e).includes(other.id)));
        if(!existing)store.add(note);
      };
      tx.oncomplete=()=>resolve({id:existing?.id||note.id,created:!existing});
      tx.onabort=()=>reject(Error(changed?'原文已经变化，请重新发芽':'本机保存失败，请检查存储后重试'));
    });
  }
  function node(tag,cls,text) {
    const el=document.createElement(tag);
    el.className=cls;el.textContent=text;return el;
  }
  function button(cls,label,action){
    const el=node('button',cls,label);
    el.type='button';el.onclick=action;return el;
  }
  function follow(id){
    const now=allEntries.find(x=>x.id===id);
    if(!readable(now))return showToast('原文暂不可用');
    openReader(id);
  }
  function mount(){
    const root=document.getElementById('sp-root');
    if(!root||readerState.editing||!readerState.id)return;
    const rows=allEntries, seed=rows.find(e=>e.id===readerState.id);
    const go=document.querySelector('#readerScroll .sp-go:not(.sp-write)');
    const write=document.querySelector('#readerScroll .sp-write');
    if(write)write.onclick=()=>enterReaderEditMode(readerState.id);
    const expanded=go?.getAttribute('aria-expanded')==='true';
    // Keep a confirmed query and live results during a background sync.
    // A changed seed must always get a fresh panel.
    const active=root.querySelector('.rs[open]');
    const preserve=active && eligible(seed) && root.sproutVersion===seed.updated_at;
    root.sproutVersion=seed?.updated_at;
    root.replaceChildren();
    if(typeof Atlas!=='undefined')Atlas.hint(seed);
    if(go)go.hidden=!eligible(seed);
    if(!readable(seed))return;
    const panel=node('section','sp-panel','');
    panel.id='sp-panel';panel.hidden=true;panel.setAttribute('aria-live','polite');root.append(panel);
    const ids=refs(seed), links=ids.length?ids.map(id=>rows.find(e=>e.id===id && eligible(e))):
      rows.filter(e=>readable(e)&&refs(e).includes(seed.id));
    if(links.length){
      const list=node('details','sp-links','');list.open=!!ids.length;
      list.append(node('summary','',ids.length?'这次发芽来自':'已发芽 · '+links.length+' 条'));
      for(const e of links){
        if(!e){ list.append(node('p','','原文暂不可用')); continue; }
        list.append(button('sp-link',parseEntryDateStr(e.created_at)+'　'+(e.title||e.content||'记录').slice(0,50)+' ↗',()=>follow(e.id)));
      }
      root.append(list);
      if(seed.sprout?.v===2 && typeof Research!=='undefined')Research.source(root,seed.sprout.citation);
    }
    if(!go||!eligible(seed))return;
    let hits,index=0,busy=false;
    function toggle(open){
      if(busy)return;
      go.setAttribute('aria-expanded',String(open));panel.hidden=!open;
      if(!open)return;
      hits??=rank(seed,rows);
      draw();
    }
    function draw(){
      panel.replaceChildren();
      const head=node('div','sp-head','');
      const close=button('sp-close','收起',()=>toggle(false));
      head.append(node('strong','','发芽 · 本机查找'),close);panel.append(head);
      if(typeof Research!=='undefined')Research.attach(panel,seed,{node,button,clip,insert,terms});
      if(!hits.length){
        panel.append(node('p','','还没找到合适的另一篇。可以查看知识图谱或找一本相关的书。'));return;
      }
      const {e,word,label,question}=hits[index];
      head.firstChild.textContent='发芽 · '+label;
      for(const [item,current] of [[seed,true],[e,false]]){
        const quote=current?node('div','sp-quote',''):button('sp-quote','',()=>follow(item.id));
        quote.append(node('small','',parseEntryDateStr(item.created_at)+(current?' · 这篇':' · 查看原文 ↗')),node('span','',clip(item.content,word)));
        panel.append(quote);
      }
      panel.append(node('h3','',question));
      const actions=node('div','sp-actions','');
      const existing=links.find(x=>refs(x).includes(e.id));
      const save=async topic=>{
        if(busy||!panel.isConnected)return;
        busy=true;
        panel.querySelectorAll('button').forEach(b=>b.disabled=true);
        let saved;
        try{
          saved=await insert(seed,e,'发芽 · '+label,question,topic);
          await loadLocalEntries();
          renderAll();
          if(readerState.id===seed.id && !readerState.editing && !draftSession && !document.querySelector('#readerScroll .reader-title-input')){
            await openReader(saved.id);
            document.getElementById('readerScroll').scrollTop=0;
          }
          showToast(saved.created?'已存本机 · 可继续思考':'已有这组关联，已打开');
        }catch(err){
          showToast(saved?'已存本机，请重新打开目录查看':err.message);
          panel.querySelectorAll('button').forEach(b=>b.disabled=false);
        }finally{
          busy=false;
          if(saved)syncWithServer(false);
        }
      };
      if(existing)actions.append(button('sp-keep','查看已保存',()=>follow(existing.id)));
      else actions.append(button('sp-keep','保存发芽',()=>save(false)),button('sp-topic','作为选题',()=>save(true)));
      if(hits.length>1)actions.append(button('sp-next','换一篇',()=>{index=(index+1)%hits.length;draw()}));
      panel.append(actions,node('small','sp-info','本机匹配 · 只保存追问和双向链接，原文保持不变'));
    }
    go.onclick=()=>toggle(panel.hidden);
    if(expanded){
      toggle(true);
      if(preserve)panel.querySelector('.rs')?.replaceWith(active);
    }
  }
  return {launch,mount,rank,refs,eligible,readable,insert,terms,clip};
})();
