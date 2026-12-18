// Queries leave the device only on an explicit provider button. Never send the
// note, its ID, local highlights or the user's private sync configuration.
const Research=(()=>{
  const subjects=[
    [/执行意图|知行合一|做不到|行动计划/,'implementation intentions','把一个想法改写成“如果发生什么，我就做什么”，怎么检验它是否有用？'],
    [/定价|溢价|价格策略/,'pricing','在什么情形下，顾客不会为同样的差异多付钱？'],
    [/拖延/,'procrastination','最近一次没有拖延时，环境里有什么不同？'],
    [/习惯|自律/,'habit formation','如果去掉提醒，你的习惯还能维持吗？怎么验证？'],
    [/品牌/,'brand equity','什么证据能排除价格和渠道的影响，单独说明品牌的作用？'],
    [/元认知|自我觉察/,'metacognition','哪一次你以为自己学会了，却没能独立用出来？'],
    [/梦境|做梦|梦见/,'dreaming','这段记忆里哪些细节来自梦本身，哪些是醒来后补上的解释？'],
    [/损失厌恶/,'loss aversion','如果把损失换成同等收益，你还会做同样的决定吗？'],
    [/剧本|编剧/,'screenwriting','如果角色做出相反的选择，这个故事还成立吗？'],
    [/创作|创造力|灵感/,'creativity','在你最近一次创作中，哪条限制反而帮助你找到了灵感？'],
    [/短视频/,'short video','如果观众只看开头，能准确说出你的观点吗？']
  ];
  const scenes=[
    ['饮食',/饮食|营养|进食|减重|食物|减肥|\b(diet\w*|eating|food|nutrition\w*|weight loss)\b/i],
    ['医疗',/患者|临床|治疗|\b(patients?|clinical|therapy|treatment|diabetes|cancer|medication)\b/i],
    ['运动',/健身|运动|锻炼|\b(exercise|physical activity|sports?)\b/i],
    ['阅读',/阅读|读书|看书|\breading\b/i],
    ['教育',/学生|教学|学校|课堂|\b(students?|teaching|classroom|schools?)\b/i],
    ['消费',/消费|购物|顾客|品牌|\b(consumers?|shopping|customers?|brands?)\b/i],
    ['戒烟',/戒烟|吸烟|\b(smoking|tobacco)\b/i],
    ['环保',/环保|节能|气候|\b(recycling|climate|environmental)\b/i]
  ];
  function scene(item,context){
    const subject=item.excerpt||item.citation.title;
    const domains=scenes.filter(([,re])=>re.test(subject));
    const same=domains.find(([,re])=>re.test(context));
    return same ? {score:2,label:same[0]} : domains.length ? {score:0,label:domains[0][0]} : {score:1};
  }
  const local=['localhost','127.0.0.1'].includes(location.hostname);
  const names={book:'Open Library',paper:'旧版出处',local:'微信读书',epub:'电子书',article:'文章',blog:'作者原文'};
  const plain=x=>typeof x==='string'?x.replace(/<[^>]*>/g,'').replace(/\s+/g,' ').trim().slice(0,180):'';
  function url(c){
    if(c.kind==='local' && /^[a-zA-Z0-9]{8,100}$/.test(c.reader||''))return 'https://weread.qq.com/web/reader/'+c.reader;
    if(['blog','article'].includes(c.kind)){
      try{const u=new URL(c.link);if(u.protocol==='https:'&&!u.username&&!u.password&&!u.search&&!u.hash)return u.href}catch(_){}
    }
    if(c.kind==='book' && /^OL\d+W$/.test(c.id))return 'https://openlibrary.org/works/'+c.id;
    if(c.kind==='paper' && /^10\.\d{4,9}\/[^\s]+$/i.test(c.id))return 'https://doi.org/'+c.id.split('/').map(encodeURIComponent).join('/');
    return '';
  }
  function source(root,c){
    if(!c||!Object.hasOwn(names,c.kind)||!plain(c.title))return;
    const box=document.createElement('div');box.className='rs-source';
    const a=document.createElement(url(c)?'a':'strong');
    if(url(c)){a.href=url(c);a.target='_blank';a.rel='noopener noreferrer'}
    a.textContent=plain(c.title)+(url(c)?' ↗':'');
    const by=document.createElement('small');
    by.textContent=[names[c.kind],c.context?'跨场景 · '+plain(c.context):'',plain(c.author),plain(c.year),plain(c.chapter),plain(c.section),c.line?(c.kind==='epub'?'第 '+Number(c.line)+' 段':'第 '+Number(c.line)+' 行'):''].filter(Boolean).join(' · ');
    box.append(a,by);root.append(box);
  }
  function citationFor(item){
    const kind=['local','article','epub'].includes(item.kind)?item.kind:'local';
    const citation={kind,title:plain(item.title),author:plain(item.author),chapter:plain(item.chapter),
      line:Number(item.line),section:plain(item.section)};
    if(kind==='local'&&item.reader)citation.reader=item.reader;
    if(kind==='article'&&item.link)citation.link=item.link;
    citation.key=kind+':'+(item.uid||citation.title+'#'+citation.line);
    return citation;
  }
  async function library(query,signal){
    if(!local)throw Error();
    const r=await fetch('./api/sprout-books',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(query),
      cache:'no-store',credentials:'omit',redirect:'error',signal});
    if(!r.ok)throw Error();
    return r.json();
  }
  async function lookup(kind,q,signal){
    if(kind==='local'){
      const data=await library({term:q},signal);
      return data.hits.map(i=>({citation:citationFor(i),excerpt:plain(i.excerpt)}));
    }
    const endpoint='https://openlibrary.org/search.json?'+new URLSearchParams({q,limit:12,fields:'key,title,author_name,first_publish_year'});
    const response=await fetch(endpoint,{signal,cache:'no-store',credentials:'omit',referrerPolicy:'no-referrer',redirect:'error'});
    if(!response.ok)throw Error();
    const data=await response.json(), matches=[],seen=new Set();
    for(const item of data.docs){
      const title=plain(item.title),id=plain(item.key).split('/').pop();
      if(!title||seen.has(id)||!q.toLowerCase().split(/\s+/).every(w=>title.toLowerCase().includes(w)))continue;
      const citation={kind:'book',title,id,author:plain(item.author_name?.[0]),year:String(item.first_publish_year||''),key:'book:'+id};
      if(!url(citation))continue;
      seen.add(id);matches.push({citation});
    }
    return matches;
  }
  function attach(panel,seed,{node,button,clip,insert,terms}){
    const text=seed.content;
    if(/#(?:隐私|财务)|privacy:\s*private/i.test(text))return;
    const box=node('details','rs','');
    box.append(node('summary','',local?'找书 · 本机知识库与在线书目':'找书 · 在线书目'));
    panel.append(box);
    let request,serial=0,saving=false;
    function clear(){
      serial++;request?.abort();out.replaceChildren();
    }
    const out=node('div','rs-out','');
    out.setAttribute('aria-live','polite');
    const heading=panel.querySelector('.sp-head strong');
    let previous;
    box.ontoggle=()=>{
      if(box.open){previous=heading.textContent;heading.textContent='找一本书'}
      else if(previous)heading.textContent=previous;
      if(!box.open){clear();return}
      if(box.querySelector('input'))return;
      const topic=subjects.find(([pattern])=>pattern.test(text));
      const focus=topic?.[0].exec(text)?.[0]||terms(text).find(w=>text.includes(w))||'';
      const anchor=focus.slice(0,18);
      const quote=node('p','rs-anchor',clip(text,anchor));
      const input=node('input','rs-query','');
      input.type='search';input.maxLength=48;input.value=anchor;
      input.placeholder='输入要查的概念';input.autocomplete='off';
      input.setAttribute('aria-label','确认检索词');
      input.oninput=()=>{clear();quote.textContent=clip(text,text.includes(input.value)?input.value:anchor)};
      const choices=node('div','rs-choices','');
      if(topic)for(const word of [anchor,topic[1]])choices.append(button('',word,()=>{input.value=word;input.oninput()}));
      const actions=node('div','rs-buttons','');
      for(const [kind,label] of [['local','查本机'],['book','查书籍']]){
        if(kind==='local'&&!local)continue;
        actions.append(button('',label,()=>search(kind)));
      }
      box.append(quote,node('small','','确认检索词，可修改'),input,choices,actions,
        node('small','',(local?'书摘只在 Mac 查找。':'')+'点查书籍，仅向 Open Library 发送框里的词。'),out);
      async function search(kind){
        if(saving)return;
        clear();
        const q=input.value.normalize('NFKC').trim().replace(/\s+/g,' ');
        if(q.length<2||q.length>48||!/[\p{L}]/u.test(q)||/[<@:/]/.test(q)){
          out.textContent='请输入 2 至 48 字的主题词，请勿填入网址或个人信息。';return;
        }
        const ticket=serial, controller=request=new AbortController();
        const timer=setTimeout(()=>controller.abort(),12000);
        const current=()=>ticket===serial&&readerState.id===seed.id&&box.isConnected&&box.open;
        out.textContent='正在查找 · '+names[kind];
        try{
          const results=await lookup(kind,q,controller.signal);
          if(!current())return;
          out.replaceChildren();
          if(!results.length){
            out.textContent='没有找到直接匹配。试试更具体的主题，或换用英文关键词。';return;
          }
          const fromNote=text.includes(q),mapped=topic&&q===topic[1];
          const reason=(fromNote?'原文里的「'+q+'」':mapped?'由「'+anchor+'」延伸到「'+q+'」':'手动检索「'+q+'」')+
            (kind==='local'?'，在书摘中命中。':'，题名含检索词。请打开原文核实观点。');
          const question=topic&&(mapped||q===anchor)?topic[2]:'关于「'+q+'」，什么反例会让你修改原来的判断？';
          out.append(node('p','rs-reason',reason),node('h3','',question));
          const ranked=results.map(r=>({...r,...scene(r,quote.textContent+' '+q)})).sort((a,b)=>b.score-a.score);
          const direct=ranked.filter(r=>r.score>0).slice(0,3);
          const other=ranked.filter(r=>!r.score).slice(0,2);
          const cross=node('details','rs-cross','');
          if(!direct.length)out.append(node('p','','只找到其他场景的资料，不能直接用来支持这条笔记。'));
          if(other.length)cross.append(node('summary','','跨场景参考 · '+other.map(r=>r.label).filter((x,i,a)=>a.indexOf(x)===i).join('、')));
          for(const {citation,excerpt,score,label} of [...direct,...other]){
            const card=node('article','rs-card','');
            if(label)card.append(node('small','',score?'同一场景 · '+label:'跨场景 · '+label+'。哪些条件不同，可能让结论失效？'));
            if(!score)citation.context=label;
            source(card,citation);
            if(excerpt)card.append(node('p','',excerpt));
            const save=button('rs-save','保存出处与追问',async()=>{
              if(saving||!current())return;
              saving=true;save.disabled=true;
              let result;
              try{
                result=await insert(seed,null,'发芽 · '+q,question,false,citation);
                await loadLocalEntries();renderAll();
                if(current()&&!readerState.editing&&!draftSession)await openReader(result.id);
                showToast(result.created?'已存本机 · 出处随笔记同步':'已保存过这条出处');
              }catch(err){showToast(result?'已存本机，请从目录打开':err.message)}
              finally{saving=false;save.disabled=false;if(result)syncWithServer(false)}
            });
            card.append(save);(score?out:cross).append(card);
          }
          if(other.length)out.append(cross);
          out.append(node('small','','只保存出处和追问，摘录留在本机。'));
        }catch(_){
          if(current())out.textContent=kind==='local'?'无法读取书摘，请核对本机服务和微信读书目录。':'暂时连不上 '+names[kind]+'，请稍后重试。';
        }finally{clearTimeout(timer)}
      }
    };
  }
  return {attach,source,library,citationFor,local};
})();
