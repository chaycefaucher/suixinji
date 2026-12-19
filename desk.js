// The desktop only requests allowlisted, local summaries. Nothing here enters the note store.
const Desk=(()=>{
 const {uri,el,button,line,title}=Mind;
 let seq=0,tick,filter='',category='',selected='';
 const panel=(heading,meta='')=>{const t=el('section','ds-card');t.append(line(el('h2','',heading),el('small','mi-right',meta)));return t};
 const time=x=>x?new Date(x).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}):'未连接';
 const text=(s,f='—')=>s==null||s===''?f:String(s);
 const metric=(name,value,unit='')=>{const v=el('div','ds-num');v.append(el('small','',name),el('strong','',text(value)),document.createTextNode(value==null?'':unit));return v};
 function files(d,card){
   const body=el('div','ds-list'),q=el('input'),tabs=el('div','mi-line ds-tabs');
   const groups=[...new Set(d.files.map(x=>x.group))].sort();
   q.type='search';q.placeholder='搜文件名或目录';q.value=filter;
   function paint(){
    tabs.replaceChildren(...['',...groups].map(g=>button((g||'全部')+' '+d.files.filter(x=>!g||g===x.group).length,()=>{category=g;paint()},g===category?'mi-primary':'')));
    const hits=d.files.filter(x=>(!category||x.group===category)&&(x.name+' '+x.sub).toLowerCase().includes(filter.toLowerCase()));
    body.replaceChildren(...hits.map(x=>{
      const b=button(x.name,async()=>{if(!(await uri('reveal',{id:x.id})).ok)throw Error('没有找到原件，请刷新')},'mi-item');
      b.append(el('small','',x.group+' · '+x.modified.slice(0,10)+'　访达定位 ↗'));return b
    }));
    if(!hits.length)body.append(el('small','',d.inbox?'没有匹配的文件':'未连接个人收集箱'));
   }
   q.oninput=()=>{filter=q.value;paint()};card.append(q,tabs,body);paint()
 }
 function show(root,d){
   const today=toLocalDateStr(new Date()),active=d.active||today,when=selected||active;
   const rec=d.focus.find(x=>x.date===when),notes=allEntries.filter(x=>isOrdinary(x)&&!x.clip&&parseEntryDateStr(x.created_at)===when);
   const head=el('header','ds-head'),date=el('input');date.type='date';date.value=when;
   date.onchange=()=>{selected=date.value;show(root,d)};
   head.append(el('div','mi-kicker','我的一天　/　仅本机'),line(el('h1','','个人助理'),date,button('今天',()=>{selected=today;show(root,d)}),button('刷新',()=>render(true))),line(button('＋ 记一笔',()=>openComposer(),'mi-primary'),button('当天日记',()=>Mind.day(when)),button('私密日志',()=>requestOpenBlog()),button('AI 与设备',()=>Mind.settings())));
   const grid=el('div','ds-grid'),focus=panel('明动番茄钟',time(d.updated)+' 更新');
   focus.classList.add('ds-wide','ds-focus');
   const mets=el('div','ds-metrics');
   mets.append(metric('专注',rec?.focusMinutes,' 分钟'),metric('番茄',rec?.pomodoros,d.dailyGoal?' / '+d.dailyGoal:' 个'),metric('喝水',rec?.waterCount,' 次'),metric('起身',rec?.standCount,' 次'),metric('普通记录',notes.length,' 条'));
   const bars=el('div','ds-bars'),peak=Math.max(1,...d.focus.map(x=>Number(x.focusMinutes)||0));
   const slots=Array.from({length:7},(_,i)=>{let t=new Date(when+'T12:00:00');t.setDate(t.getDate()+i-6);return toLocalDateStr(t)});
   for(const key of slots){
    const v=d.focus.find(x=>x.date===key)?.focusMinutes;
    const b=button('',()=>{selected=key;show(root,d)},key===when?'ds-on':'');
    const fill=el('span');fill.style.height=(v?3+v/peak*42:2)+'px';
    b.append(el('small','',text(v)),fill,el('small','',key.slice(5).replace('-','/')));b.title=key+' · '+text(v)+' 分钟';bars.append(b)
   }
   focus.append(mets,bars,el('small','',(!d.active?'未连接番茄钟，请打开明动。':!rec?'当日没有快照。':'')+'近七日专注分钟 · 按番茄钟工作日统计，当前工作日 '+active));
   const work=panel('待做与进展','当前清单'),live=d.tasks.filter(x=>!x.completed&&!x.isDailyHabit);
   const pending=allEntries.filter(x=>isOrdinary(x)&&x.task_status==='pending');
   const list=el('div','ds-list');
   for(const e of pending)list.append(button('随心记　'+title(e),()=>openReader(e.id),'mi-item'));
   for(const t of live)list.append(el('p','ds-row','明动　'+t.title+' · '+t.todayMinutes+' 分'));
   if(!list.children.length)list.append(el('p','','暂无待办'));work.append(list,button('每日复盘与待办',()=>switchView('lifeos-review')));
   const review=d.reviews.find(x=>x.date.slice(0,10)===when)||d.reviews.find(x=>x.date.slice(0,10)<when);
   const health=panel('作息与健康','LifeOS');
   if(review){
    const nums=el('div','ds-metrics ds-three');nums.append(metric('入睡',review.sleep||null),metric('起床',review.wake||null),metric('精力',review.energy,' /10'));
    health.append(el('p','mi-caption',(review.date.slice(0,10)===when?'当日记录 · ':'当天缺记录，最近一次 · ')+review.date),nums,el('p','ds-row','运动　'+text(review.exercise,'未记录')))
   }else health.append(el('p','mi-caption','未找到该日或更早的作息复盘'));
   health.append(el('small','','来自手填复盘，未接入 Apple 健康。'));
   const history=el('details');history.append(el('summary','','查看作息记录'));
   for(const r of d.reviews)history.append(el('div','ds-row',r.date+'　'+text(r.sleep)+' → '+text(r.wake)+'　精力 '+text(r.energy)));
   health.append(history,line(button('健康档案',()=>{category='健康管理';filter='';show(root,d);root.querySelector('.ds-files').scrollIntoView()}),button('健康习惯',()=>{if(typeof lifeosReviewTab!=='undefined')lifeosReviewTab='habits';switchView('lifeos-review')})));
   const records=panel('日记与灵感',when);
   const recList=el('div','ds-list');
   for(const e of notes)recList.append(button(formatHHMM(e.created_at)+'　'+title(e),()=>openReader(e.id),'mi-item'));
   if(!notes.length)recList.append(el('p','mi-caption','当天没有普通记录，私密内容请进入日志。'));
   records.append(recList,line(button('发芽库',()=>{clearShelf();shelfMode='sprout';switchView('library')}),button('知识图谱',()=>Atlas.open()),button('创作台',()=>switchView('lifeos-creative'))));
   const habits=panel('当前习惯',active);
   for(const h of d.habits)habits.append(el('div','ds-row',(h.checkedToday?'✓　':'○　')+h.name+' · 连续 '+h.currentStreak+' 天'));
   if(!d.habits.length)habits.append(el('small','','暂无番茄钟习惯快照'));
   const inbox=panel('个人收集箱',d.files.length+' 份 · 只读');inbox.classList.add('ds-wide','ds-files');files(d,inbox);
   grid.append(focus,work,health,records,habits,inbox);root.replaceChildren(head,grid)
 }
 async function render(reset=false){
  if(!isMacOrigin()||currentView!=='desk')return;
  const root=sx('view-desk'),t=++seq;
  if(!root.childElementCount)root.textContent='读取本机工作台…';
  if(reset)selected='';
  try{
   const d=await uri('desk');
   if(t!==seq||currentView!=='desk')return;
   if(!reset&&root.contains(document.activeElement)&&document.activeElement.tagName==='INPUT')return;
   show(root,d)
  }catch{if(t===seq)root.replaceChildren(el('p','','本地连接未就绪，请重新启动随心记。'),button('重试',()=>render(true)))}
  finally{clearTimeout(tick);if(currentView==='desk')tick=setTimeout(()=>{if(!document.hidden&&!root.querySelector('details[open]'))render()},60000)}
 }
 document.addEventListener('visibilitychange',()=>{if(!document.hidden&&currentView==='desk')render()});
 return {render}
})();
