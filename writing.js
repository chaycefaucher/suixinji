// Compact mode and full page use the same input, selection, attachments and draft.
function setLongMode(expanded,focus=true) {
  expanded=phoneEditor() || expanded;
  const input=document.getElementById('composerInput');
  const active=document.activeElement===document.getElementById('composerTitleInput')?document.activeElement:input;
  const {selectionStart:start,selectionEnd:end,scrollTop}=active;
  document.getElementById('composerBackdrop').classList.toggle('long-mode',expanded);
  const button=document.getElementById('expandComposer');
  button.textContent=expanded?'收起':'写长文';
  button.setAttribute('aria-expanded',String(expanded));
  syncComposerViewport();
  if(focus) {
    active.focus({preventScroll:true});
    active.setSelectionRange(start,end);
    active.scrollTop=scrollTop;
    scheduleDraft();
  }
}
function longMode() {return document.getElementById('composerBackdrop').classList.contains('long-mode')}
function updateLength() {
  document.getElementById('composerCount').textContent=document.getElementById('composerInput').value.trim().length+' 字';
}

// Keep the same draft, selection and keyboard when the layout changes.
const phoneLayout=window.matchMedia?.('(max-width:899px), (pointer:coarse)');
function phoneEditor() { return !!phoneLayout?.matches; }
function composerPlaceholders() {
  for (const el of document.querySelectorAll('#flomoCard [data-phone]')) {
    el.dataset.desktop??=el.placeholder;
    el.placeholder=phoneEditor()?el.dataset.phone:el.dataset.desktop;
  }
}
composerPlaceholders();
function syncComposerViewport() {
  const vv=window.visualViewport;
  const phone=phoneEditor();
  for (const id of ['composerBackdrop','readerOverlay']) {
    const panel=document.getElementById(id);
    if (!panel) continue;
    const compose=id==='composerBackdrop';
    const editing=panel.classList.contains('open') && (compose || (phone && panel.classList.contains('editing')));
    if (compose && editing && phone) panel.classList.add('long-mode');
    panel.style.height=editing && vv ? vv.height+'px' : '';
    panel.style.top=editing && vv ? vv.offsetTop+'px' : '';
    panel.classList.toggle('short-editor',editing && phone && (vv?.height??innerHeight)<390);
    panel.classList.toggle('soft-keyboard',editing && phone && !!vv && innerHeight-vv.height>110);
  }
}
window.visualViewport?.addEventListener('resize', syncComposerViewport);
window.visualViewport?.addEventListener('scroll', syncComposerViewport);
window.addEventListener('resize', syncComposerViewport);
phoneLayout?.addEventListener('change',()=>{
  composerPlaceholders();
  syncComposerViewport();
  if (!phoneEditor()) autoResizeReaderTextarea();
});

function toggleEditorDetails(reader,open) {
  const panel=document.getElementById(reader?'readerOverlay':'composerBackdrop');
  const btn=document.getElementById(reader?'readerDetailsBtn':'composeDetailsBtn');
  open=open??!panel.classList.contains('with-details');
  panel.classList.toggle('with-details',open);
  btn.setAttribute('aria-expanded',String(open));
  btn.textContent=open?'收起':reader?'标签':'整理';
}
function toggleComposerFormats(open) {
  const bar=document.getElementById('composeFormats');
  open=open??!bar.classList.contains('open');
  bar.classList.toggle('open',open);
  document.getElementById('composeFormatsBtn').setAttribute('aria-expanded',String(open));
  if (open) {
    document.getElementById('quickTagBar').classList.remove('open');
    document.getElementById('quickTagBtn').classList.remove('active');
  }
}

