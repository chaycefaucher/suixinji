const DB_NAME = 'suixinji_local_db';
const DB_VERSION = 1;
const CAT_META_ID = '__cat_config_meta__';
const CAT_STORAGE_KEY = 'suixinji_custom_cats_v1';
const CAT_PALETTE = ['#C68B59', '#6E8B74', '#8A6A8C', '#5B7083', '#C87D55', '#B8734B', '#5C85A6', '#A86464', '#7C8C58', '#8B7B6B'];
const DEFAULT_CAT_LIST = [
  { key: 'idea',    label: '想法', color: '#C68B59', locked: true },
  { key: 'journal', label: '日志', color: '#6E8B74', locked: true },
  { key: 'secret',  label: '密钥', color: '#8A6A8C' },
  { key: 'note',    label: '笔记', color: '#5B7083' },
  { key: 'life',    label: '生活', color: '#C87D55' },
  { key: 'topic',   label: '选题', color: '#B8734B' }
];
let CATS = {};
let CAT_KEYS = [];
let newCatColorIdx = 6;

function applyCategoryList(list) {
  const nextCats = {};
  const nextKeys = [];
  const safeList = Array.isArray(list) && list.length ? list : DEFAULT_CAT_LIST;
  for (const item of safeList) {
    if (!item || !item.key || !item.label) continue;
    if (nextCats[item.key]) continue;
    nextCats[item.key] = { label: String(item.label).trim(), color: item.color || '#C68B59', locked: Boolean(item.locked) };
    nextKeys.push(item.key);
  }
  for (const def of DEFAULT_CAT_LIST) {
    if (def.locked && !nextCats[def.key]) {
      nextCats[def.key] = { label: def.label, color: def.color, locked: true };
      nextKeys.unshift(def.key);
    }
  }
  CATS = nextCats;
  CAT_KEYS = nextKeys;
}

function loadCategoryConfigFromLocal() {
  try {
    const raw = localStorage.getItem(CAT_STORAGE_KEY);
    if (raw) { applyCategoryList(JSON.parse(raw)); return; }
  } catch (_) {}
  applyCategoryList(DEFAULT_CAT_LIST);
}
loadCategoryConfigFromLocal();

function syncCategoryConfigFromEntries() {
  const meta = allEntries.find((e) => e && e.id === CAT_META_ID && !e.deleted_at);
  if (meta && Array.isArray(meta.categories) && meta.categories.length) {
    applyCategoryList(meta.categories);
    try { localStorage.setItem(CAT_STORAGE_KEY, JSON.stringify(meta.categories)); } catch (_) {}
  }
}

async function persistCategoryConfig() {
  const list = CAT_KEYS.map((k) => ({ key: k, label: CATS[k].label, color: CATS[k].color, locked: Boolean(CATS[k].locked) }));
  try { localStorage.setItem(CAT_STORAGE_KEY, JSON.stringify(list)); } catch (_) {}
  const nowIso = new Date().toISOString();
  const existing = allEntries.find((e) => e && e.id === CAT_META_ID);
  const metaEntry = {
    id: CAT_META_ID,
    category: '__meta__',
    content: '',
    tags: [],
    images: [],
    categories: list,
    created_at: existing?.created_at || nowIso,
    updated_at: nowIso,
    deleted_at: null
  };
  await idbPut('entries', metaEntry);
  await loadLocalEntries();
  renderAll();
  syncWithServer(false);
}

