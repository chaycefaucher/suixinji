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
  // During app switching WebKit can momentarily report an empty or displaced viewport.
  const valid=vv && Number.isFinite(vv.height) && vv.height>0 &&
    Number.isFinite(vv.offsetTop) && (!phone || (vv.height>=120 &&
      (!innerHeight || vv.offsetTop<innerHeight-80)));
  const height=valid?vv.height:innerHeight;
  for (const id of ['composerBackdrop','readerOverlay']) {
    const panel=document.getElementById(id);
    if (!panel) continue;
    const compose=id==='composerBackdrop';
    const editing=panel.classList.contains('open') && (compose || (phone && panel.classList.contains('editing')));
    if (compose && editing && phone) panel.classList.add('long-mode');
    if (editing && phone && document.hidden) continue;
    panel.style.height=editing && valid ? height+'px' : '';
    panel.style.top=editing && valid ? Math.max(0,vv.offsetTop)+'px' : '';
    panel.classList.toggle('short-editor',editing && phone && height>0 && height<390);
    panel.classList.toggle('soft-keyboard',editing && phone && valid && innerHeight-height>110);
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

// Only resume an existing editor. Never reopen a closed note or copy input text.
function installEditorResume() {
  const selector='#composerInput,#composerTitleInput,#readerEditBody,#readerEditTitle';
  let recentBlur=null, pending=null, frame, settle;
  document.addEventListener('focusout',e=>{
    recentBlur=e.target.matches(selector)?{field:e.target,at:Date.now()}:null;
  });
  function pause() {
    if (!phoneEditor() || !draftSession || pending) return;
    const active=document.activeElement;
    const field=active?.matches(selector)?active:
      active===document.body && recentBlur && Date.now()-recentBlur.at<800?recentBlur.field:null;
    if (field) pending={field,session:draftSession};
  }
  function resume() {
    if (document.hidden || !phoneEditor()) return;
    syncComposerViewport();
    cancelAnimationFrame(frame);
    clearTimeout(settle);
    frame=requestAnimationFrame(()=>{
      if (document.hidden) return;
      syncComposerViewport();
      const saved=pending;
      pending=recentBlur=null;
      if (!saved || saved.session!==draftSession || saved.session.saving ||
          document.activeElement!==document.body || !saved.field.isConnected ||
          document.querySelector('dialog[open], #blogGateModal.open, .lightbox.open')) return;
      const field=saved.field;
      if (!field.closest('#composerBackdrop.open,#readerOverlay.open.editing') ||
          !field.getClientRects().length || (saved.session.blog && !blogUnlocked)) return;
      // Read the live selection, including any text already delivered by the keyboard.
      const {selectionStart,selectionEnd,scrollTop}=field;
      field.focus({preventScroll:true});
      if (document.activeElement===field) {
        field.setSelectionRange(selectionStart,selectionEnd);
        field.scrollTop=scrollTop;
      }
    });
    // iOS can finish the keyboard transition without emitting a resize.
    settle=setTimeout(()=>{if(!document.hidden)syncComposerViewport()},350);
  }
  document.addEventListener('visibilitychange',()=>document.hidden?pause():resume());
  window.addEventListener('pagehide',pause);
  window.addEventListener('pageshow',resume);
  window.addEventListener('focus',resume);
}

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
