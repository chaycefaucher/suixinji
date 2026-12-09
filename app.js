const DB_NAME = 'suixinji_local_db';
const DB_VERSION = 1;
const CATS = {
  idea:    { label: '想法', color: 'var(--dot-idea)' },
  journal: { label: '日志', color: 'var(--dot-journal)' },
  secret:  { label: '密钥', color: 'var(--dot-secret)' },
  note:    { label: '笔记', color: 'var(--dot-note)' },
  life:    { label: '生活', color: 'var(--dot-life)' },
  topic:   { label: '选题', color: 'var(--dot-topic)' }
};
function normalizeCat(cat) {
  if (CATS[cat]) return cat;
  if (cat === 'inspiration') return 'topic';
  if (cat === 'daily' || cat === 'food') return 'life';
  return 'idea';
}
const WEEKDAYS = ['星期日','星期一','星期二','星期三','星期四','星期五','星期六'];

let idb = null;
let allEntries = [];
const mediaUrlCache = new Map();

let currentView = 'magazine';
let magDateStr = toLocalDateStr(new Date());
let calYear = new Date().getFullYear();
let calMonth = new Date().getMonth();
let streamCat = 'all';
let activeTag = null;
let streamLimit = 60;

let editingEntryId = null;
let draftImages = [];
let composerCat = 'idea';
let composerCatLocked = false;
let speechRec = null;
let isRecording = false;
let lanUrl = window.location.origin;

function openIDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains('entries')) db.createObjectStore('entries', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('media')) db.createObjectStore('media', { keyPath: 'hash' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function idbGetAll(store) {
  return new Promise((resolve, reject) => {
    const tx = idb.transaction(store, 'readonly');
    const req = tx.objectStore(store).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

function idbGet(store, key) {
  return new Promise((resolve, reject) => {
    const tx = idb.transaction(store, 'readonly');
    const req = tx.objectStore(store).get(key);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

function idbPut(store, value) {
  return new Promise((resolve, reject) => {
    const tx = idb.transaction(store, 'readwrite');
    tx.objectStore(store).put(value);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function loadLocalEntries() {
  const rows = await idbGetAll('entries');
  allEntries = rows.sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''));
}

async function getMediaObjectURL(hash) {
  if (mediaUrlCache.has(hash)) return mediaUrlCache.get(hash);
  const rec = await idbGet('media', hash);
  if (rec && rec.blob) {
    const url = URL.createObjectURL(rec.blob);
    mediaUrlCache.set(hash, url);
    return url;
  }
  try {
    const res = await fetch(`/api/media/${hash}`);
    if (res.ok) {
      const blob = await res.blob();
      await idbPut('media', { hash, blob, mime: blob.type, size: blob.size });
      const url = URL.createObjectURL(blob);
      mediaUrlCache.set(hash, url);
      return url;
    }
  } catch (_) {}
  return null;
}

function toLocalDateStr(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function parseEntryDateStr(iso) {
  if (!iso) return toLocalDateStr(new Date());
  const d = new Date(iso);
  return isNaN(d.getTime()) ? iso.slice(0, 10) : toLocalDateStr(d);
}

function formatHHMM(iso) {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '00:00';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function genId() {
  if (crypto && crypto.randomUUID) return crypto.randomUUID();
  return 'sxj-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

function escapeHTML(str) {
  return (str || '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
}

function renderRichText(text) {
  return escapeHTML(text).replace(/#([\u4e00-\u9fa5\w\-/]+)/g, '<span class="tag-link" onclick="filterByTag(\'$1\')">#$1</span>');
}

function extractTags(text) {
  const set = new Set();
  const re = /#([\u4e00-\u9fa5\w\-/]+)/g;
  let m;
  while ((m = re.exec(text || '')) !== null) set.add(m[1]);
  return Array.from(set);
}

function autoClassify(text) {
  const t = (text || '').toLowerCase();
  if (/(#密钥|密钥|密码|token|api[_\s-]?key|secret|验证码|账号密码)/.test(t)) return 'secret';
  if (/(#选题|选题|脚本|爆款|视频|口播|标题|开头|涨粉)/.test(t)) return 'topic';
  if (/(#日志|日志|复盘|今日总结|周报|月报|打卡)/.test(t)) return 'journal';
  if (/(#笔记|书摘|摘录|架构|方案|流程|方法论|知识点|备忘)/.test(t)) return 'note';
  if (/(#生活|#饮食|早饭|早餐|午饭|午餐|晚饭|晚餐|吃了|火锅|咖啡|奶茶|外卖|散步|运动|旅行)/.test(t)) return 'life';
  return 'idea';
}

function formatBytes(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
}

function showToast(msg, undoFn) {
  const el = document.getElementById('toast');
  el.innerHTML = '';
  const span = document.createElement('span');
  span.textContent = msg;
  el.appendChild(span);
  if (undoFn) {
    const btn = document.createElement('button');
    btn.textContent = '撤销';
    btn.onclick = () => { el.classList.remove('show'); undoFn(); };
    el.appendChild(btn);
  }
  el.classList.add('show');
  clearTimeout(el._timer);
  el._timer = setTimeout(() => el.classList.remove('show'), undoFn ? 4200 : 2200);
}

function activeEntries() { return allEntries.filter((e) => !e.deleted_at); }

async function sha256Hex(buffer) {
  if (crypto && crypto.subtle) {
    const hashBuf = await crypto.subtle.digest('SHA-256', buffer);
    return Array.from(new Uint8Array(hashBuf)).map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  const bytes = new Uint8Array(buffer);
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < bytes.length; i++) {
    h1 = Math.imul(h1 ^ bytes[i], 2654435761);
    h2 = Math.imul(h2 ^ bytes[i], 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const hex = (n) => (n >>> 0).toString(16).padStart(8, '0');
  return hex(h1) + hex(h2) + hex(bytes.length) + hex(h1 ^ h2);
}

async function compressImageFile(file) {
  if (file.type && file.type.startsWith('video/')) {
    showToast('为节省长期空间，随心记不支持存入视频');
    return null;
  }
  if (!file.type || !file.type.startsWith('image/')) return null;
  const bitmapUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => {
      const i = new Image();
      i.onload = () => res(i);
      i.onerror = rej;
      i.src = bitmapUrl;
    });
    const maxSide = 1440;
    let { width, height } = img;
    if (width > maxSide || height > maxSide) {
      if (width >= height) { height = Math.round((height * maxSide) / width); width = maxSide; }
      else { width = Math.round((width * maxSide) / height); height = maxSide; }
    }
    const canvas = document.createElement('canvas');
    canvas.width = width; canvas.height = height;
    canvas.getContext('2d').drawImage(img, 0, 0, width, height);

    let blob = await new Promise((r) => canvas.toBlob(r, 'image/webp', 0.75));
    if (!blob || blob.type !== 'image/webp') blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.78));
    const hash = await sha256Hex(await blob.arrayBuffer());
    return {
      hash, mime: blob.type || 'image/jpeg', width, height,
      size_kb: Math.max(1, Math.round(blob.size / 1024)), blob, url: URL.createObjectURL(blob)
    };
  } finally {
    URL.revokeObjectURL(bitmapUrl);
  }
}

async function handleImageFiles(fileList) {
  if (!fileList || !fileList.length) return;
  for (const file of Array.from(fileList)) {
    const compressed = await compressImageFile(file);
    if (compressed && !draftImages.some((x) => x.hash === compressed.hash)) draftImages.push(compressed);
  }
  renderComposerMedia();
}

function switchView(view) {
  currentView = view;
  document.querySelectorAll('.view-section').forEach((s) => s.classList.remove('active'));
  const sec = document.getElementById('view-' + view);
  if (sec) sec.classList.add('active');
  const vc = document.querySelector('.view-container');
  if (vc) vc.classList.toggle('wide-workbench', view.startsWith('lifeos-'));
  document.getElementById('segMagazine').classList.toggle('active', view === 'magazine');
  document.getElementById('segStream').classList.toggle('active', view === 'stream');
  document.querySelectorAll('.side-nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
  document.getElementById('floatingDock').style.display = (view === 'magazine' || view === 'stream') ? 'flex' : 'none';
  renderAll();
  window.scrollTo({ top: 0, behavior: 'instant' });
}

async function renderMagazine() {
  const d = new Date(magDateStr + 'T12:00:00');
  const todayStr = toLocalDateStr(new Date());
  document.getElementById('magDateTitle').textContent = `${d.getMonth() + 1}月${d.getDate()}日`;
  document.getElementById('magDateSub').textContent = `${WEEKDAYS[d.getDay()]}${magDateStr === todayStr ? ' · 今天' : ''}`;
  document.getElementById('magNextBtn').disabled = (magDateStr >= todayStr);
  document.getElementById('magTodayBtn').style.display = (magDateStr === todayStr) ? 'none' : 'inline-flex';

  const dayEntries = activeEntries()
    .filter((e) => parseEntryDateStr(e.created_at) === magDateStr)
    .sort((a, b) => (a.created_at || '').localeCompare(b.created_at || ''));

  const collageEl = document.getElementById('magCollage');
  const dayImages = [];
  for (const e of dayEntries) for (const img of (e.images || [])) dayImages.push(img);
  collageEl.innerHTML = '';
  collageEl.className = 'mag-collage';
  if (dayImages.length > 0) {
    collageEl.classList.add(dayImages.length === 1 ? 'count-1' : dayImages.length === 2 ? 'count-2' : 'count-many');
    for (const imgMeta of dayImages.slice(0, 6)) {
      const url = await getMediaObjectURL(imgMeta.hash);
      if (url) {
        const imgEl = document.createElement('img');
        imgEl.src = url;
        imgEl.onclick = () => openLightbox(url);
        collageEl.appendChild(imgEl);
      }
    }
  }

  const tlEl = document.getElementById('magTimeline');
  if (dayEntries.length === 0) {
    tlEl.innerHTML = `<div class="empty-state">这一天还没有留下记录，点下方输入框随时记一条。</div>`;
    document.getElementById('magFooter').innerHTML = '';
    return;
  }

  tlEl.innerHTML = dayEntries.map((e) => {
    const c = CATS[normalizeCat(e.category)];
    const long = isLongText(e.content);
    return `
      <article class="mag-entry" ${long ? `style="cursor:pointer" onclick="openReader('${e.id}')"` : ''}>
        <span class="mag-entry-dot" style="background:${c.color}"></span>
        <div class="mag-entry-meta">
          <div class="mag-entry-left">
            <span class="entry-time">${formatHHMM(e.created_at)}</span>
            <span class="cat-micro"><span class="cat-dot" style="background:${c.color}"></span>${c.label}</span>
          </div>
          <div class="card-actions" onclick="event.stopPropagation()">
            <button onclick="openComposer({ editId: '${e.id}' })">编辑</button>
            <button onclick="deleteEntry('${e.id}')">删除</button>
          </div>
        </div>
        <div class="mag-entry-text ${long ? 'clamped' : ''}">${renderRichText(e.content)}</div>
        ${long ? `<div class="card-expand-row"><button class="expand-btn" onclick="event.stopPropagation(); openReader('${e.id}')">展开</button><span class="char-hint">${(e.content || '').length} 字</span></div>` : ''}
      </article>
    `;
  }).join('');

  const wordCount = dayEntries.reduce((acc, e) => acc + (e.content || '').length, 0);
  document.getElementById('magFooter').innerHTML = `
    <span>当日 ${dayEntries.length} 条记录 · ${wordCount} 字</span>
    <span>${dayImages.length > 0 ? dayImages.length + ' 张压缩配图' : '纯文本手账'}</span>
  `;
}

function shiftMagDay(delta) {
  const d = new Date(magDateStr + 'T12:00:00');
  d.setDate(d.getDate() + delta);
  const nextStr = toLocalDateStr(d);
  if (nextStr > toLocalDateStr(new Date())) return;
  magDateStr = nextStr;
  renderMagazine();
}
function jumpMagToday() { magDateStr = toLocalDateStr(new Date()); renderMagazine(); }

function setStreamCat(cat) {
  streamCat = cat;
  streamLimit = 60;
  document.querySelectorAll('.filter-tab').forEach((b) => b.classList.toggle('active', b.dataset.cat === cat));
  renderStream();
}
function filterByTag(tag) { activeTag = tag; streamLimit = 60; if (currentView !== 'stream') switchView('stream'); else renderStream(); }
function clearTagFilter() { activeTag = null; streamLimit = 60; renderStream(); }
function loadMoreStream() { streamLimit += 80; renderStream(); }

async function renderStream() {
  const tagBar = document.getElementById('activeTagBar');
  if (activeTag) { tagBar.classList.add('show'); document.getElementById('activeTagLabel').textContent = `当前筛选：#${activeTag}`; }
  else tagBar.classList.remove('show');

  let list = activeEntries();
  if (streamCat !== 'all') list = list.filter((e) => normalizeCat(e.category) === streamCat);
  if (activeTag) list = list.filter((e) => (e.tags || []).includes(activeTag) || (e.content || '').includes('#' + activeTag));

  const container = document.getElementById('streamContainer');
  if (!list.length) { container.innerHTML = `<div class="empty-state">暂无匹配的记录。</div>`; return; }

  const totalCount = list.length;
  const sliced = list.slice(0, streamLimit);
  const todayStr = toLocalDateStr(new Date());
  const groups = new Map();
  for (const e of sliced) {
    const day = parseEntryDateStr(e.created_at);
    if (!groups.has(day)) groups.set(day, []);
    groups.get(day).push(e);
  }

  container.innerHTML = '';
  for (const [day, items] of groups.entries()) {
    const d = new Date(day + 'T12:00:00');
    const label = `${d.getMonth() + 1}月${d.getDate()}日${day === todayStr ? ' · 今天' : ' · ' + WEEKDAYS[d.getDay()]}`;
    const groupEl = document.createElement('div');
    groupEl.className = 'stream-day-group';
    groupEl.innerHTML = `<div class="stream-day-label">${label}</div><div class="stream-list"></div>`;
    const listEl = groupEl.querySelector('.stream-list');

    for (const e of items) {
      const c = CATS[normalizeCat(e.category)];
      const imgs = e.images || [];
      const long = isLongText(e.content);
      const card = document.createElement('article');
      card.className = 'stream-card' + (long ? ' is-long' : '');
      if (long) card.onclick = () => openReader(e.id);
      const singleThumbHtml = imgs.length === 1 ? `<img class="card-thumb" data-hash="${imgs[0].hash}" alt="" onclick="event.stopPropagation()" />` : '';
      const multiImgsHtml = imgs.length > 1 ? `<div class="card-multi-imgs" onclick="event.stopPropagation()">${imgs.map((im) => `<img data-hash="${im.hash}" alt="" />`).join('')}</div>` : '';
      card.innerHTML = `
        <div class="card-top">
          <div class="card-meta-left">
            <span>${formatHHMM(e.created_at)}</span>
            <span class="cat-micro"><span class="cat-dot" style="background:${c.color}"></span>${c.label}</span>
          </div>
          <div class="card-actions" onclick="event.stopPropagation()">
            <button onclick="openComposer({ editId: '${e.id}' })">编辑</button>
            <button onclick="deleteEntry('${e.id}')">删除</button>
          </div>
        </div>
        <div class="card-body">
          <div class="card-text ${long ? 'clamped' : ''}">${renderRichText(e.content)}</div>
          ${singleThumbHtml}
        </div>
        ${multiImgsHtml}
        ${long ? `<div class="card-expand-row"><button class="expand-btn" onclick="event.stopPropagation(); openReader('${e.id}')">展开</button><span class="char-hint">${(e.content || '').length} 字</span></div>` : ''}
      `;
      listEl.appendChild(card);
    }
    container.appendChild(groupEl);
  }

  if (totalCount > streamLimit) {
    const moreWrap = document.createElement('div');
    moreWrap.style.cssText = 'text-align:center;margin:18px 0 8px;';
    moreWrap.innerHTML = `<button class="pill-btn" onclick="loadMoreStream()">加载更多（已显示 ${streamLimit} / ${totalCount} 条）</button>`;
    container.appendChild(moreWrap);
  }

  container.querySelectorAll('img[data-hash]').forEach(async (imgEl) => {
    const url = await getMediaObjectURL(imgEl.dataset.hash);
    if (url) { imgEl.src = url; imgEl.onclick = () => openLightbox(url); }
  });
}

function shiftCalMonth(delta) {
  calMonth += delta;
  if (calMonth < 0) { calMonth = 11; calYear--; }
  if (calMonth > 11) { calMonth = 0; calYear++; }
  renderCalendar();
}

async function renderCalendar() {
  document.getElementById('calMonthTitle').textContent = `${calYear}年 ${calMonth + 1}月`;
  const entries = activeEntries();
  const byDay = new Map();
  for (const e of entries) {
    const day = parseEntryDateStr(e.created_at);
    if (!byDay.has(day)) byDay.set(day, { count: 0, photoHash: null });
    const slot = byDay.get(day);
    slot.count++;
    if (!slot.photoHash && e.images && e.images.length) slot.photoHash = e.images[0].hash;
  }

  const startDow = new Date(calYear, calMonth, 1).getDay();
  const daysInMonth = new Date(calYear, calMonth + 1, 0).getDate();
  const prevMonthDays = new Date(calYear, calMonth, 0).getDate();
  const todayStr = toLocalDateStr(new Date());

  const grid = document.getElementById('calGrid');
  grid.innerHTML = '';

  for (let i = startDow - 1; i >= 0; i--) {
    const cell = document.createElement('div');
    cell.className = 'cal-cell other-month';
    cell.textContent = prevMonthDays - i;
    grid.appendChild(cell);
  }

  for (let day = 1; day <= daysInMonth; day++) {
    const dayStr = `${calYear}-${String(calMonth + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    const info = byDay.get(dayStr);
    const cell = document.createElement('div');
    cell.className = 'cal-cell' + (dayStr === todayStr ? ' today' : '');
    cell.onclick = () => { magDateStr = dayStr; switchView('magazine'); };
    if (info && info.photoHash) {
      cell.classList.add('has-photo');
      const img = document.createElement('img');
      img.dataset.hash = info.photoHash;
      cell.appendChild(img);
    }
    const num = document.createElement('span');
    num.className = 'cal-num';
    num.textContent = day;
    cell.appendChild(num);
    if (info && !info.photoHash) {
      const dot = document.createElement('span');
      dot.className = 'cal-dot';
      cell.appendChild(dot);
    }
    grid.appendChild(cell);
  }

  grid.querySelectorAll('img[data-hash]').forEach(async (imgEl) => {
    const url = await getMediaObjectURL(imgEl.dataset.hash);
    if (url) imgEl.src = url;
  });

  const monthPrefix = `${calYear}-${String(calMonth + 1).padStart(2, '0')}`;
  document.getElementById('statMonth').textContent = entries.filter((e) => parseEntryDateStr(e.created_at).startsWith(monthPrefix)).length;
  document.getElementById('statInsp').textContent = entries.filter((e) => normalizeCat(e.category) === 'topic').length;

  let streak = 0;
  const cur = new Date();
  while (byDay.has(toLocalDateStr(cur))) { streak++; cur.setDate(cur.getDate() - 1); }
  document.getElementById('statStreak').textContent = streak;

  const memEl = document.getElementById('memoryCard');
  const past = entries.filter((e) => parseEntryDateStr(e.created_at) !== todayStr);
  if (past.length > 0) {
    const mmdd = todayStr.slice(5);
    const sameDayPast = past.filter((e) => parseEntryDateStr(e.created_at).slice(5) === mmdd);
    const olderPast = past.filter((e) => {
      const d = new Date(parseEntryDateStr(e.created_at) + 'T12:00:00');
      return (Date.now() - d.getTime()) > 7 * 86400 * 1000;
    });
    const pool = sameDayPast.length ? sameDayPast : (olderPast.length ? olderPast : past);
    window._memoryPool = pool;
    if (typeof window._memoryIdx !== 'number' || window._memoryIdx >= pool.length) {
      window._memoryIdx = Math.floor(Math.random() * pool.length);
    }
    const sample = pool[window._memoryIdx];
    const titleLabel = sameDayPast.length ? '往年今日' : '记忆漫游';
    memEl.innerHTML = `<div class="memory-head"><span>${titleLabel} · ${parseEntryDateStr(sample.created_at)}</span><button onclick="shuffleMemoryCard()" style="border:none;background:transparent;color:var(--ink-3);font-size:12px;cursor:pointer;padding:2px 6px;">换一条 ↻</button></div><div onclick="openReader('${sample.id}')" style="font-size:14.5px;line-height:1.68;color:var(--ink);cursor:pointer;">${renderRichText((sample.content || '').slice(0, 140))}${(sample.content || '').length > 140 ? '…' : ''}</div>`;
  } else {
    memEl.innerHTML = `<div class="memory-head"><span>往年今日</span><span>等待时光沉淀</span></div><div style="font-size:13.5px;color:var(--ink-3);">随着你每天随手记录，这里会自动为你浮现往年今日与精选灵感。</div>`;
  }
}

function shuffleMemoryCard() {
  const pool = window._memoryPool || [];
  if (pool.length <= 1) return;
  let next = Math.floor(Math.random() * pool.length);
  if (next === window._memoryIdx) next = (next + 1) % pool.length;
  window._memoryIdx = next;
  renderCalendar();
}

function renderSearchResults() {
  const q = (document.getElementById('searchInput').value || '').trim().toLowerCase();
  const box = document.getElementById('searchResultsBox');
  const def = document.getElementById('calendarDefaultBox');
  if (!q) { box.innerHTML = ''; def.style.display = 'block'; return; }
  def.style.display = 'none';
  const matches = activeEntries().filter((e) => (e.content || '').toLowerCase().includes(q) || (CATS[normalizeCat(e.category)]?.label || '').includes(q));
  if (!matches.length) { box.innerHTML = `<div class="empty-state">没有找到包含 “${escapeHTML(q)}” 的记录</div>`; return; }
  box.innerHTML = matches.map((e) => {
    const c = CATS[normalizeCat(e.category)];
    return `<article class="stream-card" style="margin-bottom:10px;cursor:pointer;" onclick="magDateStr='${parseEntryDateStr(e.created_at)}';switchView('magazine');"><div class="card-top"><div class="card-meta-left"><span>${parseEntryDateStr(e.created_at)} ${formatHHMM(e.created_at)}</span><span class="cat-micro"><span class="cat-dot" style="background:${c.color}"></span>${c.label}</span></div></div><div class="card-text">${renderRichText(e.content)}</div></article>`;
  }).join('');
}

function renderSidebarTags() {
  const counts = new Map();
  for (const e of activeEntries()) for (const t of (e.tags || [])) counts.set(t, (counts.get(t) || 0) + 1);
  const top = Array.from(counts.entries()).sort((a, b) => b[1] - a[1]).slice(0, 12);
  document.getElementById('sideTags').innerHTML = top.length
    ? top.map(([t, n]) => `<button class="side-tag" onclick="filterByTag('${escapeHTML(t)}')">#${escapeHTML(t)} ${n}</button>`).join('')
    : '<span style="font-size:12px;color:var(--ink-3);">输入 #标签 自动归档</span>';
}

async function renderSettingsStats() {
  const textBytes = new Blob([JSON.stringify(allEntries)]).size;
  const allMedia = await idbGetAll('media');
  const mediaBytes = allMedia.reduce((acc, m) => acc + (m.blob ? m.blob.size : 0), 0);
  const total = textBytes + mediaBytes;
  document.getElementById('storageTotal').textContent = formatBytes(total);
  document.getElementById('storageTextSize').textContent = formatBytes(textBytes);
  document.getElementById('storageMediaSize').textContent = formatBytes(mediaBytes);
  document.getElementById('storageMediaCount').textContent = allMedia.length;
  const textPct = total > 0 ? Math.max(4, Math.round((textBytes / total) * 100)) : 50;
  document.getElementById('barText').style.width = textPct + '%';
  document.getElementById('barMedia').style.width = (100 - textPct) + '%';
  document.getElementById('weeklyReminderToggle').checked = localStorage.getItem('suixinji_weekly_reminder') !== '0';
}

function renderAll() {
  renderSidebarTags();
  if (currentView === 'magazine') renderMagazine();
  else if (currentView === 'stream') renderStream();
  else if (currentView === 'calendar') renderCalendar();
  else if (currentView === 'settings') renderSettingsStats();
  else if (currentView.startsWith('lifeos-') && typeof renderLifeOSView === 'function') renderLifeOSView(currentView);
}

const CAT_KEYS = ['idea', 'journal', 'secret', 'note', 'life', 'topic'];
const SUCCESS_QUOTES = ['记录改变世界', '日积月累，终成大事'];
let _audioCtx = null;

function playSuccessChime() {
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    if (!_audioCtx) _audioCtx = new AC();
    if (_audioCtx.state === 'suspended') _audioCtx.resume();
    const now = _audioCtx.currentTime;
    const notes = [523.25, 783.99]; // C5 -> G5 crisp warm chime
    notes.forEach((freq, i) => {
      const osc = _audioCtx.createOscillator();
      const gain = _audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + i * 0.085);
      gain.gain.setValueAtTime(0.0001, now + i * 0.085);
      gain.gain.exponentialRampToValueAtTime(0.14, now + i * 0.085 + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.085 + 0.26);
      osc.connect(gain);
      gain.connect(_audioCtx.destination);
      osc.start(now + i * 0.085);
      osc.stop(now + i * 0.085 + 0.28);
    });
  } catch (_) {}
}

function isLongText(text) {
  const t = (text || '').trim();
  return t.length > 130 || t.split('\n').length > 5;
}

function smartExtractTitle(text) {
  const clean = (text || '').replace(/#([\u4e00-\u9fa5\w\-/]+)/g, '').trim();
  const lines = clean.split(/\n+/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return '随心记录';
  const first = lines[0];
  if (first.length <= 36 && lines.length > 1 && !/[├└|]/.test(first)) {
    return { title: first, usedFirstLine: true };
  }
  // Try extracting concise topic from structured or long prose
  let candidate = first.split(/[。！？；|├]/)[0].trim();
  candidate = candidate.replace(/^(你现在是|请你|请|关于|今天|刚才|突然觉得|其实)/, '').trim();
  if (candidate.length > 26) {
    const commaSplit = candidate.split(/[，,：:]/).filter((s) => s.trim().length >= 6);
    if (commaSplit.length) candidate = commaSplit[0].trim();
  }
  if (candidate.length > 28) candidate = candidate.slice(0, 26) + '…';
  return { title: candidate || first.slice(0, 24), usedFirstLine: false };
}

function autoFormatReaderBody(text, skipFirstLine) {
  let raw = (text || '').trim();
  let rawLines = raw.split(/\n+/).map((l) => l.trim()).filter(Boolean);
  if (skipFirstLine && rawLines.length > 1) rawLines = rawLines.slice(1);
  const blocks = [];
  for (const line of rawLines) {
    // Handle structured delimiter lines like ├ or |
    if ((line.match(/[├└|]/g) || []).length >= 3) {
      const parts = line.split(/[|｜]+/).map((s) => s.replace(/^[├└\s]+/, '').trim()).filter(Boolean);
      blocks.push(`<div class="reader-struct-block">${parts.map((p) => `<div class="reader-struct-line">${renderRichText(p)}</div>`).join('')}</div>`);
      continue;
    }
    // Auto-break dense long paragraphs (>110 chars) into breathable 2-sentence paragraphs
    if (line.length > 110) {
      const sentences = line.match(/[^。！？；]+[。！？；]?/g) || [line];
      let buf = '';
      let count = 0;
      for (const s of sentences) {
        buf += s;
        count++;
        if (count >= 2 || buf.length >= 95) {
          blocks.push(`<p>${renderRichText(buf.trim())}</p>`);
          buf = '';
          count = 0;
        }
      }
      if (buf.trim()) blocks.push(`<p>${renderRichText(buf.trim())}</p>`);
    } else {
      blocks.push(`<p>${renderRichText(line)}</p>`);
    }
  }
  return blocks.join('');
}

async function openReader(id) {
  const e = allEntries.find((x) => x.id === id);
  if (!e) return;
  const c = CATS[normalizeCat(e.category)];
  const { title, usedFirstLine } = smartExtractTitle(e.content || '');
  document.getElementById('readerTopMeta').textContent = `${c.label} · ${(e.content || '').length} 字`;
  document.getElementById('readerEditBtn').onclick = () => { closeReader(); openComposer({ editId: e.id }); };

  let imgHtml = '';
  if ((e.images || []).length) {
    const urls = [];
    for (const im of e.images) {
      const u = await getMediaObjectURL(im.hash);
      if (u) urls.push(u);
    }
    if (urls.length) {
      imgHtml = `<div class="reader-images">${urls.map((u) => `<img src="${u}" onclick="openLightbox('${u}')" alt="" />`).join('')}</div>`;
    }
  }

  const tagsHtml = (e.tags || []).length
    ? (e.tags || []).map((t) => `<span class="tag-link" onclick="closeReader(); filterByTag('${escapeHTML(t)}')">#${escapeHTML(t)}</span>`).join('  ')
    : '随心记长文阅读';

  document.getElementById('readerScroll').innerHTML = `
    <div class="reader-meta-line">
      <span>${parseEntryDateStr(e.created_at)} ${formatHHMM(e.created_at)}</span>
      <span>·</span>
      <span class="cat-micro"><span class="cat-dot" style="background:${c.color}"></span>${c.label}</span>
    </div>
    <h1 class="reader-lead-title">${escapeHTML(title)}</h1>
    ${imgHtml}
    <div class="reader-body">${autoFormatReaderBody(e.content || '', usedFirstLine)}</div>
    <div class="reader-footer-tags">
      <span>${tagsHtml}</span>
      <span>共 ${(e.content || '').length} 字</span>
    </div>
  `;
  document.getElementById('readerOverlay').classList.add('open');
}

function closeReader() {
  document.getElementById('readerOverlay').classList.remove('open');
}

function syncComposerViewport() {
  const bd = document.getElementById('composerBackdrop');
  if (!bd) return;
  if (window.visualViewport && bd.classList.contains('open')) {
    bd.style.height = window.visualViewport.height + 'px';
    bd.style.top = window.visualViewport.offsetTop + 'px';
  } else {
    bd.style.height = '';
    bd.style.top = '';
  }
}
if (window.visualViewport) {
  window.visualViewport.addEventListener('resize', syncComposerViewport);
  window.visualViewport.addEventListener('scroll', syncComposerViewport);
}

function updateSendReadyUI() {
  const btn = document.getElementById('saveEntryBtn');
  const inp = document.getElementById('composerInput');
  if (!btn || !inp) return;
  const ready = inp.value.trim().length > 0 || draftImages.length > 0;
  btn.classList.toggle('ready', ready);
}

async function openComposer(opts = {}) {
  editingEntryId = opts.editId || null;
  draftImages = [];
  composerCatLocked = false;
  const input = document.getElementById('composerInput');
  const hint = document.getElementById('composerEditHint');
  const card = document.getElementById('flomoCard');
  const sendBtn = document.getElementById('saveEntryBtn');
  if (card) card.classList.remove('sending');
  if (sendBtn) sendBtn.classList.remove('launching');

  if (editingEntryId) {
    const entry = allEntries.find((e) => e.id === editingEntryId);
    if (entry) {
      if (hint) hint.style.display = 'block';
      input.value = entry.content || '';
      selectComposerCat(normalizeCat(entry.category), true);
      for (const im of (entry.images || [])) {
        const url = await getMediaObjectURL(im.hash);
        if (url) draftImages.push({ ...im, url, existing: true });
      }
    }
  } else {
    if (hint) hint.style.display = 'none';
    input.value = '';
    selectComposerCat('idea', false);
  }
  renderComposerMedia();
  updateSendReadyUI();
  document.getElementById('composerBackdrop').classList.add('open');
  syncComposerViewport();
  setTimeout(() => {
    input.focus();
    if (opts.pickImage) document.getElementById('imageFileInput').click();
    if (opts.startVoice) toggleVoiceInput();
  }, 70);
}

function closeComposer() {
  stopVoiceInput();
  const bd = document.getElementById('composerBackdrop');
  bd.classList.remove('open');
  bd.style.height = '';
  bd.style.top = '';
  document.getElementById('quickTagBar')?.classList.remove('open');
  document.getElementById('quickTagBtn')?.classList.remove('active');
}

function onComposerInput() {
  if (!composerCatLocked) selectComposerCat(autoClassify(document.getElementById('composerInput').value), false);
  updateSendReadyUI();
}

function selectComposerCat(cat, lock) {
  const norm = normalizeCat(cat);
  composerCat = norm;
  if (lock) composerCatLocked = true;
  const c = CATS[norm];
  const dot = document.getElementById('catCycleDot');
  const lbl = document.getElementById('catCycleLabel');
  if (dot) dot.style.background = c.color;
  if (lbl) lbl.textContent = c.label;
}

function cycleComposerCat() {
  const next = CAT_KEYS[(CAT_KEYS.indexOf(composerCat) + 1) % CAT_KEYS.length];
  selectComposerCat(next, true);
}

function toggleQuickTagBar() {
  const bar = document.getElementById('quickTagBar');
  const btn = document.getElementById('quickTagBtn');
  if (!bar) return;
  const isOpen = bar.classList.toggle('open');
  if (btn) btn.classList.toggle('active', isOpen);
}

function insertQuickTag(tag) {
  const inp = document.getElementById('composerInput');
  if (!inp) return;
  const sep = inp.value && !/[\s\n]$/.test(inp.value) ? ' ' : '';
  inp.value += `${sep}#${tag} `;
  inp.focus();
  onComposerInput();
}

function renderComposerMedia() {
  const row = document.getElementById('composerMediaRow');
  if (!row) return;
  row.classList.toggle('has-items', draftImages.length > 0);
  row.innerHTML = draftImages.map((img, idx) => `
    <div class="draft-img-item">
      <img src="${img.url}" alt="" />
      <button class="draft-img-remove" onclick="removeDraftImg(${idx})">×</button>
    </div>
  `).join('');
  updateSendReadyUI();
}
function removeDraftImg(idx) { draftImages.splice(idx, 1); renderComposerMedia(); }

async function saveComposerEntry() {
  const text = (document.getElementById('composerInput').value || '').trim();
  if (!text && !draftImages.length) { showToast('先写点什么或添加一张照片吧'); return; }

  // Trigger chime & launch animation immediately inside user gesture
  playSuccessChime();
  const card = document.getElementById('flomoCard');
  const sendBtn = document.getElementById('saveEntryBtn');
  if (sendBtn) sendBtn.classList.add('launching');
  if (card) card.classList.add('sending');

  const imageMetas = [];
  for (const img of draftImages) {
    if (img.blob) {
      await idbPut('media', { hash: img.hash, blob: img.blob, mime: img.mime, size: img.blob.size });
      mediaUrlCache.set(img.hash, img.url);
    }
    imageMetas.push({ hash: img.hash, mime: img.mime, width: img.width || 0, height: img.height || 0, size_kb: img.size_kb || 0 });
  }
  const nowIso = new Date().toISOString();
  const device = /iPhone|iPad|Mobile/i.test(navigator.userAgent) ? 'iphone' : 'mac';
  const wasEdit = Boolean(editingEntryId);
  const entry = editingEntryId
    ? { ...allEntries.find((e) => e.id === editingEntryId), content: text, category: composerCat, tags: extractTags(text), images: imageMetas, updated_at: nowIso }
    : { id: genId(), content: text, category: composerCat, tags: extractTags(text), images: imageMetas, device, created_at: nowIso, updated_at: nowIso, deleted_at: null };

  await idbPut('entries', entry);
  await loadLocalEntries();
  if (!wasEdit) magDateStr = toLocalDateStr(new Date());

  const quote = wasEdit ? '已更新记录' : SUCCESS_QUOTES[Math.floor(Math.random() * SUCCESS_QUOTES.length)];
  setTimeout(() => {
    closeComposer();
    renderAll();
    showToast(quote);
    syncWithServer(false);
  }, 420);
}

async function deleteEntry(id) {
  const entry = allEntries.find((e) => e.id === id);
  if (!entry) return;
  const nowIso = new Date().toISOString();
  const deleted = { ...entry, deleted_at: nowIso, updated_at: nowIso };
  await idbPut('entries', deleted);
  await loadLocalEntries();
  renderAll();
  syncWithServer(false);
  showToast('已移入回收站', async () => {
    await idbPut('entries', { ...deleted, deleted_at: null, updated_at: new Date().toISOString() });
    await loadLocalEntries();
    renderAll();
    syncWithServer(false);
  });
}

function toggleVoiceInput() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) { document.getElementById('composerInput').focus(); showToast('请直接使用系统键盘的语音听写键'); return; }
  if (isRecording) { stopVoiceInput(); return; }
  speechRec = new SR();
  speechRec.lang = 'zh-CN';
  speechRec.continuous = true;
  speechRec.interimResults = false;
  speechRec.onresult = (e) => {
    const input = document.getElementById('composerInput');
    for (let i = e.resultIndex; i < e.results.length; i++) {
      if (e.results[i].isFinal) { input.value += e.results[i][0].transcript; onComposerInput(); }
    }
  };
  speechRec.onerror = () => stopVoiceInput();
  speechRec.onend = () => stopVoiceInput();
  try { speechRec.start(); isRecording = true; document.getElementById('voiceToggleBtn').classList.add('recording'); }
  catch (_) { stopVoiceInput(); }
}

function stopVoiceInput() {
  if (speechRec) { try { speechRec.stop(); } catch (_) {} speechRec = null; }
  isRecording = false;
  const btn = document.getElementById('voiceToggleBtn');
  if (btn) btn.classList.remove('recording');
}

function setSyncUI(state, label) {
  ['magSyncDot', 'sideSyncDot', 'setSyncDot'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.className = 'sync-dot' + (state === 'offline' ? ' offline' : state === 'syncing' ? ' syncing' : '');
  });
  if (document.getElementById('magSyncLabel')) document.getElementById('magSyncLabel').textContent = label;
  if (document.getElementById('sideSyncText')) document.getElementById('sideSyncText').textContent = label;
  if (document.getElementById('setSyncTitle')) document.getElementById('setSyncTitle').textContent = state === 'offline' ? '离线模式（本地已安全保存）' : '已与电脑端实时同步';
  if (document.getElementById('setSyncSub')) document.getElementById('setSyncSub').textContent = state === 'offline' ? '回到同一 Wi-Fi 后将自动增量合并' : `刚刚同步 (${new Date().toTimeString().slice(0, 5)}) · 增量合并防覆盖`;
}

async function fetchServerInfo() {
  try {
    const res = await fetch('/api/info');
    if (res.ok) {
      const info = await res.json();
      if (info.lan_url) { lanUrl = info.lan_url; document.getElementById('lanUrlText').textContent = info.lan_url; }
    }
  } catch (_) { document.getElementById('lanUrlText').textContent = window.location.origin; }
}

async function syncWithServer(manual = false) {
  const isLocal = (location.hostname === '127.0.0.1' || location.hostname === 'localhost');
  const gh = (typeof getGitHubConfig === 'function') ? getGitHubConfig() : null;
  const hasGH = Boolean(gh && gh.repo && gh.key);

  if (isLocal) {
    try {
      setSyncUI('syncing', '本地磁盘同步中…');
      const allMedia = await idbGetAll('media');
      const res = await fetch('./api/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ entries: allEntries, media_hashes: allMedia.map((m) => m.hash) })
      });
      if (res.ok) {
        const data = await res.json();
        for (const e of (data.entries || [])) await idbPut('entries', e);
        for (const hash of (data.need_upload || [])) {
          const rec = await idbGet('media', hash);
          if (rec && rec.blob) await fetch(`./api/media/${hash}`, { method: 'POST', headers: { 'Content-Type': rec.mime || 'image/webp' }, body: rec.blob });
        }
        for (const hash of (data.need_download || [])) await getMediaObjectURL(hash);
        await loadLocalEntries();
        renderAll();
        setSyncUI('synced', '本机磁盘已同步');
        if (!hasGH && manual) showToast('本机磁盘双向同步完成');
      }
    } catch (_) {}
  }

  if (hasGH) {
    return runGitHubBidirectionalSync(gh, manual);
  }
  if (!isLocal) {
    setSyncUI('offline', '离线本地');
    if (manual) showToast('请在同步页填入 GitHub 私有仓库与 Token 开启双端同步');
  }
}

function copyLanUrl() { navigator.clipboard?.writeText(lanUrl).then(() => showToast('已复制局域网地址')); }

function checkWeeklyReminder() {
  if (localStorage.getItem('suixinji_weekly_reminder') === '0') return;
  const last = Number(localStorage.getItem('suixinji_last_backup_ts') || '0');
  if (last > 0 && Date.now() - last > 7 * 86400 * 1000) document.getElementById('backupBanner').classList.add('show');
}
function toggleWeeklyReminder(val) {
  localStorage.setItem('suixinji_weekly_reminder', val ? '1' : '0');
  if (!val) document.getElementById('backupBanner').classList.remove('show');
  showToast(val ? '已开启每周日备份提醒' : '已关闭每周备份提醒');
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function blobToDataURL(blob) { return new Promise((res) => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(blob); }); }

async function exportJSON() {
  const mediaPayload = {};
  for (const m of await idbGetAll('media')) if (m.blob) mediaPayload[m.hash] = await blobToDataURL(m.blob);
  const payload = { app: '随心记', version: 1, exported_at: new Date().toISOString(), entries: allEntries, media: mediaPayload };
  downloadBlob(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }), `随心记-完整备份-${toLocalDateStr(new Date())}.json`);
  localStorage.setItem('suixinji_last_backup_ts', String(Date.now()));
  document.getElementById('backupBanner').classList.remove('show');
  showToast('已导出完整 JSON 备份包');
}

function exportCSV() {
  const header = ['日期', '时间', '分类', '标签', '内容', '图片数', '设备'];
  const rows = activeEntries().map((e) => [
    parseEntryDateStr(e.created_at), formatHHMM(e.created_at), CATS[normalizeCat(e.category)]?.label || '想法',
    (e.tags || []).map((t) => '#' + t).join(' '), (e.content || '').replace(/\r?\n/g, ' '), (e.images || []).length, e.device || ''
  ]);
  const csv = '\uFEFF' + [header, ...rows].map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
  downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `随心记-${toLocalDateStr(new Date())}.csv`);
  showToast('已导出 CSV 表格');
}

async function exportMarkdown() {
  try {
    const res = await fetch('/api/export/markdown.zip');
    if (res.ok) { downloadBlob(await res.blob(), `随心记-Markdown-${toLocalDateStr(new Date())}.zip`); showToast('已导出 Markdown 压缩包'); return; }
  } catch (_) {}
  const md = activeEntries().map((e) => `## ${parseEntryDateStr(e.created_at)} ${formatHHMM(e.created_at)} · ${CATS[normalizeCat(e.category)]?.label || '想法'}\n\n${e.content}\n`).join('\n---\n\n');
  downloadBlob(new Blob([md], { type: 'text/markdown;charset=utf-8' }), `随心记-${toLocalDateStr(new Date())}.md`);
  showToast('已离线导出 Markdown 文件');
}

async function importFlomoHTML(file) {
  if (!file) return;
  const doc = new DOMParser().parseFromString(await file.text(), 'text/html');
  let count = 0;
  for (const memo of doc.querySelectorAll('.memo')) {
    const timeStr = memo.querySelector('.time')?.textContent?.trim();
    const text = memo.querySelector('.content')?.innerText?.trim() || memo.querySelector('.content')?.textContent?.trim();
    if (!text) continue;
    const dt = timeStr ? new Date(timeStr.replace(/-/g, '/')) : new Date();
    const iso = isNaN(dt.getTime()) ? new Date().toISOString() : dt.toISOString();
    await idbPut('entries', { id: genId(), content: text, category: autoClassify(text), tags: extractTags(text), images: [], device: 'flomo-import', created_at: iso, updated_at: new Date().toISOString(), deleted_at: null });
    count++;
  }
  await loadLocalEntries(); renderAll(); syncWithServer(false);
  showToast(count > 0 ? `成功导入 ${count} 条 Flomo 记录` : '未识别到 Flomo .memo 记录');
}

async function importOneNoteFiles(files) {
  if (!files || !files.length) return;
  let count = 0;
  for (const file of Array.from(files)) {
    const raw = await file.text();
    let text = /\.html?$/i.test(file.name) ? (new DOMParser().parseFromString(raw, 'text/html').body?.innerText || '').trim() : raw.trim();
    if (!text) continue;
    const iso = file.lastModified ? new Date(file.lastModified).toISOString() : new Date().toISOString();
    await idbPut('entries', { id: genId(), content: text, category: autoClassify(text), tags: extractTags(text), images: [], device: 'onenote-import', created_at: iso, updated_at: new Date().toISOString(), deleted_at: null });
    count++;
  }
  await loadLocalEntries(); renderAll(); syncWithServer(false);
  showToast(`已导入 ${count} 篇笔记`);
}

async function importJSONBackup(file) {
  if (!file) return;
  try {
    showToast('正在导入与整理媒体，请稍候…');
    const data = JSON.parse(await file.text());
    let added = 0;
    if (data.replace_flomo_imports) {
      const newIds = new Set((data.entries || []).map((x) => x.id));
      const nowIso = new Date().toISOString();
      for (const old of allEntries) {
        if (old.device === 'flomo-import' && !old.deleted_at && !newIds.has(old.id)) {
          await idbPut('entries', { ...old, deleted_at: nowIso, updated_at: nowIso });
        }
      }
    }
    if (data.media) {
      for (const [hash, dataUrl] of Object.entries(data.media)) {
        const blob = await (await fetch(dataUrl)).blob();
        await idbPut('media', { hash, blob, mime: blob.type, size: blob.size });
      }
    }
    for (const e of (data.entries || [])) {
      if (!e.id) continue;
      const existing = await idbGet('entries', e.id);
      if (!existing || (e.updated_at || '') > (existing.updated_at || '')) { await idbPut('entries', e); added++; }
    }
    await loadLocalEntries(); renderAll(); syncWithServer(false);
    showToast(`已导入 ${added} 条记录（含图片与规范标签），正在自动同步…`);
  } catch (_) { showToast('备份文件格式无效'); }
}

function openLightbox(url) { document.getElementById('lightboxImg').src = url; document.getElementById('lightbox').classList.add('open'); }

document.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'n') { e.preventDefault(); openComposer(); }
  else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); switchView('calendar'); setTimeout(() => document.getElementById('searchInput').focus(), 60); }
  else if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && document.getElementById('composerBackdrop').classList.contains('open')) { e.preventDefault(); saveComposerEntry(); }
  else if (e.key === 'Escape') { closeComposer(); document.getElementById('lightbox').classList.remove('open'); }
});

document.addEventListener('paste', (e) => {
  if (!document.getElementById('composerBackdrop').classList.contains('open')) return;
  const files = Array.from(e.clipboardData?.items || []).filter((i) => i.kind === 'file').map((i) => i.getAsFile()).filter(Boolean);
  if (files.length) handleImageFiles(files);
});

(async function init() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
  idb = await openIDB();
  await loadLocalEntries();
  if (typeof hydrateGitHubConfigUI === 'function') hydrateGitHubConfigUI();
  renderAll();
  checkWeeklyReminder();
  syncWithServer(false);
  window.addEventListener('online', () => syncWithServer(false));
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') syncWithServer(false); });
})();