function normalizeCat(cat) {
  if (CATS[cat]) return cat;
  if (cat === 'inspiration' && CATS.topic) return 'topic';
  if ((cat === 'daily' || cat === 'food') && CATS.life) return 'life';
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

function entryTimeMs(e) {
  const t = Date.parse(e && e.created_at ? e.created_at : '');
  return Number.isNaN(t) ? 0 : t;
}

async function loadLocalEntries() {
  const rows = await idbGetAll('entries');
  allEntries = rows.sort((a, b) => entryTimeMs(b) - entryTimeMs(a));
  syncCategoryConfigFromEntries();
  if (typeof blogUnlocked !== 'undefined' && blogUnlocked && typeof decryptAllBlogEntries === 'function') {
    await decryptAllBlogEntries();
  }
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

function renderInlineMarkdown(text) {
  const codeTokens = [];
  let s = (text || '').replace(/`([^`\n]+)`/g, (_, code) => {
    const idx = codeTokens.length;
    codeTokens.push(`<code class="md-inline-code">${escapeHTML(code)}</code>`);
    return `\u0000CODE${idx}\u0000`;
  });
  s = escapeHTML(s);
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a class="md-link" href="$2" target="_blank" rel="noopener noreferrer" onclick="event.stopPropagation()">$1</a>');
  s = s.replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/__([^_\n]+?)__/g, '<strong>$1</strong>');
  s = s.replace(/(^|[^\*])\*([^*\n]+?)\*(?!\*)/g, '$1<em>$2</em>');
  s = s.replace(/#([\u4e00-\u9fa5\w\-/]+)/g, '<span class="tag-link" onclick="event.stopPropagation(); filterByTag(\'$1\')">#$1</span>');
  s = s.replace(/\u0000CODE(\d+)\u0000/g, (_, i) => codeTokens[Number(i)] || '');
  return s;
}

function renderRichText(text) {
  const lines = (text || '').split('\n').map((line) => {
    const mH1 = line.match(/^#\s+(.+)$/);
    if (mH1) return `<span class="card-md-h1">${renderInlineMarkdown(mH1[1])}</span>`;
    const mH2 = line.match(/^#{2,3}\s+(.+)$/);
    if (mH2) return `<span class="card-md-h2">${renderInlineMarkdown(mH2[1])}</span>`;
    const mQuote = line.match(/^>\s+(.+)$/);
    if (mQuote) return renderInlineMarkdown(mQuote[1]);
    return renderInlineMarkdown(line);
  });
  return lines.join('\n');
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
  if (currentView === 'blog') return 'journal';
  if (/(#密钥|密钥|密码|token|api[_\s-]?key|secret|验证码|账号密码)/.test(t)) return 'secret';
  if (/(#选题|选题|脚本|爆款|视频|口播|标题|开头|涨粉)/.test(t)) return 'topic';
  if (typeof blogUnlocked !== 'undefined' && blogUnlocked && /(#日志|日志|复盘|今日总结|周报|月报|打卡)/.test(t)) return 'journal';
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

function activeEntries() { return allEntries.filter((e) => !e.deleted_at && e.category !== '__meta__' && normalizeCat(e.category) !== 'journal' && !e.encrypted); }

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
  if (view === 'blog' && (typeof blogUnlocked === 'undefined' || !blogUnlocked)) {
    if (typeof requestOpenBlog === 'function') requestOpenBlog();
    return;
  }
  currentView = view;
  document.querySelectorAll('.view-section').forEach((s) => s.classList.remove('active'));
  const sec = document.getElementById('view-' + view);
  if (sec) sec.classList.add('active');
  const vc = document.querySelector('.view-container');
  if (vc) vc.classList.toggle('wide-workbench', view.startsWith('lifeos-'));
  document.getElementById('segMagazine').classList.toggle('active', view === 'magazine');
  document.getElementById('segStream').classList.toggle('active', view === 'stream');
  document.getElementById('segBlog')?.classList.toggle('active', view === 'blog');
  document.querySelectorAll('.side-nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
  document.getElementById('floatingDock').style.display = (view === 'magazine' || view === 'stream' || view === 'blog') ? 'flex' : 'none';
  renderAll();
  window.scrollTo({ top: 0, behavior: 'instant' });
}

const SHORT_WEEKS = ['周日','周一','周二','周三','周四','周五','周六'];
const STEMS = '甲乙丙丁戊己庚辛壬癸';
const BRANCHES = '子丑寅卯辰巳午未申酉戌亥';
const SOLAR_TERM_NAMES = ['小寒','大寒','立春','雨水','惊蛰','春分','清明','谷雨','立夏','小满','芒种','夏至','小暑','大暑','立秋','处暑','白露','秋分','寒露','霜降','立冬','小雪','大雪','冬至'];
const SOLAR_TERM_INFO = [0,21208,42467,63836,85337,107014,128867,150921,173149,195551,218072,240693,263343,285989,308563,331033,353350,375494,397447,419210,440795,462224,483532,504758];
const SOLAR_HOLIDAYS = { '01-01':'元旦', '02-14':'情人节', '05-01':'劳动节', '06-01':'儿童节', '10-01':'国庆节', '12-25':'圣诞节' };
const LUNAR_FESTIVALS = {
  '2025-01-28':'除夕','2025-01-29':'春节','2025-02-12':'元宵','2025-05-31':'端午','2025-08-29':'七夕','2025-10-06':'中秋','2025-10-29':'重阳',
  '2026-02-16':'除夕','2026-02-17':'春节','2026-03-03':'元宵','2026-06-19':'端午','2026-08-19':'七夕','2026-09-25':'中秋','2026-10-18':'重阳',
  '2027-02-05':'除夕','2027-02-06':'春节','2027-02-20':'元宵','2027-06-09':'端午','2027-08-08':'七夕','2027-09-15':'中秋','2027-10-08':'重阳',
  '2028-01-25':'除夕','2028-01-26':'春节','2028-02-09':'元宵','2028-05-28':'端午','2028-08-26':'七夕','2028-10-03':'中秋','2028-10-26':'重阳'
};
const MAG_STYLE_OVERRIDES = {};

function getDayGanzhi(dateStr) {
  const parts = dateStr.split('-').map(Number);
  const utcMs = Date.UTC(parts[0], parts[1] - 1, parts[2]);
  const anchorMs = Date.UTC(2000, 0, 1);
  const diff = Math.round((utcMs - anchorMs) / 86400000);
  const idx = ((54 + diff) % 60 + 60) % 60;
  return STEMS[idx % 10] + BRANCHES[idx % 12] + '日';
}

function getSolarTermForDate(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const base = Date.UTC(1900, 0, 6, 2, 5);
  const idx1 = (m - 1) * 2;
  for (const idx of [idx1, idx1 + 1]) {
    const t = new Date(31556925974.7 * (y - 1900) + SOLAR_TERM_INFO[idx] * 60000 + base);
    if (t.getUTCDate() === d) return SOLAR_TERM_NAMES[idx];
  }
  return '';
}

function getSpecialTagForDate(dateStr) {
  const fest = LUNAR_FESTIVALS[dateStr] || SOLAR_HOLIDAYS[dateStr.slice(5)] || '';
  const term = getSolarTermForDate(dateStr);
  if (fest && term && fest !== term) return `${fest}·${term}`;
  return fest || term;
}

function getCachedTodayWeather() {
  try {
    const key = 'suixinji_weather_' + toLocalDateStr(new Date());
    return localStorage.getItem(key) || '';
  } catch (_) { return ''; }
}

function wmoToChinese(code) {
  if (code === 0) return '晴';
  if (code <= 2) return '少云';
  if (code === 3) return '阴';
  if (code <= 48) return '雾';
  if (code <= 57) return '细雨';
  if (code <= 65) return '雨';
  if (code <= 77) return '雪';
  if (code <= 82) return '阵雨';
  if (code >= 95) return '雷雨';
  return '多云';
}

async function fetchTodayWeatherAsync() {
  const todayStr = toLocalDateStr(new Date());
  const cacheKey = 'suixinji_weather_' + todayStr;
  try {
    if (localStorage.getItem(cacheKey)) return;
    const lat = 23.02, lon = 113.12;
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current_weather=true`;
    const res = await fetch(url);
    if (!res.ok) return;
    const data = await res.json();
    const cw = data && data.current_weather;
    if (!cw) return;
    const label = `${wmoToChinese(Number(cw.weathercode))} ${Math.round(cw.temperature)}°`;
    localStorage.setItem(cacheKey, label);
    if (currentView === 'magazine' && magDateStr === todayStr) {
      const el = document.getElementById('magWeather');
      if (el) { el.textContent = '· ' + label; el.style.display = 'inline'; }
    }
  } catch (_) {}
}