// Fly over the page after the composer closes. No note text or image is copied.
function launchPaperPlane() {
  if (!phoneEditor() || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  try {
    const button=document.getElementById('saveEntryBtn').getBoundingClientRect();
    const x=button.left+button.width/2, y=button.top+button.height/2;
    const path=`M${x} ${y} C${x*.87} ${y+22} ${x*.2} ${y*.6} ${x*.48} ${y*.37} S${x*.9} ${y*.29} ${innerWidth+38} -22`;
    const plane=document.createElementNS('http://www.w3.org/2000/svg','svg');
    plane.classList.add('paper-flight');
    plane.setAttribute('aria-hidden','true');
    plane.innerHTML=`
      <path d="${path}" stroke="currentColor" stroke-width="2" stroke-linecap="round" opacity=".65" fill="none" stroke-dasharray="3 8">
        <animate attributeName="stroke-dashoffset" from="0" to="-33" dur=".74s"/>
      </path>
      <g>
        <path d="M21 0 -16 -14 -10 0 -16 14Z" fill="currentColor" stroke="white" stroke-width="2.5" stroke-linejoin="round"/>
        <path d="M15 0 -10 0 -15 12Z" fill="#ac4d23"/>
        <path d="M15 0 -10 1 -11 -2Z" fill="white"/>
        <animateMotion dur=".74s" fill="freeze" rotate="auto" path="${path}"/>
      </g>`;
    document.body.appendChild(plane);
    setTimeout(()=>plane.remove(),850);
  } catch (_) { /* A cosmetic effect must never affect a committed save. */ }
}

// Only explicit, local voices. Do not let the browser select an online fallback.
let reading=null;
function stopReading() {
  if (!reading) return;
  reading=null;
  window.speechSynthesis.cancel();
  document.getElementById('listenBtn').textContent='朗读';
  document.getElementById('stopListen').hidden=true;
}
function speechParts(text) {
  const parts=[];
  for(const line of text.split(/\n+/)){
    const clean=stripMarkdownMarkers(line).replace(/^\s*(?:>+|[-*•])\s*/,'').trim();
    for(const phrase of clean.match(/[^。！？!?；]+[。！？!?；]*/gu)||[]){
      const chars=Array.from(phrase);
      for(let i=0;i<chars.length;i+=100) parts.push(chars.slice(i,i+100).join(''));
    }
  }
  return parts;
}
function listenNote(){
  const synth=window.speechSynthesis;
  if(!synth || !window.SpeechSynthesisUtterance) return showToast('当前设备不支持系统朗读');
  const btn=document.getElementById('listenBtn');
  if(reading) {
    if(reading.paused) {synth.resume();btn.textContent='暂停'}
    else {synth.pause();btn.textContent='继续'}
    reading.paused=!reading.paused;
    return;
  }
  const row=allEntries.find(e=>e.id===readerState.id);
  if(!row || !canReadNote(row) || readerState.editing) return;
  const e=row.encrypted?getBlogDecryptedEntry(row):row;
  const text=(e.title||'')+'\n'+(e.content||'');
  const parts=speechParts(text);
  if(!parts.length) return showToast('没有可朗读的文字');
  const local=synth.getVoices().filter(v=>v.localService===true);
  const voice=/[\u3400-\u9fff]/.test(text)?
    local.find(v=>/^zh[-_](CN|Hans)/i.test(v.lang))||local.find(v=>/^zh/i.test(v.lang)):
    local.find(v=>/^en/i.test(v.lang))||local.find(v=>v.default);
  if(!voice) return showToast('没有可用的本机语音，暂不朗读');
  const session=reading={paused:false,idx:0};
  btn.textContent='暂停';
  document.getElementById('stopListen').hidden=false;
  const fail=()=>{if(reading===session){stopReading();showToast('系统朗读暂不可用')}};
  function next(){
    if(reading!==session) return;
    if(session.idx===parts.length || !canReadNote(row) || readerState.id!==row.id) return stopReading();
    const part=session.current=new SpeechSynthesisUtterance(parts[session.idx++]);
    part.voice=voice;part.lang=voice.lang;part.onend=next;part.onerror=fail;
    try {synth.speak(part)} catch(_){fail()}
  }
  next();
}
document.addEventListener('visibilitychange',()=>{if(document.hidden) stopReading()});
window.addEventListener('pagehide',stopReading);
