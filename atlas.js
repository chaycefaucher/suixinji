// A view over the existing note store. Suggestions never enter the store until
// confirmed. No external page, preview or thumbnail is fetched on a suggestion.
const Atlas=(()=>{
  const essays=[
    [/执行意图|行动计划|知行合一|习惯养成|养成.{0,4}习惯/,'James Clear','Implementation Intentions','https://jamesclear.com/implementation-intentions','把行动安排到一个具体的时刻。你会选哪个日常动作作为起点？'],
    [/定价|品牌溢价|价格策略/,'Seth Godin','The pricing formula (S&S)','https://seths.blog/2012/01/the-pricing-formula-ss/','换成文章里的软件定价场景，你会先向顾客验证哪项假设？'],
    [/技术写作|文章结构|写作结构|写教程|说明文/,'阮一峰','技术写作的首要诀窍','https://www.ruanyifeng.com/blog/2024/01/weekly-issue-288.html','如果只保留一条叙述线，哪段应该单独写成另一篇？'],
    [/知识广度|知识深度|知识体系|通才|专才/,'阮一峰','知识广度 vs 知识深度','https://www.ruanyifeng.com/blog/2021/09/weekly-issue-175.html','你眼下更需要探索新方向，还是把已有方向做深？'],
    [/写作|改稿|初稿|写文章/,'Paul Graham','Writing, Briefly','https://www.paulgraham.com/writing44.html','挑一条写作建议试在初稿上，改掉哪一句后更清楚了？'],
    [/阅读习惯|读书方法|阅读能力|读书笔记/,'Paul Graham','The Need to Read','https://www.paulgraham.com/read.html','在什么情况下，你需要读原文才能形成自己的判断？'],
    [/创业|产品创意|商业创意|创业点子/,'Paul Graham','Ideas for Startups','https://www.paulgraham.com/ideas.html','把这个想法还原成一个人正在经历的麻烦，谁愿意先用它？'],
    [/逆向思维|反向思考|反过来想|反面思考/,'Farnam Street','Inversion','https://fs.blog/inversion/','假如一定要把这件事做砸，你会怎么做？现在可以避免哪一步？']
  ];
  const topics=/执行意图|行动计划|损失厌恶|心理账户|刻意练习|认知偏差|元认知|自我觉察|商业模式|价格策略|定价|溢价|品牌|消费者|用户需求|创业|梦境|心理学|创造力|编剧|剧本|拍摄|剪辑|镜头|短视频|写作|拖延|自律|阅读|习惯|反思|复盘|记忆力|决策|注意力|思维模型|亲子关系|情绪管理|认知失调|复利|长期主义/g;
  const el=(tag,cls,t='')=>{const n=document.createElement(tag);n.className=cls;n.textContent=t;return n};
  const btn=(cls,t,fn)=>{const b=el('button',cls,t);b.type='button';b.onclick=fn;return b};
  const note=id=>allEntries.find(e=>e.id===id&&Sprout.eligible(e));
  const short=(s,n=18)=>{const v=String(s||'').replace(/\s+/g,' ').trim();return v.length>n?v.slice(0,n)+'…':v};
  const title=e=>short(e.title||e.content,35);
  // Keep dismissals on the current device. No original text enters preferences.
  const dismissedKey='sxj-atlas-skip-v1';
  function dismissals(){
    try{return new Set(JSON.parse(localStorage.getItem(dismissedKey)||'[]'))}catch(_){return new Set()}
  }
  function pair(seed,r){
    return JSON.stringify([seed.id,r.other?.id||r.citation?.key]);
  }
  function visible(seed,list){
    const excluded=dismissals();
    return list.filter(r=>r.saved||!excluded.has(pair(seed,r)));
  }
  const key='sxj-atlas-muted';
  const hintsOn=()=>localStorage.getItem(key)!=='1';
  const icon='<svg viewBox="0 0 26 26" width="23" height="23" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="m5 7 8 6 8-8m-8 8 6 7M5 7l1 13 7-7"/><g fill="#f7f7ed"><circle cx="5" cy="7" r="3"/><circle cx="21" cy="5" r="3"/><circle cx="19" cy="20" r="3"/><circle cx="6" cy="20" r="2"/></g><circle cx="13" cy="13" r="3" fill="currentColor"/></svg>';
  function concepts(seed){
    const raw=[seed.title||'',seed.content,...(seed.tags||[])].join(' ');
    const main=[...new Set(raw.match(topics)||[])];
    const words=Sprout.terms(raw).filter(w=>w.length>=3&&!/^(为什么|怎么样|是不是|怎么做|第.{1,4}章)$/.test(w));
    return [...new Set([...main,...words])].slice(0,9);
  }
  function edges(seed){
    const list=[];
    for(const e of allEntries){
      if(!Sprout.readable(e)||e.conflict_of)continue;
      const ids=Sprout.refs(e);
      if(!ids.includes(seed.id))continue;
      const other=note(ids.find(id=>id!==seed.id)),citation=e.sprout.citation;
      if(!other&&(!citation?.key||!citation.title))continue;
      list.push({other,citation,saved:e,reason:'已建立双向链接',question:e.content});
    }
    return list;
  }
  function candidates(seed){
    const list=edges(seed);if(typeof Mind!=='undefined')list.push(...Mind.atlas(seed));
    const raw=(seed.title||'')+' '+seed.content;
    const keywords=concepts(seed);
    const hits=Sprout.rank(seed,allEntries).filter(h=>!list.some(i=>i.other?.id===h.e.id));
    for(const hit of hits.slice(0,3)){
      const matched=hit.words.filter(w=>w.length>=3||keywords.includes(w));
      if(!matched.length&&!hit.shared.some(w=>w.length>=3))continue;
      const why=matched.length?'两篇都写到「'+matched.slice(0,2).join('」「')+'」':'共同标签「'+hit.shared[0]+'」';
      list.push({other:hit.e,reason:why,word:hit.word,question:hit.question});
    }
    for(const [pattern,author,title,link,question] of essays){
      const word=raw.match(pattern)?.[0];
      if(!word||list.some(i=>i.citation?.link===link))continue;
      list.push({citation:{kind:'blog',title,author,link,key:'blog:'+link},reason:'从「'+word+'」延伸阅读 · 编辑选文',question,word});
      break;
    }
    return list;
  }
  async function discover(seed){
    const list=candidates(seed);
    if(!Research.local)return {list:visible(seed,list)};
    const words=concepts(seed);
    try{
      const result=await Research.library(words.length?{terms:words}:{stats:true},AbortSignal.timeout(7000));
      let added=0;
      for(const item of result.hits||[]){
        const matched=item.matched;
        const word=matched[0];
        const context=item.chapter+' '+item.title+' '+item.excerpt;
        if(!matched.length||word==='剧本'&&/父母|人生剧本|心理剧本/.test(context)&&!/父母|人生剧本|心理剧本/.test(seed.content))continue;
        if(matched.length<2&&word.length<3&&!item.chapter.includes(word)&&!item.title.includes(word))continue;
        const citation=Research.citationFor(item);
        if(list.some(i=>i.citation?.key===citation.key))continue;
        list.push({citation,word,excerpt:item.excerpt,reason:'笔记和原文都有「'+matched.slice(0,2).join('」「')+'」',
          question:'对照这段原文，你关于「'+word+'」的哪一点看法值得重新检验？'});
        if(++added===2)break;
      }
      return {list:visible(seed,list),stats:result.stats};
    }catch(_){return {list:visible(seed,list),unavailable:true}}
  }
  let dialog,sequence=0;
  function remind(seed){
    return hintsOn()&&Sprout.eligible(seed)&&visible(seed,candidates(seed)).some(r=>!r.saved);
  }
  function hint(seed){
    const host=document.getElementById('atlasHint');
    if(!host)return;
    if(!Sprout.eligible(seed)){host.replaceChildren();return}
    const sig=seed.id+' '+seed.updated_at+' '+allEntries.length+' '+hintsOn();
    if(host.dataset.sig===sig)return;
    host.dataset.sig=sig;
    const b=btn('atlas-hint','',()=>open(seed.id));
    b.innerHTML=icon;
    const text=el('span','','查看知识图谱');
    b.append(text,el('small','','↗'));host.replaceChildren(b);
    if(!hintsOn())return;
    setTimeout(async()=>{
      if(!b.isConnected||readerState.id!==seed.id)return;
      const {list}=await discover(seed);
      if(!b.isConnected||readerState.id!==seed.id)return;
      const choice=list.find(x=>!x.saved&&x.citation?.chapter)||list.find(x=>!x.saved)||list[0];
      if(choice){
        text.textContent=(choice.saved?'已关联':'发现关联')+' · '+short(choice.citation?.chapter||choice.citation?.author||title(choice.other),19);

      }
    },100);
  }
  function current(){
    if(!dialog){
      dialog=el('dialog','atlas');dialog.setAttribute('aria-label','知识图谱');document.body.append(dialog);
      dialog.addEventListener('close',()=>{sequence++;dialog.replaceChildren()});
      dialog.addEventListener('click',e=>{if(e.target===dialog)dialog.close()});
    }
    return dialog;
  }
  function add(box,child){box.append(child);return child}
  function open(id,trail=[]){
    const d=current();
    const ticket=++sequence;
    d.scrollTop=0;
    if(!d.open)d.showModal();
    const box=el('div','at-sheet');
    d.replaceChildren(box);
    const head=add(box,el('header','at-bar'));
    const back=()=>trail.length?open(trail[trail.length-1],trail.slice(0,-1)):d.close();
    head.append(btn('at-back',trail.length?'‹ 上一篇':'关闭',back),el('strong','','知识图谱'));
    head.append(btn('at-switch',hintsOn()?'提醒已开':'提醒已关',()=>{
      localStorage.setItem(key,hintsOn()?'1':'0');
      if(readerState.id)hint(note(readerState.id));
      open(id,trail);
    }));
    const pool=allEntries.filter(Sprout.eligible);
    const seed=id?note(id):pool.slice(0,15).find(e=>edges(e).length||remind(e))||pool[0];
    if(!seed){box.append(el('p','','打开一篇普通文字笔记，就能从它出发找关联。'));return}
    const pick=add(box,el('div','at-pick'));
    const filter=add(pick,el('input','at-search'));
    filter.type='search';filter.placeholder='换一篇笔记，搜标题或正文';filter.setAttribute('aria-label',filter.placeholder);
    const results=add(pick,el('div','at-results'));
    filter.oninput=()=>{
      const q=filter.value.trim().toLowerCase();results.replaceChildren();if(!q)return;
      for(const e of pool.filter(e=>(e.title+' '+e.content).toLowerCase().includes(q)).slice(0,7)){
        results.append(btn('',title(e),()=>open(e.id)));
      }
      if(!results.childElementCount)results.textContent='没有找到相关记录';
    };
    const origin=add(box,btn('at-origin','',()=>{d.close();if(note(seed.id))openReader(seed.id)}));
    origin.append(el('small','',parseEntryDateStr(seed.created_at)+' · 当前笔记 ↗'),el('strong','',title(seed)));
    const chart=add(box,el('div','at-chart','正在连接本机资料…'));
    const info=add(box,el('section','at-info'));
    const footer=add(box,el('div','at-foot'));
    discover(seed).then(({list,stats,unavailable})=>{
      if(ticket!==sequence||!d.open||!note(seed.id))return;
      const counts=stats?'本机 · '+(stats.files.local||0)+' 份微信读书笔记 · '+(stats.files.epub||0)+' 本电子书 · '+stats.located+' 段有章节':unavailable?'本机书摘暂不可用，仍可查看笔记与作者。':'手机 · 保存的章节随笔记同步';
      footer.append(el('span','',counts));
      const suggestions=list.filter(x=>!x.saved),saved=list.filter(x=>x.saved);
      const chapters=suggestions.filter(x=>x.citation && x.citation.kind!=='blog');
      const others=suggestions.filter(x=>x.other);
      const blogs=suggestions.filter(x=>x.citation?.kind==='blog');
      const ranked=[chapters[0],others[0],blogs[0],...saved, ...chapters.slice(1),...others.slice(1)].filter(Boolean);
      if(!ranked.length){
        chart.replaceChildren(el('strong','','暂时没有足够相关的内容'),el('p','','换一篇试试，或用相同的具体标签连接两段思考。'));
        chart.classList.add('at-empty');
        const next=pool[(pool.indexOf(seed)+1)%pool.length];
        if(next!==seed)info.append(btn('at-primary','换一篇',()=>open(next.id)));
        return;
      }
      let page=0;
      const label=r=>r.other?'笔记':r.citation.kind==='blog'||r.citation.kind==='article'?'作者':'书目';
      const name=r=>r.other?title(r.other):label(r)==='作者'?r.citation.author:r.citation.title;
      function paint(){
        chart.replaceChildren();
        const entries=ranked.slice(page*4,page*4+4);
        const slots=[[],[[50,15]],[[22,21],[78,79]],[[50,17],[21,79],[79,79]],[[21,18],[79,18],[21,82],[79,82]]][entries.length];
        const lines=document.createElementNS('http://www.w3.org/2000/svg','svg');
        lines.setAttribute('viewBox','0 0 100 100');lines.setAttribute('preserveAspectRatio','none');lines.setAttribute('aria-hidden','true');
        chart.append(lines);
        const root=add(chart,btn('at-root','',()=>origin.click()));root.append(el('small','','原文'),el('strong','',short(title(seed),9)));
        const flags=entries.map((r,i)=>{
          const [x,y]=slots[i];
          const line=document.createElementNS(lines.namespaceURI,'line');
          for(const [key,value] of Object.entries({x1:50,y1:50,x2:x,y2:y}))line.setAttribute(key,value);
          if(!r.saved)line.setAttribute('stroke-dasharray','4 4');lines.append(line);
          const b=add(chart,btn('at-node','',()=>select(i)));
          b.style.left=x+'%';b.style.top=y+'%';
          b.append(el('small','',(r.saved?'已连':'建议')+' · '+label(r)),el('strong','',short(name(r),10)));
          return b;
        });
        if(ranked.length>4)chart.append(btn('at-more',String(page+1)+' / '+Math.ceil(ranked.length/4)+'　换一组',()=>{page=(page+1)%Math.ceil(ranked.length/4);paint()}));
        function select(i){
          const r=entries[i];
          flags.forEach((b,j)=>b.setAttribute('aria-pressed',String(i===j)));
          info.replaceChildren(el('small','at-why',r.reason));
          if(r.other){
            info.append(el('h3','',title(r.other)));
            const passage=Sprout.clip(r.other.content,r.word||'');
            if(passage!==title(r.other))info.append(el('p','',passage));
          }else{
            Research.source(info,r.citation);
            if(r.excerpt)info.append(el('p','',r.excerpt));
            const peers=allEntries.filter(e=>Sprout.readable(e)&&e.sprout?.citation?.key===r.citation.key)
              .map(e=>note(Sprout.refs(e)[0])).filter(e=>e&&e.id!==seed.id);
            for(const peer of peers.slice(0,3))info.append(btn('at-peer','同一出处 · '+title(peer)+' ↗',()=>open(peer.id,[...trail,seed.id])));
          }
          info.append(el('p','at-question',short(r.question,140)));
          const actions=add(info,el('div','at-actions'));
          const status=add(info,el('small','at-status'));
          if(r.direct)actions.append(btn('at-primary','打开关联笔记',()=>{d.close();openReader(r.other.id)}));
          else if(r.saved)actions.append(btn('at-primary','打开已存关联',()=>{d.close();openReader(r.saved.id)}));
          else{
            const save=add(actions,btn('at-primary','建立双向链接',async()=>{
              if(save.disabled)return;
              save.disabled=true;
              let result;
              try{
                if(r.other&&typeof Mind!=='undefined'){await Mind.connect(seed.id,r.other.id);open(seed.id,trail);return}
                result=await Sprout.insert(seed,r.other,'发芽 · '+short(name(r),24),r.question,false,r.citation);
                await loadLocalEntries();renderAll();
                if(readerState.id&&!readerState.editing)Sprout.mount();
                if(ticket===sequence&&d.open){
                  r.saved=allEntries.find(e=>e.id===result.id);
                  flags[i].querySelector('small').textContent='已连 · '+label(r);
                  lines.children[i].removeAttribute('stroke-dasharray');
                  if(flags[i].getAttribute('aria-pressed')==='true')select(i);
                  info.querySelector('.at-status').textContent=result.created?'已存本机，可在「目录 → 发芽」找回。':'已找到原有链接。';
                }
              }catch(err){status.textContent=result?'已保存，请重新打开。':err.message;save.disabled=false}
              finally{if(result)syncWithServer(false)}
            }));
          }
          if(r.other)actions.append(btn('at-turn','沿这篇继续 →',()=>open(r.other.id,[...trail,seed.id])));
          if(!r.saved){
            status.textContent='确认后新增一条发芽记录，原文保持不变。';if(r.other)status.textContent='只建立关联，不增加笔记。';
            actions.append(btn('at-skip','不相关',()=>{
              const items=dismissals();items.add(pair(seed,r));
              localStorage.setItem(dismissedKey,JSON.stringify([...items].slice(-400)));
              const host=document.getElementById('atlasHint');
              if(host){host.dataset.sig='';hint(note(readerState.id))}
              open(seed.id,trail);
              const line=box=>box?.querySelector('.at-foot');
              const foot=line(d);if(foot)foot.prepend(btn('at-undo','已在本机隐藏本条建议 · 撤销',()=>{
                const now=dismissals();now.delete(pair(seed,r));localStorage.setItem(dismissedKey,JSON.stringify([...now]));
                if(host){host.dataset.sig='';hint(note(readerState.id))}
                open(seed.id,trail);
              }));
            }));
          }
        }
        select(0);
      }
      paint();
    });
  }
  return {open,hint,remind,discover,concepts};
})();