function getRecordedDates() {
  const set = new Set();
  for (const e of activeEntries()) {
    if ((e.content || '').trim().length > 0 || (e.images || []).length > 0) {
      set.add(parseEntryDateStr(e.created_at));
    }
  }
  return Array.from(set).sort();
}

function pickMagStyleForDate(dateStr, imgCount) {
  if (imgCount === 0) return 'TEXT';
  if (MAG_STYLE_OVERRIDES[dateStr]) return MAG_STYLE_OVERRIDES[dateStr];
  if (imgCount === 1) return 'M2';
  let h = 2166136261;
  for (let i = 0; i < dateStr.length; i++) {
    h ^= dateStr.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const bucket = (h >>> 0) % 100;
  if (bucket < 50) return 'M2';
  if (bucket < 80) return 'M1';
  if (bucket < 90) return 'M3';
  return 'M4';
}

function cycleTodayMagStyle() {
  const order = ['M2', 'M1', 'M3', 'M4'];
  const cur = MAG_STYLE_OVERRIDES[magDateStr] || pickMagStyleForDate(magDateStr, 3);
  const next = order[(order.indexOf(cur) + 1) % order.length];
  MAG_STYLE_OVERRIDES[magDateStr] = next;
  const names = { M2: '全出血封面刊', M1: '1+2 紧贴拼贴', M3: '图文错落画册', M4: '拍立得画廊' };
  renderMagazine();
  showToast('已切换今日版式：' + names[next]);
}

async function renderMagazine() {
  const d = new Date(magDateStr + 'T12:00:00');
  const todayStr = toLocalDateStr(new Date());
  const recDates = getRecordedDates();
  const prevDate = [...recDates].reverse().find((x) => x < magDateStr);
  const nextDate = recDates.find((x) => x > magDateStr);

  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  document.getElementById('magDateTitle').textContent = `${mm}.${dd}`;
  document.getElementById('magDateSub').textContent = `${SHORT_WEEKS[d.getDay()]}${magDateStr === todayStr ? '·今' : ''}`;
  const gzEl = document.getElementById('magGanzhi');
  if (gzEl) gzEl.textContent = getDayGanzhi(magDateStr);

  const specialTag = getSpecialTagForDate(magDateStr);
  const termEl = document.getElementById('magTerm');
  if (termEl) {
    if (specialTag) { termEl.textContent = '· ' + specialTag; termEl.style.display = 'inline'; }
    else { termEl.textContent = ''; termEl.style.display = 'none'; }
  }

  const prevBtn = document.getElementById('magPrevBtn');
  if (prevBtn) prevBtn.disabled = !prevDate;
  document.getElementById('magNextBtn').disabled = !nextDate;
  document.getElementById('magTodayBtn').style.display = (magDateStr === todayStr) ? 'none' : 'inline-flex';

  const dayEntries = activeEntries()
    .filter((e) => parseEntryDateStr(e.created_at) === magDateStr)
    .sort((a, b) => entryTimeMs(b) - entryTimeMs(a));

  const savedWeather = dayEntries.find((e) => e.weather)?.weather || (magDateStr === todayStr ? getCachedTodayWeather() : '');
  const wEl = document.getElementById('magWeather');
  if (wEl) {
    if (savedWeather) { wEl.textContent = '· ' + savedWeather; wEl.style.display = 'inline'; }
    else { wEl.textContent = ''; wEl.style.display = 'none'; }
  }

  const collageEl = document.getElementById('magCollage');
  const dayPhotos = [];
  for (const e of dayEntries) {
    for (const img of (e.images || [])) {
      const url = await getMediaObjectURL(img.hash);
      if (url) dayPhotos.push({ url, time: formatHHMM(e.created_at), caption: (e.content || '').replace(/#[\u4e00-\u9fa5\w\-/]+/g, '').trim().slice(0, 26) || '光影瞬间' });
    }
  }

  const style = pickMagStyleForDate(magDateStr, dayPhotos.length);
  collageEl.innerHTML = '';
  collageEl.className = 'mag-hero-area';
  const leadQuote = (dayEntries[0]?.content || '').replace(/#[\u4e00-\u9fa5\w\-/]+/g, '').trim().slice(0, 40);
  const issueLabel = `ISSUE · ${mm}.${dd} · ${getDayGanzhi(magDateStr)}${specialTag ? ' · ' + specialTag : ''}`;

  if (dayPhotos.length > 0) {
    if (style === 'M2') {
      const p0 = dayPhotos[0];
      const rest = dayPhotos.slice(1, 3);
      collageEl.innerHTML = `
        <div class="mag-m2-cover" onclick="openLightbox('${p0.url}')">
          <img src="${p0.url}" alt="" />
          <div class="mag-m2-grad"></div>
          <div class="mag-m2-overlay">
            <div class="mag-m2-issue">${escapeHTML(issueLabel)}</div>
            ${leadQuote ? `<div class="mag-m2-quote">「${escapeHTML(leadQuote)}」</div>` : ''}
          </div>
        </div>
        ${rest.length ? `<div class="mag-m2-thumbs ${rest.length === 1 ? 'one-thumb' : ''}">${rest.map((p) => `<div class="mag-m2-thumb" onclick="openLightbox('${p.url}')"><img src="${p.url}" alt="" /></div>`).join('')}</div>` : ''}
      `;
    } else if (style === 'M1') {
      const p0 = dayPhotos[0];
      const p1 = dayPhotos[1];
      const p2 = dayPhotos[2];
      collageEl.innerHTML = p2 ? `
        <div class="mag-m1-grid">
          <div class="mag-photo-tile" onclick="openLightbox('${p0.url}')"><img src="${p0.url}" alt="" /><div class="mag-m1-cap">${p0.time} · ${escapeHTML(p0.caption)}</div></div>
          <div class="mag-m1-right">
            <div class="mag-photo-tile" onclick="openLightbox('${p1.url}')"><img src="${p1.url}" alt="" /></div>
            <div class="mag-photo-tile" onclick="openLightbox('${p2.url}')"><img src="${p2.url}" alt="" /></div>
          </div>
        </div>
      ` : `
        <div class="mag-m1-grid two-up">
          <div class="mag-photo-tile" onclick="openLightbox('${p0.url}')"><img src="${p0.url}" alt="" /><div class="mag-m1-cap">${p0.time} · ${escapeHTML(p0.caption)}</div></div>
          <div class="mag-photo-tile" onclick="openLightbox('${p1.url}')"><img src="${p1.url}" alt="" /></div>
        </div>
      `;
    } else if (style === 'M3') {
      const p0 = dayPhotos[0];
      const p1 = dayPhotos[1];
      const e0 = dayEntries[0];
      collageEl.innerHTML = `
        <div class="mag-m3-wrap">
          <div class="mag-m3-row">
            <div class="mag-photo-tile" onclick="openLightbox('${p0.url}')"><img src="${p0.url}" alt="" /></div>
            <div class="mag-m3-quote-card">
              <div style="font-size:10.5px;color:var(--ink-3);">${e0 ? formatHHMM(e0.created_at) + ' · ' + CATS[normalizeCat(e0.category)].label : ''}</div>
              <div class="mag-m3-quote-text">${escapeHTML(leadQuote || '今日光影')}</div>
              <div style="font-size:10px;color:#B8734B;">精选摘录</div>
            </div>
          </div>
          ${p1 ? `<div class="mag-photo-tile mag-m3-wide" onclick="openLightbox('${p1.url}')"><img src="${p1.url}" alt="" /><div class="mag-m1-cap">${p1.time} · ${escapeHTML(p1.caption)}</div></div>` : ''}
        </div>
      `;
    } else {
      const p0 = dayPhotos[0];
      const minis = dayPhotos.slice(1, 3);
      collageEl.innerHTML = `
        <div class="mag-m4-wrap">
          <div class="mag-m4-frame">
            <div class="mag-photo-tile" onclick="openLightbox('${p0.url}')"><img src="${p0.url}" alt="" /></div>
            <div class="mag-m4-meta"><span class="mag-m4-cap">${escapeHTML(p0.caption)}</span><span class="mag-m4-time">${p0.time}</span></div>
          </div>
          ${minis.length ? `<div class="mag-m4-minis">${minis.map((p) => `<div class="mag-m4-mini"><div class="mag-photo-tile" onclick="openLightbox('${p.url}')"><img src="${p.url}" alt="" /></div><div class="mag-m4-mini-cap">${p.time} · ${escapeHTML(p.caption)}</div></div>`).join('')}</div>` : ''}
        </div>
      `;
    }
  }

  const tlEl = document.getElementById('magTimeline');
  if (dayEntries.length === 0) {
    tlEl.innerHTML = `<div class="empty-state">这一天还没有留下记录，点下方输入框随时记一条。</div>`;
    document.getElementById('magFooter').innerHTML = '';
    return;
  }

  tlEl.innerHTML = `<div class="mag-section-divider"><span>NOTES</span><span>${dayEntries.length} 条记录</span></div>` + dayEntries.map((e) => {
    const c = CATS[normalizeCat(e.category)];
    const long = isLongText(e.content);
    const titleHtml = e.title ? `<div class="card-entry-title">${escapeHTML(e.title)}</div>` : '';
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
        ${titleHtml}
        <div class="mag-entry-text ${long ? 'clamped' : ''}">${renderRichText(e.content)}</div>
        ${long ? `<div class="card-expand-row"><button class="expand-btn" onclick="event.stopPropagation(); openReader('${e.id}')">展开</button><span class="char-hint">${(e.content || '').length} 字</span></div>` : ''}
      </article>
    `;
  }).join('');

  const wordCount = dayEntries.reduce((acc, e) => acc + (e.content || '').length, 0);
  document.getElementById('magFooter').innerHTML = `
    <span>当日 ${dayEntries.length} 条记录 · ${wordCount} 字</span>
    <span>${dayPhotos.length > 0 ? dayPhotos.length + ' 张压缩配图' : '纯文本手账'}</span>
  `;
}

function shiftMagDay(delta) {
  const recDates = getRecordedDates();
  if (!recDates.length) return;
  if (delta < 0) {
    const prev = [...recDates].reverse().find((x) => x < magDateStr);
    if (prev) { magDateStr = prev; renderMagazine(); }
  } else {
    const next = recDates.find((x) => x > magDateStr);
    if (next) { magDateStr = next; renderMagazine(); }
  }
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

function renderStreamFilterTabs() {
  const wrap = document.getElementById('filterTabs');
  if (!wrap) return;
  if (streamCat !== 'all' && (!CATS[streamCat] || streamCat === 'journal')) streamCat = 'all';
  const visibleKeys = CAT_KEYS.filter((k) => k !== 'journal');
  wrap.innerHTML = [
    `<button class="filter-tab ${streamCat === 'all' ? 'active' : ''}" data-cat="all" onclick="setStreamCat('all')">全部</button>`,
    ...visibleKeys.map((k) => `<button class="filter-tab ${streamCat === k ? 'active' : ''}" data-cat="${escapeHTML(k)}" onclick="setStreamCat('${escapeHTML(k)}')">${escapeHTML(CATS[k].label)}</button>`)
  ].join('');
}

async function renderStream() {
  renderStreamFilterTabs();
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
      const titleHtml = e.title ? `<div class="card-entry-title">${escapeHTML(e.title)}</div>` : '';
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
          <div style="flex:1;min-width:0;">${titleHtml}<div class="card-text ${long ? 'clamped' : ''}">${renderRichText(e.content)}</div></div>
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
  const matches = activeEntries().filter((e) => (e.title || '').toLowerCase().includes(q) || (e.content || '').toLowerCase().includes(q) || (CATS[normalizeCat(e.category)]?.label || '').includes(q));
  if (!matches.length) { box.innerHTML = `<div class="empty-state">没有找到包含 “${escapeHTML(q)}” 的记录</div>`; return; }
  box.innerHTML = matches.map((e) => {
    const c = CATS[normalizeCat(e.category)];
    const titleHtml = e.title ? `<div class="card-entry-title">${escapeHTML(e.title)}</div>` : '';
    return `<article class="stream-card" style="margin-bottom:10px;cursor:pointer;" onclick="magDateStr='${parseEntryDateStr(e.created_at)}';switchView('magazine');"><div class="card-top"><div class="card-meta-left"><span>${parseEntryDateStr(e.created_at)} ${formatHHMM(e.created_at)}</span><span class="cat-micro"><span class="cat-dot" style="background:${c.color}"></span>${c.label}</span></div></div>${titleHtml}<div class="card-text">${renderRichText(e.content)}</div></article>`;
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

function renderSettingsCategories() {
  const box = document.getElementById('settingsCatList');
  if (!box) return;
  const counts = {};
  for (const e of allEntries) {
    if (!e || e.deleted_at || e.category === '__meta__') continue;
    const k = normalizeCat(e.category);
    counts[k] = (counts[k] || 0) + 1;
  }
  box.innerHTML = CAT_KEYS.map((k) => {
    const c = CATS[k];
    const cnt = counts[k] || 0;
    const badge = k === 'journal' ? 'Blog 加密' : (k === 'idea' ? '默认' : `${cnt} 条`);
    const delBtn = c.locked
      ? `<span class="cat-mgr-badge">${badge}</span>`
      : `<span class="cat-mgr-badge">${badge}</span><button type="button" class="cat-mgr-del" onclick="deleteCustomCategory('${escapeHTML(k)}')">删除</button>`;
    return `
      <div class="cat-mgr-row">
        <button type="button" class="cat-color-btn" style="background:${escapeHTML(c.color)};" onclick="cycleCategoryColor('${escapeHTML(k)}')" title="点击切换圆点颜色"></button>
        <input type="text" class="cat-mgr-input" maxlength="10" value="${escapeHTML(c.label)}" onchange="renameCategory('${escapeHTML(k)}', this.value)" onkeydown="if(event.key==='Enter') this.blur()" />
        ${delBtn}
      </div>
    `;
  }).join('');
  const addBtn = document.getElementById('newCatColorBtn');
  if (addBtn) addBtn.style.background = CAT_PALETTE[newCatColorIdx % CAT_PALETTE.length];
}

async function renameCategory(key, newLabel) {
  if (!CATS[key]) return;
  const clean = (newLabel || '').trim();
  if (!clean) { renderSettingsCategories(); showToast('分类名称不能为空'); return; }
  if (clean === CATS[key].label) return;
  CATS[key].label = clean;
  await persistCategoryConfig();
  showToast('已更新分类名称：' + clean);
}

async function cycleCategoryColor(key) {
  if (!CATS[key]) return;
  const cur = CATS[key].color;
  const idx = CAT_PALETTE.indexOf(cur);
  CATS[key].color = CAT_PALETTE[(idx + 1) % CAT_PALETTE.length];
  await persistCategoryConfig();
}

function cycleNewCatColor() {
  newCatColorIdx = (newCatColorIdx + 1) % CAT_PALETTE.length;
  const btn = document.getElementById('newCatColorBtn');
  if (btn) btn.style.background = CAT_PALETTE[newCatColorIdx];
}

async function addCustomCategory() {
  const inp = document.getElementById('newCatNameInput');
  const label = (inp?.value || '').trim();
  if (!label) { showToast('请输入新分类名称'); return; }
  if (CAT_KEYS.some((k) => CATS[k].label === label)) { showToast('已存在同名分类'); return; }
  const key = 'cat_' + Date.now().toString(36).slice(-5);
  CATS[key] = { label, color: CAT_PALETTE[newCatColorIdx % CAT_PALETTE.length], locked: false };
  CAT_KEYS.push(key);
  newCatColorIdx = (newCatColorIdx + 1) % CAT_PALETTE.length;
  if (inp) inp.value = '';
  await persistCategoryConfig();
  showToast('已添加分类：' + label);
}

async function deleteCustomCategory(key) {
  if (!CATS[key] || CATS[key].locked) return;
  const label = CATS[key].label;
  if (!confirm(`确定删除分类「${label}」吗？该分类下原有记录将自动归入「${CATS.idea.label}」。`)) return;
  delete CATS[key];
  CAT_KEYS = CAT_KEYS.filter((k) => k !== key);
  if (streamCat === key) streamCat = 'all';
  if (composerCat === key) composerCat = 'idea';
  await persistCategoryConfig();
  showToast('已删除分类：' + label);
}

async function resetDefaultCategories() {
  if (!confirm('恢复为默认 6 个分类吗？（不会删除任何笔记内容）')) return;
  applyCategoryList(DEFAULT_CAT_LIST);
  await persistCategoryConfig();
  showToast('已恢复默认分类');
}

async function renderSettingsStats() {
  renderSettingsCategories();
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
  renderStreamFilterTabs();
  if (typeof updateBlogStatusUI === 'function') updateBlogStatusUI();
  if (currentView === 'magazine') renderMagazine();
  else if (currentView === 'stream') renderStream();
  else if (currentView === 'calendar') renderCalendar();
  else if (currentView === 'blog' && typeof renderBlogView === 'function') renderBlogView();
  else if (currentView === 'settings') renderSettingsStats();
  else if (currentView.startsWith('lifeos-') && typeof renderLifeOSView === 'function') renderLifeOSView(currentView);
}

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

function stripMarkdownMarkers(str) {
  return (str || '')
    .replace(/^#{1,6}\s+/, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .trim();
}

function smartExtractTitle(entryOrText, ignoreSavedTitle = false) {
  const entry = (entryOrText && typeof entryOrText === 'object') ? entryOrText : null;
  const rawText = entry ? (entry.content || '') : String(entryOrText || '');
  if (!ignoreSavedTitle && entry && entry.title && entry.title.trim()) {
    return { title: entry.title.trim(), usedFirstLine: false, isSaved: true };
  }
  const clean = rawText.replace(/(^|\s)#([\u4e00-\u9fa5\w\-/]+)/g, '$1').trim();
  const lines = clean.split(/\n+/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return { title: '随心记录', usedFirstLine: false, isSaved: false };

  const first = lines[0];
  const hMatch = first.match(/^#{1,3}\s+(.+)$/);
  if (hMatch) {
    const t = stripMarkdownMarkers(hMatch[1]);
    if (t) return { title: t.length > 36 ? t.slice(0, 34) + '…' : t, usedFirstLine: true, isSaved: false };
  }
  if (first.length <= 36 && lines.length > 1 && !/[├└|]/.test(first) && !/^[-*•>\d]/.test(first)) {
    const t = stripMarkdownMarkers(first);
    if (t) return { title: t, usedFirstLine: true, isSaved: false };
  }
  for (const l of lines) {
    const subH = l.match(/^#{1,3}\s+(.+)$/) || l.match(/^([一二三四五六七八九十]+、\s*[^。！？]{2,26})$/);
    if (subH) {
      const t = stripMarkdownMarkers(subH[1]);
      if (t) return { title: t.length > 32 ? t.slice(0, 30) + '…' : t, usedFirstLine: false, isSaved: false };
    }
  }
  let candidate = stripMarkdownMarkers(first).split(/[。！？；|├]/)[0].trim();
  candidate = candidate.replace(/^(你现在是|请你|请|关于|今天|刚才|突然觉得|其实)/, '').trim();
  if (candidate.length > 26) {
    const commaSplit = candidate.split(/[，,：:]/).filter((s) => s.trim().length >= 6);
    if (commaSplit.length) candidate = commaSplit[0].trim();
  }
  if (candidate.length > 28) candidate = candidate.slice(0, 26) + '…';
  return { title: candidate || stripMarkdownMarkers(first).slice(0, 24) || '随心记录', usedFirstLine: false, isSaved: false };
}

function renderParagraphWithBreathing(line) {
  if (line.length > 110) {
    const sentences = line.match(/[^。！？；]+[。！？；]?/g) || [line];
    const out = [];
    let buf = '';
    let count = 0;
    for (const s of sentences) {
      buf += s;
      count++;
      if (count >= 2 || buf.length >= 95) {
        out.push(`<p>${renderInlineMarkdown(buf.trim())}</p>`);
        buf = '';
        count = 0;
      }
    }
    if (buf.trim()) out.push(`<p>${renderInlineMarkdown(buf.trim())}</p>`);
    return out.join('');
  }
  return `<p>${renderInlineMarkdown(line)}</p>`;
}

function autoFormatReaderBody(text, skipFirstLine) {
  const rawLinesAll = (text || '').trim().split(/\r?\n/);
  const lines = [];
  let skipped = false;
  for (const rawLine of rawLinesAll) {
    const trimmed = rawLine.trim();
    if (!skipped && skipFirstLine && trimmed) { skipped = true; continue; }
    lines.push(rawLine);
  }
  const blocks = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i].trim();
    if (!line) { i++; continue; }
    if (line.startsWith('```')) {
      const codeLines = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) { codeLines.push(lines[i]); i++; }
      if (i < lines.length) i++;
      blocks.push(`<pre class="md-code-block"><code>${escapeHTML(codeLines.join('\n'))}</code></pre>`);
      continue;
    }
    if (/^[-*_]{3,}$/.test(line)) { blocks.push('<hr class="md-hr" />'); i++; continue; }
    const hMatch = line.match(/^(#{1,3})\s+(.+)$/);
    if (hMatch) {
      const lvl = hMatch[1].length;
      const tag = lvl === 1 ? 'h2 class="md-h1"' : lvl === 2 ? 'h3 class="md-h2"' : 'h4 class="md-h3"';
      const closeTag = lvl === 1 ? 'h2' : lvl === 2 ? 'h3' : 'h4';
      blocks.push(`<${tag}>${renderInlineMarkdown(hMatch[2])}</${closeTag}>`);
      i++; continue;
    }
    if (/^[一二三四五六七八九十]+、\s*.{1,28}$/.test(line) && !/[。！？]$/.test(line)) {
      blocks.push(`<h3 class="md-h2">${renderInlineMarkdown(line)}</h3>`);
      i++; continue;
    }
    if (/^>\s?/.test(line)) {
      const qLines = [];
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        qLines.push(renderInlineMarkdown(lines[i].trim().replace(/^>\s?/, '')));
        i++;
      }
      blocks.push(`<blockquote class="md-quote">${qLines.join('<br/>')}</blockquote>`);
      continue;
    }
    if (/^[-*•]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^[-*•]\s+/.test(lines[i].trim())) {
        items.push(`<li>${renderInlineMarkdown(lines[i].trim().replace(/^[-*•]\s+/, ''))}</li>`);
        i++;
      }
      blocks.push(`<ul class="md-list">${items.join('')}</ul>`);
      continue;
    }
    if (/^\d+[.、]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\d+[.、]\s+/.test(lines[i].trim())) {
        items.push(`<li>${renderInlineMarkdown(lines[i].trim().replace(/^\d+[.、]\s+/, ''))}</li>`);
        i++;
      }
      blocks.push(`<ol class="md-list">${items.join('')}</ol>`);
      continue;
    }
    if ((line.match(/[├└|]/g) || []).length >= 3) {
      const parts = line.split(/[|｜]+/).map((s) => s.replace(/^[├└\s]+/, '').trim()).filter(Boolean);
      blocks.push(`<div class="reader-struct-block">${parts.map((p) => `<div class="reader-struct-line">${renderInlineMarkdown(p)}</div>`).join('')}</div>`);
      i++; continue;
    }
    blocks.push(renderParagraphWithBreathing(line));
    i++;
  }
  return blocks.join('');
}

async function updateEntryTitle(id, newTitle) {
  const raw = allEntries.find((x) => x.id === id);
  if (!raw) return;
  const decrypted = (raw.encrypted && typeof getBlogDecryptedEntry === 'function') ? getBlogDecryptedEntry(raw) : raw;
  const cleanTitle = (newTitle || '').trim();
  const nowIso = new Date().toISOString();
  let updated = { ...decrypted, title: cleanTitle, updated_at: nowIso };
  if (normalizeCat(updated.category) === 'journal' && typeof blogUnlocked !== 'undefined' && blogUnlocked && typeof encryptJournalEntryForSave === 'function') {
    updated = await encryptJournalEntryForSave(updated);
  }
  await idbPut('entries', updated);
  await loadLocalEntries();
  renderAll();
  syncWithServer(false);
}

function startInlineTitleEdit(id) {
  const h1 = document.getElementById('readerTitleHeading');
  if (!h1) return;
  const curTitle = h1.textContent || '';
  const inp = document.createElement('input');
  inp.type = 'text';
  inp.className = 'reader-title-input';
  inp.value = curTitle;
  h1.replaceWith(inp);
  inp.focus();
  inp.select();
  let done = false;
  const commit = async (save) => {
    if (done) return;
    done = true;
    const nextVal = save ? (inp.value || '').trim() : curTitle;
    if (save && nextVal !== curTitle) {
      await updateEntryTitle(id, nextVal);
      showToast(nextVal ? '标题已更新' : '已清除自定义标题');
    }
    openReader(id);
  };
  inp.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') { ev.preventDefault(); commit(true); }
    else if (ev.key === 'Escape') { ev.preventDefault(); commit(false); }
  });
  inp.addEventListener('blur', () => commit(true));
}

async function retitleEntrySmart(id) {
  const raw = allEntries.find((x) => x.id === id);
  if (!raw) return;
  const e = (raw.encrypted && typeof getBlogDecryptedEntry === 'function') ? getBlogDecryptedEntry(raw) : raw;
  const { title } = smartExtractTitle(e, true);
  await updateEntryTitle(id, title);
  showToast('已提炼并保存标题：' + title);
  openReader(id);
}

async function openReader(id) {
  const rawE = allEntries.find((x) => x.id === id);
  if (!rawE) return;
  const e = (rawE.encrypted && typeof getBlogDecryptedEntry === 'function') ? getBlogDecryptedEntry(rawE) : rawE;
  const c = CATS[normalizeCat(e.category)];
  const { title, usedFirstLine } = smartExtractTitle(e);
  document.getElementById('readerTopMeta').textContent = `${c.label} · ${(e.content || '').length} 字`;
  document.getElementById('readerEditBtn').onclick = () => { closeReader(); openComposer({ editId: e.id }); };
  const retitleBtn = document.getElementById('readerRetitleBtn');
  if (retitleBtn) retitleBtn.onclick = () => retitleEntrySmart(e.id);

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
    <div class="reader-title-wrap">
      <h1 class="reader-lead-title" id="readerTitleHeading" title="点击直接修改标题" onclick="startInlineTitleEdit('${e.id}')">${escapeHTML(title)}</h1>
      <div class="reader-title-hint">${e.title ? '点击标题可直接修改 · 双击正文编辑' : '智能提炼标题 · 点击可修改 · 双击正文编辑'}</div>
    </div>
    ${imgHtml}
    <div class="reader-body" ondblclick="closeReader(); openComposer({ editId: '${e.id}' })">${autoFormatReaderBody(e.content || '', usedFirstLine)}</div>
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
  const titleInput = document.getElementById('composerTitleInput');
  const hint = document.getElementById('composerEditHint');
  const card = document.getElementById('flomoCard');
  const sendBtn = document.getElementById('saveEntryBtn');
  if (card) card.classList.remove('sending');
  if (sendBtn) sendBtn.classList.remove('launching');

  if (editingEntryId) {
    const rawEntry = allEntries.find((e) => e.id === editingEntryId);
    const entry = (rawEntry && rawEntry.encrypted && typeof getBlogDecryptedEntry === 'function') ? getBlogDecryptedEntry(rawEntry) : rawEntry;
    if (entry) {
      if (hint) hint.style.display = 'block';
      if (titleInput) titleInput.value = entry.title || '';
      input.value = entry.content || '';
      selectComposerCat(normalizeCat(entry.category), true);
      for (const im of (entry.images || [])) {
        const url = await getMediaObjectURL(im.hash);
        if (url) draftImages.push({ ...im, url, existing: true });
      }
    }
  } else {
    if (hint) hint.style.display = 'none';
    if (titleInput) titleInput.value = '';
    const savedDraft = (typeof opts.prefill === 'string') ? opts.prefill : (localStorage.getItem('suixinji_draft_text') || '');
    input.value = savedDraft;
    if (currentView === 'blog') {
      selectComposerCat('journal', true);
    } else {
      selectComposerCat(savedDraft ? autoClassify(savedDraft) : 'idea', false);
    }
  }
  try { localStorage.setItem('suixinji_draft_open', '1'); } catch (_) {}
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
  try {
    localStorage.removeItem('suixinji_draft_open');
    if (!editingEntryId) localStorage.removeItem('suixinji_draft_text');
  } catch (_) {}
  const bd = document.getElementById('composerBackdrop');
  bd.classList.remove('open');
  bd.style.height = '';
  bd.style.top = '';
  document.getElementById('quickTagBar')?.classList.remove('open');
  document.getElementById('quickTagBtn')?.classList.remove('active');
}

function onComposerInput() {
  const val = document.getElementById('composerInput').value;
  if (!editingEntryId) { try { localStorage.setItem('suixinji_draft_text', val); } catch (_) {} }
  if (!composerCatLocked) selectComposerCat(autoClassify(val), false);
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
  const allowed = (typeof blogUnlocked !== 'undefined' && blogUnlocked) ? CAT_KEYS : CAT_KEYS.filter((k) => k !== 'journal');
  const idx = allowed.indexOf(composerCat);
  const next = allowed[(idx + 1) % allowed.length];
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
  const titleVal = (document.getElementById('composerTitleInput')?.value || '').trim();
  const todayWeather = getCachedTodayWeather();
  let entry = editingEntryId
    ? { ...allEntries.find((e) => e.id === editingEntryId), title: titleVal, content: text, category: composerCat, tags: extractTags(text), images: imageMetas, updated_at: nowIso }
    : { id: genId(), title: titleVal || undefined, content: text, category: composerCat, tags: extractTags(text), images: imageMetas, device, weather: todayWeather || undefined, created_at: nowIso, updated_at: nowIso, deleted_at: null };
  if (normalizeCat(entry.category) === 'journal' && typeof blogUnlocked !== 'undefined' && blogUnlocked && typeof encryptJournalEntryForSave === 'function') {
    entry = await encryptJournalEntryForSave(entry);
  }

  await idbPut('entries', entry);
  try { localStorage.removeItem('suixinji_draft_open'); localStorage.removeItem('suixinji_draft_text'); } catch (_) {}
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

function handleQuickLaunchOrRestore() {
  try {
    const params = new URLSearchParams(location.search);
    const wantsCompose = params.get('compose') === '1' || location.hash === '#compose';
    const prefillText = params.get('text');
    const wantsVoice = params.get('voice') === '1';
    if (wantsCompose) {
      openComposer({ prefill: prefillText !== null ? prefillText : undefined, startVoice: wantsVoice });
      history.replaceState(null, '', location.pathname);
      return;
    }
    if (localStorage.getItem('suixinji_draft_open') === '1') {
      const bd = document.getElementById('composerBackdrop');
      if (bd && !bd.classList.contains('open')) {
        openComposer();
      } else {
        setTimeout(() => document.getElementById('composerInput')?.focus(), 60);
      }
    }
  } catch (_) {}
}

(async function init() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
  idb = await openIDB();
  await loadLocalEntries();
  const recDates = getRecordedDates();
  if (recDates.length > 0) magDateStr = recDates[recDates.length - 1];
  if (typeof hydrateGitHubConfigUI === 'function') hydrateGitHubConfigUI();
  renderAll();
  handleQuickLaunchOrRestore();
  setTimeout(fetchTodayWeatherAsync, 120);
  checkWeeklyReminder();
  syncWithServer(false);
  window.addEventListener('online', () => syncWithServer(false));
  window.addEventListener('pageshow', () => handleQuickLaunchOrRestore());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      handleQuickLaunchOrRestore();
      syncWithServer(false);
    }
  });
})();
