const DB_NAME = 'suixinji_local_db';
const DB_VERSION = 2;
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
let followMagLatest = true;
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
let lanUrl = window.location.origin;

function openIDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      for (const store of ['history','drafts']) if (!db.objectStoreNames.contains(store)) db.createObjectStore(store,{keyPath:'id'});
      if (!db.objectStoreNames.contains('entries')) db.createObjectStore('entries', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('media')) db.createObjectStore('media', { keyPath: 'hash' });
    };
    req.onblocked=()=>showToast('请关闭其他随心记窗口，完成本机升级');
    req.onsuccess = () => {
      req.result.onversionchange=()=>req.result.close();
      resolve(req.result);
    };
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
  if (store === 'entries' && value.category === 'journal' && (!value.encrypted || value.content || value.title || value.tags?.length)) {
    throw Error('Blog 内容必须先加密');
  }
  return new Promise((resolve, reject) => {
    const tx = idb.transaction(store==='entries'?['entries','history']:store, 'readwrite');
    const dest=tx.objectStore(store);
    if (store==='entries') {
      const req=dest.get(value.id);
      req.onsuccess=()=>{
        if (canonical(req.result)!==canonical(value)) checkpoint(tx,req.result,'本机更新前');
        dest.put(value);
      };
    } else dest.put(value);
    tx.onabort=()=>reject(tx.error);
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

async function validMediaBlob(hash, blob) {
  if (!blob?.size) return false;
  return hash.length !== 64 || await sha256Hex(await blob.arrayBuffer()) === hash.toLowerCase();
}

async function getMediaObjectURL(hash) {
  const sealed = allEntries.some(e => e.encrypted && e.images?.some(i => i.hash === hash && i.sealed));
  if (sealed) return blogPhotoURL(hash);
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
      if (!await validMediaBlob(hash, blob)) return null;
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
  s = s.replace(/==([^=\n]+?)==/g, '<mark class="md-hl">$1</mark>');
  s = s.replace(/\[c:(orange|red|blue|green|purple|gray)\]([^\n]+?)\[\/c\]/g, '<span class="md-c-$1">$2</span>');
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

  if (/(#笔记|书摘|摘录|架构|方案|流程|方法论|知识点|备忘)/.test(t)) return 'note';
  if (/(#生活|#饮食|早饭|早餐|午饭|午餐|晚饭|晚餐|吃了|火锅|咖啡|奶茶|外卖|散步|运动|旅行)/.test(t)) return 'life';
  return 'idea';
}

function formatBytes(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
}

function showToast(msg, undoFn, actionLabel='撤销') {
  const el = document.getElementById('toast');
  el.innerHTML = '';
  const span = document.createElement('span');
  span.textContent = msg;
  el.appendChild(span);
  if (undoFn) {
    const btn = document.createElement('button');
    btn.textContent = actionLabel;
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
    const session=draftSession;
    const compressed = await compressImageFile(file);
    if (!session || session!==draftSession) return;
    if (compressed && !draftImages.some((x) => x.hash === compressed.hash)) draftImages.push(compressed);
  }
  renderComposerMedia();
  scheduleDraft();
}

function switchView(view) {
  if (view === 'blog' && (typeof blogUnlocked === 'undefined' || !blogUnlocked)) {
    if (typeof requestOpenBlog === 'function') requestOpenBlog();
    return;
  }
  if(view!=='magazine'){++magazineRequest;releaseMagazinePhotos();resetPastCover();document.getElementById('magCollage').replaceChildren()}
  currentView = view;
  document.querySelectorAll('.view-section').forEach((s) => s.classList.remove('active'));
  const sec = document.getElementById('view-' + view);
  if (sec) sec.classList.add('active');
  const vc = document.querySelector('.view-container');
  if (vc) vc.classList.toggle('wide-workbench', view==='desk'||view.startsWith('lifeos-'));
  document.getElementById('segMagazine').classList.toggle('active', view === 'magazine');
  document.getElementById('segStream').classList.toggle('active', view === 'stream');
  document.getElementById('segLibrary').classList.toggle('active', view === 'library');
  document.getElementById('quickClip').hidden = view==='blog' || view==='magazine';

  document.querySelectorAll('.side-nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
  document.getElementById('floatingDock').style.display = (view === 'magazine' || view === 'stream' || view === 'blog' || view === 'library') ? 'flex' : 'none';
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

function getCalInfo(dateStr) {
  if (window.LunarCal && typeof window.LunarCal.getDateInfo === 'function') {
    return window.LunarCal.getDateInfo(dateStr);
  }
  const parts = (dateStr || '').split('-').map(Number);
  const utcMs = Date.UTC(parts[0] || 2000, (parts[1] || 1) - 1, parts[2] || 1);
  const diff = Math.round((utcMs - Date.UTC(2000, 0, 1)) / 86400000);
  const idx = ((54 + diff) % 60 + 60) % 60;
  const dayGz = STEMS[idx % 10] + BRANCHES[idx % 12];
  return {
    dateStr,
    lunarShort: '',
    lunarWithPrefix: '',
    yearGz: '',
    monthGz: '',
    dayGz,
    dayGzLabel: dayGz + '日',
    ganzhiFull: dayGz + '日',
    ganzhiCompact: dayGz,
    solarTerm: '',
    lunarFestival: '',
    solarHoliday: '',
    specialTag: '',
    calLabel: '',
    calLabelType: 'day'
  };
}

function getDayGanzhi(dateStr) {
  return getCalInfo(dateStr).dayGzLabel;
}

function getSolarTermForDate(dateStr) {
  return getCalInfo(dateStr).solarTerm;
}

function getSpecialTagForDate(dateStr) {
  const cal = getCalInfo(dateStr);
  const fest = cal.lunarFestival || cal.solarHoliday || '';
  const term = cal.solarTerm || '';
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
  const override=MAG_STYLE_OVERRIDES[dateStr];
  if(override && (override!=='M1'||imgCount>1))return override;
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
  const count=magazinePhotos(allEntries,magDateStr).today.length;
  if(!count){
    const next=document.querySelector('#magCollage .past-next');
    if(next)next.click();else showToast('给喜欢的照片加 #封面，优先用作封面');
    return;
  }
  const order = count===1?['M2','M3','M4']:['M2','M1','M3','M4'];
  const cur = MAG_STYLE_OVERRIDES[magDateStr];
  const next = order[order.indexOf(cur) + 1] || '';
  MAG_STYLE_OVERRIDES[magDateStr] = next;
  const names = { M2: '全出血封面刊', M1: '1+2 紧贴拼贴', M3: '图文错落画册', M4: '拍立得画廊' };
  renderMagazine();
  showToast(next?'已切换今日版式 · '+names[next]:'已恢复自动选图');
}

// A cover is always paired with its source. Old photos have dates, never a new quote.
let magazineRequest=0;
const memoryCoverByDay=new Map();
function showPastImages(){
  try{return localStorage.getItem('sxj_show_past_images')!=='off'}catch(_){return false}
}
function togglePastImages(enabled){
  try{localStorage.setItem('sxj_show_past_images',enabled?'on':'off')}
  catch(_){showToast('无法保存偏好，请检查本机空间');return}
  ++magazineRequest;
  if(!enabled){resetPastCover();memoryCoverByDay.clear();document.getElementById('magCollage').replaceChildren()}
  if(currentView==='magazine')renderMagazine();
}
function magazinePrivate(e){
  return !isOrdinary(e) || e.privacy==='private' || e.ct || e.iv ||
    /#隐私|#财务|privacy:\s*private/i.test((e.title||'')+' '+(e.content||'')) ||
    e.tags?.some(t=>/^#?(隐私|财务)$/.test(t));
}
function magazinePhotos(entries,day){
  let hasPhotos=false;
  const hidden=new Set(),blocked=new Set(),today=[],earlier=[],seen=new Set(),pinned=new Set();
  for(const e of entries) for(const photo of e.images||[]){
    if(photo.sealed || magazinePrivate(e))hidden.add(photo.hash);
    if(e.clip || e.tags?.includes('不做封面') ||
       /#不做封面/.test(e.content||''))blocked.add(photo.hash);
  }
  for(const e of entries){
    if(!e.images?.length||!isOrdinary(e)||!e.created_at||!Number.isFinite(Date.parse(e.created_at)))continue;
    const date=parseEntryDateStr(e.created_at);
    if(date>day)continue;
    for(const im of e.images||[]){
      if(!im.hash || hidden.has(im.hash))continue;
      if(date===day)hasPhotos=true;
      if(blocked.has(im.hash))continue;
      if(e.tags?.includes('封面') || /#封面(?:\s|$)/.test(e.content||''))pinned.add(im.hash);
      if(date===day)today.push({e,hash:im.hash});
      else if(!seen.has(im.hash)){
        seen.add(im.hash);
        earlier.push({date,hash:im.hash});
      }
    }
  }
  today.sort((a,b)=>entryTimeMs(b.e)-entryTimeMs(a.e));
  return {today,earlier,pinned,hidden,hasPhotos};
}
function coverCaption(entry){
  return (entry.content||'').replace(/#[\u4e00-\u9fa5\w\-/]+/g,'').trim().slice(0,40);
}
// Small on-device samples only. Prefer open skies, foliage, water and gentle gradients.
// Suppress page margins, flat screenshots, heavy text edges and blown-out frames.
function landscapeScore(image){
  const width=image.naturalWidth,height=image.naturalHeight;
  if(Math.min(width,height)<320 || width/height<.52 || width/height>3.6)return null;
  const w=96,h=64,n=w*h,canvas=document.createElement('canvas');
  canvas.width=w;canvas.height=h;
  const ctx=canvas.getContext('2d',{willReadFrequently:true});
  ctx.drawImage(image,0,0,w,h);
  const pixels=ctx.getImageData(0,0,w,h).data;
  let gray=0,flat=0,clipped=0,sky=0,green=0,blue=0,warm=0,edges=0,detail=0,sum=0,sq=0;
  const light=new Float32Array(n);
  for(let i=0;i<n;i++){
    const r=pixels[i*4],g=pixels[i*4+1],b=pixels[i*4+2];
    const l=light[i]=(.299*r+.587*g+.114*b);
    const range=Math.max(r,g,b)-Math.min(r,g,b);
    sum+=l;sq+=l*l;
    if(l>245||l<10)clipped++;
    if(range<10)gray++;
    if(g>r*1.03 && g>b*1.09 && range>16 && l>30)green++;
    if(b>r+14 && g>r+5 && l>50)blue++;
    if(i<n*.45 && b>=r && g>=r-5 && l>128 && l<244)sky++;
    if(i<n*.5 && r>b+26 && g>b+9 && g>r*.65 && l>142)warm++;
    if(i<w || i%w===0)continue;
    const delta=Math.max(Math.abs(l-light[i-1]),Math.abs(l-light[i-w]));
    if(delta<1.2)flat++;
    if(delta>65)edges++;
    if(delta>5 && delta<50)detail++;
  }
  const contrast=Math.sqrt(Math.max(0,sq/n-(sum/n)**2));
  const nature=(sky+green+blue+warm)/n;
  if(gray>.72*n || clipped>.31*n || edges>.13*n || flat>.22*n ||
    detail<.042*n || contrast<18 || detail>.85*n)return null;
  const score=45*Math.min(1,nature/.48)+18*Math.min(1,detail/(n*.35))+
    12*Math.min(1,contrast/52)+8*Math.min(1,width/height/1.35)-
    (42*gray+80*clipped+95*edges+24*flat)/n;
  // A real photo can have muted colours. Reserve scenery thresholds for archive picks.
  return {score,portrait:width<height*.95,scenic:nature>=.18 && score>=42};
}

const coverRatings=new Map();
async function reviewCover(hash,manual){
  if(!manual && coverRatings.has(hash))return coverRatings.get(hash);
  const blob=(await idbGet('media',hash).catch(()=>null))?.blob;
  if(!await validMediaBlob(hash,blob).catch(()=>false))return null;
  const url=URL.createObjectURL(blob);
  try{
    const image=new Image();
    image.src=url;
    await image.decode();
    if(manual)return {score:120,portrait:image.naturalWidth<image.naturalHeight};
    const rating=landscapeScore(image);
    if(coverRatings.size>=120)coverRatings.delete(coverRatings.keys().next().value);
    coverRatings.set(hash,rating);
    return rating;
  }catch(_){return null}
  finally{URL.revokeObjectURL(url)}
}
async function selectCover({today,earlier,pinned,hasPhotos},day,seq,shuffle){
  const items=today.map(({hash,e})=>({hash,date:day,time:entryTimeMs(e)}));
  if(!hasPhotos && !today.length && showPastImages())items.push(...earlier);
  const seen=new Set(),ranked=[];
  const recent=items.sort((a,b)=>b.date.localeCompare(a.date)).filter(({hash,date})=>{
    if(seen.has(hash) || Date.parse(day)-Date.parse(date)>90*86400000)return false;
    seen.add(hash);
    return true;
  });
  // Bound work on phones. Decode one local photo at a time, never request cloud originals.
  if(today.length)recent.sort((a,b)=>Number(pinned.has(b.hash))-Number(pinned.has(a.hash)));
  for(const item of recent.slice(0,24)){
    if(seq!==magazineRequest)return null;
    const pin=pinned.has(item.hash);
    const rating=await reviewCover(item.hash,pin);
    if(!rating || (!today.length && !pin && !rating.scenic))continue;
    ranked.push({...item,...rating,pin});
  }
  if(seq!==magazineRequest || !ranked.length)return null;
  ranked.sort((a,b)=>b.date.localeCompare(a.date) || Number(b.pin)-Number(a.pin) ||
    (b.time||0)-(a.time||0) || b.score-a.score);
  let previous=memoryCoverByDay.get(day);
  const key='sxj_mag_cover';
  let saved;
  try{saved=JSON.parse(localStorage.getItem(key))}catch(_){}
  if(!previous && saved?.day===day && saved.manual)previous=saved;
  const index=ranked.findIndex(photo=>photo.hash===previous?.choice);
  const keep=index>=0 && (shuffle || previous.best===ranked[0].hash);
  // Rotate archive covers on reopening, never on background refresh.
  const rotate=!today.length && !keep && ranked.length>1 && ranked[0].hash===saved?.choice;
  const chosen=ranked[keep?(index+Number(shuffle))%ranked.length:Number(rotate)];
  const same=chosen.hash===currentPastHash && pastCoverURL;
  const blob=same?null:(await idbGet('media',chosen.hash).catch(()=>null))?.blob;
  if(seq!==magazineRequest || (!same && !blob?.size))return null;
  const state={day,choice:chosen.hash,best:ranked[0].hash,manual:!!(shuffle || (keep && previous.manual))};
  memoryCoverByDay.set(day,state);
  if(followMagLatest)try{localStorage.setItem(key,JSON.stringify(state))}catch(_){}
  return {...chosen,url:same || URL.createObjectURL(blob),canChange:ranked.length>1};
}
let pastCoverURL='',currentPastHash='';
function resetPastCover(){
  if(pastCoverURL)URL.revokeObjectURL(pastCoverURL);
  pastCoverURL='';currentPastHash='';
}
function drawPastCover(container,photo){
  pastCoverURL=photo.url;currentPastHash=photo.hash;
  container.innerHTML=`
    <div class="past-cover ${photo.portrait?'portrait-cover':''}">
      <button class="past-open" type="button" aria-label="放大封面照片"><img alt=""></button>
      <div class="past-info"><span>影像记录　${photo.date.replaceAll('-','.')}</span>
      ${photo.canChange?'<button class="past-next" type="button">换一张 ↻</button>':''}</div>
    </div>`;
  container.querySelector('img').src=photo.url;
  container.querySelector('.past-open').onclick=()=>openLightbox(photo.url);
  const next=container.querySelector('.past-next');
  if(next)next.onclick=()=>renderMagazine(true);
}

async function renderMagazine(shuffle=false) {
  const seq=++magazineRequest;
  const todayStr = toLocalDateStr(new Date());
  const recDates = getRecordedDates();
  const latest=recDates.filter(date=>date<=todayStr).pop();
  if(followMagLatest && latest>magDateStr)magDateStr=latest;
  const day=magDateStr;
  const d = new Date(day + 'T12:00:00');
  const prevDate = [...recDates].reverse().find((x) => x < magDateStr);
  const nextDate = recDates.find((x) => x > magDateStr);

  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const cal = getCalInfo(magDateStr);
  document.getElementById('magDateTitle').textContent = `${mm}.${dd}`;
  document.getElementById('magDateSub').textContent = `${SHORT_WEEKS[d.getDay()]}${magDateStr === todayStr ? '·今' : ''}`;
  const lunarEl = document.getElementById('magLunar');
  const lunarSepEl = document.getElementById('magLunarSep');
  if (lunarEl) {
    lunarEl.textContent = cal.lunarWithPrefix || '';
    lunarEl.style.display = cal.lunarWithPrefix ? 'inline' : 'none';
  }
  if (lunarSepEl) lunarSepEl.style.display = cal.lunarWithPrefix ? 'inline' : 'none';
  const gzEl = document.getElementById('magGanzhi');
  if (gzEl) gzEl.textContent = cal.ganzhiFull;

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
  // Do not leave yesterday's cover next to today's date while the photo loads.
  if(collageEl.dataset.day!==day){
    collageEl.replaceChildren();
    document.getElementById('magTimeline').replaceChildren();
    document.getElementById('magFooter').replaceChildren();
    collageEl.dataset.day=day;
  }
  const pool=magazinePhotos(allEntries,day);
  const {today}=pool;
  if(currentPastHash && !(pool.hasPhotos?today:pool.earlier).some(p=>p.hash===currentPastHash)){
    resetPastCover();
    collageEl.replaceChildren();
  }
  const stamp=document.getElementById('issueDate');
  stamp.dateTime=day;
  stamp.textContent=day.replaceAll('-','.');
  renderMagazineNotes(dayEntries,pool.hidden);
  const manual=!!MAG_STYLE_OVERRIDES[day];
  const past=manual?null:await selectCover(pool,day,seq,shuffle);
  if(seq!==magazineRequest){if(past && past.url!==pastCoverURL)URL.revokeObjectURL(past.url);return}
  if(past?.url!==pastCoverURL)resetPastCover();
  collageEl.replaceChildren();
  if(past)drawPastCover(collageEl,past);
  if(!manual)return;
  const dayPhotos=[];
  for(const {e,hash} of today){
    const url=await getMediaObjectURL(hash).catch(()=>null);
    if(seq!==magazineRequest)return;
    if(url)dayPhotos.push({url,entry:e,time:formatHHMM(e.created_at),caption:coverCaption(e).slice(0,26)||'光影瞬间'});
    if(dayPhotos.length===3)break;
  }
  const style=pickMagStyleForDate(day,dayPhotos.length);
  const leadQuote=dayPhotos.length?coverCaption(dayPhotos[0].entry):'';
  const issueLabel = `ISSUE · ${mm}.${dd}${cal.lunarShort ? ' · ' + cal.lunarShort : ''} · ${cal.ganzhiFull}${specialTag ? ' · ' + specialTag : ''}`;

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
      const e0 = p0.entry;
      collageEl.innerHTML = `
        <div class="mag-m3-wrap">
          <div class="mag-m3-row">
            <div class="mag-photo-tile" onclick="openLightbox('${p0.url}')"><img src="${p0.url}" alt="" /></div>
            <div class="mag-m3-quote-card">
              <div style="font-size:10.5px;color:var(--ink-3);">${e0 ? formatHHMM(e0.created_at) + ' · ' + escapeHTML(CATS[normalizeCat(e0.category)].label) : ''}</div>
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

}
const magazineURLs=new Set();
function renderPhotoStrip(article,photos){
  const strip=document.createElement('div');
  strip.className='mag-photo-strip';
  article.append(strip);
  photos.forEach(({hash},i)=>{
    const btn=document.createElement('button');
    btn.type='button';
    strip.append(btn);
    async function load(){
      btn.disabled=true;
      btn.textContent='读取中';
      const blob=(await idbGet('media',hash).catch(()=>null))?.blob;
      if(!btn.isConnected)return;
      const retry=()=>{
        btn.disabled=false;
        btn.textContent='重试载图';
        btn.setAttribute('aria-label','第 '+(i+1)+' 张图片未载入，点按重试同步');
        btn.onclick=async event=>{
          event.stopPropagation();
          btn.disabled=true;
          btn.textContent='核对中';
          try{await syncWithServer(true)}finally{if(btn.isConnected)load()}
        };
      };
      if(!await validMediaBlob(hash,blob).catch(()=>false))return retry();
      if(!btn.isConnected)return;
      const url=URL.createObjectURL(blob);
      magazineURLs.add(url);
      const img=new Image();
      img.alt='';
      img.loading='lazy';
      img.decoding='async';
      img.onerror=retry;
      img.src=url;
      btn.replaceChildren(img);
      btn.setAttribute('aria-label','放大第 '+(i+1)+' 张配图');
      btn.disabled=false;
      btn.onclick=event=>{event.stopPropagation();openLightbox(url)};
    }
    load();
  });
}
function releaseMagazinePhotos(){
  for(const url of magazineURLs)URL.revokeObjectURL(url);
  magazineURLs.clear();
}
function renderMagazineNotes(dayEntries,hidden){
  releaseMagazinePhotos();
  const photos=dayEntries.map(e=>(e.images||[]).filter(p=>p.hash && !hidden.has(p.hash)));
  const count=photos.reduce((n,list)=>n+list.length,0);
  const tlEl = document.getElementById('magTimeline');
  if (dayEntries.length === 0) {
    tlEl.innerHTML = `<div class="empty-state">这一天还没有记录。</div>`;
    document.getElementById('magFooter').innerHTML = '';
    return;
  }

  tlEl.innerHTML = `<div class="mag-section-divider"><span>手记</span><span>${dayEntries.length} 条记录</span></div>` + dayEntries.map((e,i) => {
    const c = CATS[normalizeCat(e.category)];
    const long = isLongText(e.content);
    const titleHtml = (e.conflict_of ? '<div class="cat-micro">冲突副本</div>' : '') + (e.title ? `<div class="card-entry-title">${escapeHTML(e.title)}</div>` : '');
    return `
      <article class="mag-entry" style="cursor:pointer" onclick="openReader('${e.id}')">
        <span class="mag-entry-dot" style="background:${c.color}"></span>
        <div class="mag-entry-meta">
          <div class="mag-entry-left">
            <span class="entry-time">${formatHHMM(e.created_at)}</span>
            ${photos[i].length?'<span class="mag-images">'+photos[i].length+' 图</span>':''}
            <span class="cat-micro"><span class="cat-dot" style="background:${c.color}"></span>${c.label}${taskBadgeHTML(e)}</span>
          </div>
          <button class="mag-more" aria-haspopup="dialog" aria-label="更多笔记操作" onclick="event.stopPropagation();openMagazineActions('${e.id}')">•••</button>
          <div class="card-actions" onclick="event.stopPropagation()">
            <button onclick="openComposer({ editId: '${e.id}' })">编辑</button>
            <button onclick="openRecovery('history',false,'${e.id}')">历史</button>
            <button onclick="deleteEntry('${e.id}')">删除</button>
          </div>
        </div>
        ${titleHtml}
        <div class="mag-entry-text ${long ? 'clamped' : ''}">${renderRichText(e.content)}</div>
        ${long ? `<div class="card-expand-row"><button class="expand-btn" onclick="event.stopPropagation(); openReader('${e.id}')">展开</button><span class="char-hint">${(e.content || '').length} 字</span></div>` : ''}
      </article>
    `;
  }).join('');

  tlEl.querySelectorAll('.mag-entry').forEach((article,i)=>{
    if(photos[i].length)renderPhotoStrip(article,photos[i]);
  });
  const wordCount = dayEntries.reduce((acc, e) => acc + (e.content || '').length, 0);
  document.getElementById('magFooter').innerHTML = `
    <span>当日 ${dayEntries.length} 条记录 · ${wordCount} 字</span>
    <span>${count ? count + ' 张配图' : ''}</span>
  `;
}

function openMagazineActions(id) {
  const dialog=document.getElementById('magActions');
  const original=allEntries.find(e=>e.id===id);
  if(!original || original.deleted_at || original.encrypted)return;
  dialog.returnValue='';
  dialog.onclose=()=>{
    const action=dialog.returnValue;
    if(!action)return;
    const current=allEntries.find(e=>e.id===id);
    if(!current || current.deleted_at || canonical(current)!==canonical(original))
      return showToast('这篇记录已有变化，请重新打开');
    if(action==='edit')openComposer({editId:id});
    if(action==='history')openRecovery('history',false,id);
    if(action==='private')moveEntryToPrivate(id);
    if(action==='trash')deleteEntry(id);
  };
  dialog.showModal();
}
function shiftMagDay(delta) {
  const recDates = getRecordedDates();
  if (!recDates.length) return;
  if (delta < 0) {
    const prev = [...recDates].reverse().find((x) => x < magDateStr);
    if (prev) { followMagLatest=false; magDateStr = prev; renderMagazine(); }
  } else {
    const next = recDates.find((x) => x > magDateStr);
    if (next) { followMagLatest=false; magDateStr = next; renderMagazine(); }
  }
}
function jumpMagToday() { followMagLatest=true; magDateStr = toLocalDateStr(new Date()); renderMagazine(); }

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
    const cal = getCalInfo(day);
    const calMeta = [cal.lunarWithPrefix, cal.ganzhiFull, getSpecialTagForDate(day)].filter(Boolean).join(' · ');
    const label = `<span>${d.getMonth() + 1}月${d.getDate()}日${day === todayStr ? ' · 今天' : ' · ' + WEEKDAYS[d.getDay()]}</span>${calMeta ? `<span class="day-lunar-meta">${escapeHTML(calMeta)}</span>` : ''}`;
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
      card.onclick = () => openReader(e.id);
      const singleThumbHtml = imgs.length === 1 ? `<img class="card-thumb" data-hash="${imgs[0].hash}" alt="" onclick="event.stopPropagation()" />` : '';
      const multiImgsHtml = imgs.length > 1 ? `<div class="card-multi-imgs" onclick="event.stopPropagation()">${imgs.map((im) => `<img data-hash="${im.hash}" alt="" />`).join('')}</div>` : '';
      const titleHtml = (e.conflict_of ? '<div class="cat-micro">冲突副本</div>' : '') + (e.title ? `<div class="card-entry-title">${escapeHTML(e.title)}</div>` : '');
      card.innerHTML = `
        <div class="card-top">
          <div class="card-meta-left">
            <span>${formatHHMM(e.created_at)}</span>
            <span class="cat-micro"><span class="cat-dot" style="background:${c.color}"></span>${c.label}${taskBadgeHTML(e)}</span>
          </div>
          <div class="card-actions" onclick="event.stopPropagation()">
            <button onclick="openComposer({ editId: '${e.id}' })">编辑</button>
            <button onclick="openRecovery('history',false,'${e.id}')">历史</button>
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
  const monthSubEl = document.getElementById('calMonthSub');
  if (monthSubEl) {
    monthSubEl.textContent = (window.LunarCal && typeof window.LunarCal.getMonthGanzhiSummary === 'function')
      ? window.LunarCal.getMonthGanzhiSummary(calYear, calMonth + 1)
      : '';
  }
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

  const almanacEl = document.getElementById('calAlmanacBar');
  if (almanacEl) {
    const td = new Date();
    const tCal = getCalInfo(todayStr);
    const tTag = getSpecialTagForDate(todayStr);
    almanacEl.innerHTML = `
      <div class="cal-almanac-main">
        <span class="cal-almanac-badge">今日</span>
        <span class="cal-almanac-solar">${td.getFullYear()}年${td.getMonth() + 1}月${td.getDate()}日 ${WEEKDAYS[td.getDay()]}</span>
        ${tCal.lunarWithPrefix ? `<span class="cal-almanac-lunar">${escapeHTML(tCal.lunarWithPrefix)}</span>` : ''}
      </div>
      <div class="cal-almanac-gz">
        <span>${escapeHTML(tCal.ganzhiFull)}</span>
        ${tTag ? `<span class="cal-almanac-tag">${escapeHTML(tTag)}</span>` : ''}
      </div>
    `;
    almanacEl.onclick = () => { followMagLatest = true; magDateStr = todayStr; switchView('magazine'); };
  }

  const grid = document.getElementById('calGrid');
  grid.innerHTML = '';

  const prevYear = calMonth === 0 ? calYear - 1 : calYear;
  const prevMonthNum = calMonth === 0 ? 12 : calMonth;
  for (let i = startDow - 1; i >= 0; i--) {
    const pDay = prevMonthDays - i;
    const pDayStr = `${prevYear}-${String(prevMonthNum).padStart(2, '0')}-${String(pDay).padStart(2, '0')}`;
    const pCal = getCalInfo(pDayStr);
    const cell = document.createElement('div');
    cell.className = 'cal-cell other-month';
    const num = document.createElement('span');
    num.className = 'cal-num';
    num.textContent = pDay;
    cell.appendChild(num);
    if (pCal.calLabel) {
      const lun = document.createElement('span');
      lun.className = 'cal-lunar';
      lun.textContent = pCal.calLabel;
      cell.appendChild(lun);
    }
    grid.appendChild(cell);
  }

  for (let day = 1; day <= daysInMonth; day++) {
    const dayStr = `${calYear}-${String(calMonth + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    const info = byDay.get(dayStr);
    const cal = getCalInfo(dayStr);
    const dayTag = getSpecialTagForDate(dayStr);
    const cell = document.createElement('div');
    cell.className = 'cal-cell' + (dayStr === todayStr ? ' today' : '');
    cell.title = [dayStr, cal.lunarWithPrefix, cal.ganzhiFull, dayTag].filter(Boolean).join(' · ');
    cell.onclick = () => { followMagLatest=false; magDateStr = dayStr; switchView('magazine'); };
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
    if (cal.calLabel) {
      const lun = document.createElement('span');
      lun.className = 'cal-lunar' + (cal.calLabelType ? ' ' + cal.calLabelType : '');
      lun.textContent = cal.calLabel;
      cell.appendChild(lun);
    }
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
  const matches=findNotes(q);
  box.replaceChildren(...matches.slice(0,40).map(resultCard));
  if (!matches.length)box.textContent='未找到匹配的笔记';
  if(matches.length>40){
    const more=document.createElement('button');
    more.className='pill-btn';more.textContent='在目录中查看全部 '+matches.length+' 篇';
    more.onclick=()=>{switchView('library');clearShelf();sx('shelfQuery').value=q;resetShelf()};
    box.append(more);
  }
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
  document.getElementById('pastImagesToggle').checked=showPastImages();
  renderSettingsCategories();
  loadArchiveStatus();
  const textBytes = new Blob([JSON.stringify(allEntries)]).size;
  const allMedia = await idbGetAll('media');
  const mediaBytes = allMedia.reduce((acc, m) => acc + (m.blob ? m.blob.size : 0), 0);
  const total = textBytes + mediaBytes;
  showStorageBudget(total);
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
  if(currentView==='desk'&&typeof Desk!=='undefined')Desk.render();
  renderSidebarTags();
  renderStreamFilterTabs();
  if (typeof updateBlogStatusUI === 'function') updateBlogStatusUI();
  if (currentView === 'magazine') renderMagazine();
  else if (currentView === 'stream') renderStream();
  else if (currentView === 'library') refreshShelf();
  else if (currentView === 'calendar') {renderCalendar();renderSearchResults()}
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
    .replace(/\[c:[a-z]+\](.*?)\[\/c\]/g, '$1')
    .replace(/==(.*?)==/g, '$1')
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
  if (!raw || !canReadNote(raw)) return;
  const decrypted = (raw.encrypted && typeof getBlogDecryptedEntry === 'function') ? getBlogDecryptedEntry(raw) : raw;
  const cleanTitle = (newTitle || '').trim();
  const nowIso = new Date().toISOString();
  let updated = { ...decrypted, title: cleanTitle, updated_at: nowIso };
  if (normalizeCat(updated.category) === 'journal' && typeof blogUnlocked !== 'undefined' && blogUnlocked && typeof encryptJournalEntryForSave === 'function') {
    updated = await encryptJournalEntryForSave(updated);
  }
  await guardedEdit(raw, updated);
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

const readerState = {
  id: null, editing: false, openedDirectEdit: false,
  cat: 'idea', images: [], tags: [], suggestedTags: [],
  activeExploreTag: null, addingTag: false,
  origTitle: '', origContent: '', origCat: 'idea', origTagsKey: ''
};

const SMART_TAG_RULES = [
  { tag: 'AI与工具', re: /(ai|llm|gpt|claude|gemini|agent|提示词|prompt|大模型|自动化|代码|效率工具|插件|工作流)/i },
  { tag: '商业', re: /(商业|变现|流量|获客|定价|溢价|转化|复购|商业模式|品牌|营销|供应链|b2b|客户|成交)/i },
  { tag: '认知与人性', re: /(人性|认知|心理|底层逻辑|偏见|本质|思维|规律|焦虑|欲望|安全感|情绪价值|习惯)/i },
  { tag: '心理学', re: /(依恋|童年|潜意识|抑郁|创伤|原生家庭|防御机制|共情|自恋|心理咨询|投射)/i },
  { tag: '投资观察', re: /(投资|股票|a股|美股|基金|估值|周期|复利|资产|现金流|仓位|回撤|宏观|利率|财经)/i },
  { tag: '选题', re: /(选题|脚本|爆款|口播|短视频|小红书|抖音|公众号|涨粉|标题党|钩子|完播率|分镜)/i },
  { tag: '写作与表达', re: /(写作|文章|表达|叙事|结构|金句|文案|演讲|逻辑|输出|创作)/i },
  { tag: '产品设计', re: /(产品|交互|体验|设计|界面|需求|mvp|用户|功能|排版|极简)/i },
  { tag: '方法论', re: /(方法论|框架|模型|原则|拆解|步骤|清单|系统|复盘|流程)/i },
  { tag: '自我成长', re: /(成长|自律|目标|习惯|行动|坚持|突破|改变|人生|长期主义|复盘|反思)/i },
  { tag: '情绪觉察', re: /(情绪|开心|难过|崩溃|疲惫|平静|孤独|释怀|愧疚|压力|内耗|疗愈)/i },
  { tag: '人际关系', re: /(朋友|家人|父母|伴侣|社交|沟通|边界|信任|关系|同事|合作)/i },
  { tag: '书影金句', re: /(书|阅读|电影|导演|剧|小说|台词|摘录|作者|文学|纪录片)/i },
  { tag: '健康与睡眠', re: /(睡眠|失眠|跑步|运动|健身|饮食|早睡|精力|体检|散步|冥想|疲劳)/i },
  { tag: '生活', re: /(咖啡|美食|做饭|天气|周末|散步|旅行|家|逛街|日常|朋友聚餐)/i },
  { tag: '财务与消费', re: /(消费|省钱|买|预算|性价比|羽绒服|冲动|订阅|房租|账单|理财)/i },
  { tag: '游戏与脑洞', re: /(游戏|脑洞|科幻|世界观|设定|机制|金铲铲|dota|独立游戏|玩法)/i },
  { tag: '梦境', re: /(做梦|梦境|梦见|噩梦|醒来)/i }
];

function normalizeTagName(raw) {
  return String(raw || '').replace(/^#+/, '').replace(/[\s#]+/g, '').trim().slice(0, 20);
}

function mergeEntryTags(listA, listB) {
  const out = [];
  const seen = new Set();
  for (const raw of [...(listA || []), ...(listB || [])]) {
    const t = normalizeTagName(raw);
    if (t && !seen.has(t)) { seen.add(t); out.push(t); }
  }
  return out;
}

function getDiscoverableEntriesFor(currentEntry) {
  const isJournal = currentEntry && (normalizeCat(currentEntry.category) === 'journal' || currentEntry.encrypted);
  return allEntries.filter((e) => {
    if (!e || e.deleted_at || e.category === '__meta__') return false;
    if (isJournal && !e.encrypted && normalizeCat(e.category) !== 'journal') return false;
    if (e.encrypted) return isJournal && typeof blogUnlocked !== 'undefined' && blogUnlocked;
    if (normalizeCat(e.category) === 'journal') return isJournal && typeof blogUnlocked !== 'undefined' && blogUnlocked;
    return true;
  }).map((e) => (e.encrypted && typeof getBlogDecryptedEntry === 'function') ? getBlogDecryptedEntry(e) : e);
}

function getTagFrequencyMap(currentEntry) {
  const counts = new Map();
  for (const e of getDiscoverableEntriesFor(currentEntry)) {
    const tags = mergeEntryTags(e.tags, extractTags(e.content));
    for (const t of tags) counts.set(t, (counts.get(t) || 0) + 1);
  }
  return counts;
}

function suggestSmartTagsForEntry(title, content, existingTags, currentEntry) {
  const have = new Set((existingTags || []).map(normalizeTagName));
  const fullText = `${title || ''}\n${content || ''}`;
  const lower = fullText.toLowerCase();
  const scored = new Map();

  // 1) Prioritize matching user's existing tag library so notes interconnect
  const freqMap = getTagFrequencyMap(currentEntry);
  for (const [tag, freq] of freqMap.entries()) {
    if (have.has(tag) || tag.length < 2) continue;
    if (lower.includes(tag.toLowerCase())) {
      scored.set(tag, (scored.get(tag) || 0) + 10 + Math.min(freq, 8));
    }
  }

  // 2) Match curated semantic concept rules
  for (const rule of SMART_TAG_RULES) {
    if (have.has(rule.tag)) continue;
    const matches = fullText.match(new RegExp(rule.re.source, 'gi'));
    if (matches && matches.length) {
      const bonus = freqMap.has(rule.tag) ? 4 : 0;
      scored.set(rule.tag, (scored.get(rule.tag) || 0) + matches.length * 3 + bonus);
    }
  }

  // 3) Extract emphasized terms (**bold** or short headings) if few matches
  if (scored.size < 3) {
    const emphRe = /(?:\*\*([\u4e00-\u9fa5A-Za-z0-9]{2,8})\*\*|^#{1,2}\s+([\u4e00-\u9fa5A-Za-z0-9]{2,8})$)/gm;
    let m;
    while ((m = emphRe.exec(fullText)) !== null) {
      const cand = normalizeTagName(m[1] || m[2]);
      if (cand && cand.length >= 2 && cand.length <= 8 && !have.has(cand) && !/^(第一|第二|第三|一|二|三|总结|背景|原因)$/.test(cand)) {
        scored.set(cand, (scored.get(cand) || 0) + 2);
      }
    }
  }

  return Array.from(scored.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([t]) => t);
}

function buildReaderTagSectionHTML(entry, isEditing) {
  const tags = isEditing ? readerState.tags : mergeEntryTags(entry.tags, extractTags(entry.content));
  const freqMap = getTagFrequencyMap(entry);
  const pillsHtml = tags.map((t) => {
    const cnt = freqMap.get(t) || 0;
    const isActive = !isEditing && readerState.activeExploreTag === t;
    const countBadge = (!isEditing && cnt > 1) ? `<span class="reader-tag-cnt">${cnt}</span>` : '';
    const clickAttr = isEditing ? '' : `onclick="toggleReaderExploreTag('${escapeHTML(t)}')"`;
    const rmBtn = `<button type="button" class="reader-tag-rm" title="移除标签" onclick="event.stopPropagation(); removeReaderTag('${escapeHTML(t)}')">×</button>`;
    return `<span class="reader-tag-pill ${isActive ? 'active' : ''}" ${clickAttr}>#${escapeHTML(t)}${countBadge}${rmBtn}</span>`;
  }).join('');

  const inputRowHtml = readerState.addingTag ? `
    <div class="reader-tag-input-wrap">
      <input type="text" id="readerNewTagInput" class="reader-tag-input" maxlength="20" placeholder="输入标签，回车添加" onkeydown="if(event.key==='Enter'){event.preventDefault();commitReaderNewTag();}else if(event.key==='Escape'){event.stopPropagation();closeReaderTagInput();}" />
      <button type="button" class="pill-btn" style="padding:4px 12px;font-size:12px;" onclick="commitReaderNewTag()">添加</button>
      <button type="button" class="reader-tag-action" onclick="closeReaderTagInput()">取消</button>
    </div>
  ` : '';

  const sugHtml = (readerState.suggestedTags && readerState.suggestedTags.length) ? `
    <div class="reader-tag-sug-box">
      <span class="reader-tag-sug-label">✦ 智能建议：</span>
      ${readerState.suggestedTags.map((t) => `<button type="button" class="reader-tag-sug-chip" onclick="acceptSuggestedTag('${escapeHTML(t)}')">+ #${escapeHTML(t)}</button>`).join('')}
      <button type="button" class="reader-tag-sug-all" onclick="acceptAllSuggestedTags()">全部采纳</button>
    </div>
  ` : '';

  let explorerHtml = '';
  if (!isEditing && readerState.activeExploreTag) {
    const targetTag = readerState.activeExploreTag;
    const linked = getDiscoverableEntriesFor(entry).filter((other) =>
      other.id !== entry.id && mergeEntryTags(other.tags, extractTags(other.content)).includes(targetTag)
    );
    const listHtml = linked.length
      ? `<div class="reader-rel-list">${linked.slice(0, 8).map((o) => {
          const tInfo = smartExtractTitle(o);
          const snippet = stripMarkdownMarkers(o.content || '').slice(0, 48);
          return `<div class="reader-rel-item" onclick="openReader('${o.id}')"><div class="reader-rel-title">${escapeHTML(tInfo.title)}</div><div class="reader-rel-meta"><span>${parseEntryDateStr(o.created_at)}</span><span>${escapeHTML(snippet)}${snippet.length >= 48 ? '…' : ''}</span></div></div>`;
        }).join('')}</div>`
      : `<div style="font-size:12.5px;color:var(--ink-3);padding:4px 0;">目前仅本篇带有 #${escapeHTML(targetTag)}，以后给其他记录打上同标签会自动建立连接。</div>`;
    explorerHtml = `
      <div class="reader-tag-explorer">
        <div class="reader-tag-exp-head">
          <span>#${escapeHTML(targetTag)} · 关联探索（${linked.length} 篇）</span>
          <div style="display:flex;gap:10px;">
            <button type="button" onclick="closeReader(); filterByTag('${escapeHTML(targetTag)}')">流式查看全部 ›</button>
            <button type="button" style="color:var(--ink-3);" onclick="toggleReaderExploreTag('${escapeHTML(targetTag)}')">收起</button>
          </div>
        </div>
        ${listHtml}
      </div>
    `;
  }

  return `
    <div class="reader-tag-section" id="readerTagSection">
      <div class="reader-tag-row">
        ${pillsHtml}
        <button type="button" class="reader-tag-action" onclick="openReaderTagInput()">+ 标签</button>
        <button type="button" class="reader-tag-action ai" onclick="runSmartTaggingForReader()">✦ 智能打标</button>
      </div>
      ${inputRowHtml}
      ${sugHtml}
      ${explorerHtml}
    </div>
  `;
}

function buildReaderRelatedNotesHTML(entry) {
  const myTags = mergeEntryTags(entry.tags, extractTags(entry.content));
  if (!myTags.length) return '';
  const mySet = new Set(myTags);
  const scored = [];
  for (const other of getDiscoverableEntriesFor(entry)) {
    if (other.id === entry.id) continue;
    const oTags = mergeEntryTags(other.tags, extractTags(other.content));
    const shared = oTags.filter((t) => mySet.has(t));
    if (shared.length > 0) scored.push({ entry: other, shared });
  }
  if (!scored.length) return '';
  scored.sort((a, b) => b.shared.length - a.shared.length || entryTimeMs(b.entry) - entryTimeMs(a.entry));
  const top = scored.slice(0, 5);
  return `
    <div class="reader-related-section">
      <div class="reader-related-head">
        <span>相关连接 · 通过共同标签发现</span>
        <span style="font-weight:400;color:var(--ink-3);">${scored.length} 篇关联</span>
      </div>
      <div class="reader-rel-list">
        ${top.map(({ entry: o, shared }) => {
          const tInfo = smartExtractTitle(o);
          return `<div class="reader-rel-item" onclick="openReader('${o.id}')"><div class="reader-rel-title">${escapeHTML(tInfo.title)}</div><div class="reader-rel-meta"><span>${parseEntryDateStr(o.created_at)}</span><span>${shared.map((t) => '#' + escapeHTML(t)).join(' ')}</span></div></div>`;
        }).join('')}
      </div>
    </div>
  `;
}

function rerenderReaderTagSection() {
  if(readerState.editing) scheduleDraft();
  const sec = document.getElementById('readerTagSection');
  if (!sec || !readerState.id) return;
  const raw = allEntries.find((x) => x.id === readerState.id);
  if (!raw) return;
  const e = (raw.encrypted && typeof getBlogDecryptedEntry === 'function') ? getBlogDecryptedEntry(raw) : raw;
  sec.outerHTML = buildReaderTagSectionHTML(e, readerState.editing);
  if (readerState.addingTag) {
    setTimeout(() => document.getElementById('readerNewTagInput')?.focus(), 20);
  }
}

async function persistReaderTagsImmediate(nextTags) {
  const raw = allEntries.find((x) => x.id === readerState.id);
  if (!raw || !canReadNote(raw)) return;
  const base = (raw.encrypted && typeof getBlogDecryptedEntry === 'function') ? getBlogDecryptedEntry(raw) : raw;
  const nowIso = new Date().toISOString();
  let updated = { ...base, tags: nextTags, updated_at: nowIso };
  if (normalizeCat(updated.category) === 'journal' && typeof blogUnlocked !== 'undefined' && blogUnlocked && typeof encryptJournalEntryForSave === 'function') {
    updated = await encryptJournalEntryForSave(updated);
  }
  await guardedEdit(raw, updated);
  await loadLocalEntries();
  renderAll();
  syncWithServer(false);
}

function openReaderTagInput() {
  readerState.addingTag = true;
  rerenderReaderTagSection();
}

function closeReaderTagInput() {
  readerState.addingTag = false;
  rerenderReaderTagSection();
}

async function commitReaderNewTag() {
  const inp = document.getElementById('readerNewTagInput');
  const tag = normalizeTagName(inp?.value || '');
  if (!tag) { closeReaderTagInput(); return; }
  readerState.addingTag = false;
  readerState.suggestedTags = readerState.suggestedTags.filter((x) => x !== tag);
  if (readerState.editing) {
    readerState.tags = mergeEntryTags(readerState.tags, [tag]);
    rerenderReaderTagSection();
  } else {
    const raw = allEntries.find((x) => x.id === readerState.id);
    if (!raw) return;
    const e = (raw.encrypted && typeof getBlogDecryptedEntry === 'function') ? getBlogDecryptedEntry(raw) : raw;
    const nextTags = mergeEntryTags(e.tags, [...extractTags(e.content), tag]);
    await persistReaderTagsImmediate(nextTags);
    showToast('已添加标签 #' + tag);
    await openReader(readerState.id, { editMode: false });
  }
}

async function removeReaderTag(tag) {
  if (readerState.activeExploreTag === tag) readerState.activeExploreTag = null;
  if (readerState.editing) {
    readerState.tags = readerState.tags.filter((x) => x !== tag);
    rerenderReaderTagSection();
  } else {
    const raw = allEntries.find((x) => x.id === readerState.id);
    if (!raw) return;
    const e = (raw.encrypted && typeof getBlogDecryptedEntry === 'function') ? getBlogDecryptedEntry(raw) : raw;
    const nextTags = mergeEntryTags(e.tags, extractTags(e.content)).filter((x) => x !== tag);
    await persistReaderTagsImmediate(nextTags);
    showToast('已移除标签 #' + tag);
    await openReader(readerState.id, { editMode: false });
  }
}

function runSmartTaggingForReader() {
  const raw = allEntries.find((x) => x.id === readerState.id);
  if (!raw) return;
  const e = (raw.encrypted && typeof getBlogDecryptedEntry === 'function') ? getBlogDecryptedEntry(raw) : raw;
  const title = readerState.editing ? (document.getElementById('readerEditTitle')?.value || '') : (e.title || '');
  const content = readerState.editing ? (document.getElementById('readerEditBody')?.value || '') : (e.content || '');
  const currentTags = readerState.editing ? readerState.tags : mergeEntryTags(e.tags, extractTags(e.content));
  const suggestions = suggestSmartTagsForEntry(title, content, currentTags, e);
  if (!suggestions.length) {
    showToast('当前标签已很完整，也可以点击「+ 标签」自定义');
    return;
  }
  readerState.suggestedTags = suggestions;
  rerenderReaderTagSection();
}

async function acceptSuggestedTag(tag) {
  readerState.suggestedTags = readerState.suggestedTags.filter((x) => x !== tag);
  if (readerState.editing) {
    readerState.tags = mergeEntryTags(readerState.tags, [tag]);
    rerenderReaderTagSection();
  } else {
    const raw = allEntries.find((x) => x.id === readerState.id);
    if (!raw) return;
    const e = (raw.encrypted && typeof getBlogDecryptedEntry === 'function') ? getBlogDecryptedEntry(raw) : raw;
    const nextTags = mergeEntryTags(e.tags, [...extractTags(e.content), tag]);
    await persistReaderTagsImmediate(nextTags);
    showToast('已打标 #' + tag);
    await openReader(readerState.id, { editMode: false });
  }
}

async function acceptAllSuggestedTags() {
  const toAdd = [...readerState.suggestedTags];
  readerState.suggestedTags = [];
  if (!toAdd.length) return;
  if (readerState.editing) {
    readerState.tags = mergeEntryTags(readerState.tags, toAdd);
    rerenderReaderTagSection();
  } else {
    const raw = allEntries.find((x) => x.id === readerState.id);
    if (!raw) return;
    const e = (raw.encrypted && typeof getBlogDecryptedEntry === 'function') ? getBlogDecryptedEntry(raw) : raw;
    const nextTags = mergeEntryTags(e.tags, [...extractTags(e.content), ...toAdd]);
    await persistReaderTagsImmediate(nextTags);
    showToast(`已采纳 ${toAdd.length} 个标签`);
    await openReader(readerState.id, { editMode: false });
  }
}

function toggleReaderExploreTag(tag) {
  readerState.activeExploreTag = (readerState.activeExploreTag === tag) ? null : tag;
  rerenderReaderTagSection();
}

function toggleReaderColorDrawer() {
  const drawer = document.getElementById('readerColorDrawer');
  const btn = document.getElementById('readerColorBtn');
  if (!drawer) return;
  const open = drawer.style.display === 'none';
  drawer.style.display = open ? 'block' : 'none';
  if (btn) btn.classList.toggle('active', open);
}

function applyReaderColor(colorKey) {
  const ta = document.getElementById('readerEditBody');
  if (!ta) return;
  const val = ta.value;
  const start = ta.selectionStart;
  const end = ta.selectionEnd;
  const selected = val.slice(start, end);

  if (colorKey === 'clear') {
    if (selected) {
      const cleaned = selected.replace(/\[c:[a-z]+\]([\s\S]*?)\[\/c\]/g, '$1').replace(/==([\s\S]*?)==/g, '$1');
      ta.value = val.slice(0, start) + cleaned + val.slice(end);
      ta.setSelectionRange(start, start + cleaned.length);
    } else {
      showToast('请先选中需要清除颜色的文字');
    }
    ta.focus();
    onReaderBodyInput();
    return;
  }

  if (colorKey === 'hl') {
    if (selected) {
      const inner = selected.replace(/^==|==$/g, '');
      const wrapped = `==${inner}==`;
      ta.value = val.slice(0, start) + wrapped + val.slice(end);
      ta.setSelectionRange(start + 2, start + 2 + inner.length);
    } else {
      const ph = '高亮重点';
      ta.value = val.slice(0, start) + `==${ph}==` + val.slice(end);
      ta.setSelectionRange(start + 2, start + 2 + ph.length);
    }
  } else {
    const openTag = `[c:${colorKey}]`;
    const closeTag = '[/c]';
    if (selected) {
      const inner = selected.replace(/^\[c:[a-z]+\]([\s\S]*)\[\/c\]$/, '$1');
      ta.value = val.slice(0, start) + openTag + inner + closeTag + val.slice(end);
      ta.setSelectionRange(start + openTag.length, start + openTag.length + inner.length);
    } else {
      const ph = '彩色文字';
      ta.value = val.slice(0, start) + openTag + ph + closeTag + val.slice(end);
      ta.setSelectionRange(start + openTag.length, start + openTag.length + ph.length);
    }
  }
  ta.focus();
  onReaderBodyInput();
}

function setReaderToolbarMode(isEditing) {
  const backBtn = document.getElementById('readerBackBtn');
  const exportWrap = document.getElementById('readerExportWrap');
  const retitleBtn = document.getElementById('readerRetitleBtn');
  const editBtn = document.getElementById('readerEditBtn');
  const saveBtn = document.getElementById('readerSaveBtn');
  const fmtBar = document.getElementById('readerFormatBar');
  const colorDrawer = document.getElementById('readerColorDrawer');
  const colorBtn = document.getElementById('readerColorBtn');
  if (typeof closeReaderExportMenu === 'function') closeReaderExportMenu();
  document.getElementById('listenBtn').hidden=isEditing;
  document.getElementById('readerHistoryBtn').hidden=isEditing;
  if (backBtn) backBtn.textContent = isEditing ? '暂存返回' : '‹ 返回';
  if (exportWrap) exportWrap.style.display = isEditing ? 'none' : 'inline-flex';
  if (retitleBtn) retitleBtn.style.display = isEditing ? 'none' : 'inline-block';
  if (editBtn) editBtn.style.display = isEditing ? 'none' : 'inline-block';
  if (saveBtn) saveBtn.style.display = isEditing ? 'inline-block' : 'none';
  if (fmtBar) fmtBar.style.display = isEditing ? 'block' : 'none';
  const overlay = document.getElementById('readerOverlay');
  overlay.classList.toggle('editing', isEditing);
  toggleEditorDetails(true,false);
  syncComposerViewport();
  if (!isEditing && colorDrawer) colorDrawer.style.display = 'none';
  if (!isEditing && colorBtn) colorBtn.classList.remove('active');
}

async function openReader(id, opts = {}) {
  stopReading();
  if(window.speechSynthesis) window.speechSynthesis.getVoices();
  if (draftSession?.edit) {
    const s=draftSession;
    if (s.saving || !s.ready || !await flushDraft(s) || draftSession!==s) return;
    draftSession=null;
  }
  const rawE = allEntries.find((x) => x.id === id);
  if (!rawE || !canReadNote(rawE)) return;
  const e = (rawE.encrypted && typeof getBlogDecryptedEntry === 'function') ? getBlogDecryptedEntry(rawE) : rawE;
  const switchingNote = readerState.id !== e.id;
  readerState.id = e.id;
  readerState.openedDirectEdit = Boolean(opts.editMode && !document.getElementById('readerOverlay').classList.contains('open'));
  if (switchingNote) {
    readerState.activeExploreTag = null;
    readerState.suggestedTags = [];
    readerState.addingTag = false;
  }

  if (opts.editMode) {
    document.getElementById('readerOverlay').classList.add('open');
    await enterReaderEditMode(e.id);
    return;
  }

  readerState.editing = false;
  setReaderToolbarMode(false);
  const c = CATS[normalizeCat(e.category)];
  readerState.cat=normalizeCat(e.category);
  const { title, usedFirstLine } = smartExtractTitle(e);
  document.getElementById('readerTopMeta').textContent = `${c.label} · ${(e.content || '').length} 字`;
  document.getElementById('readerEditBtn').onclick = () => enterReaderEditMode(e.id);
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

  if (!canReadNote(rawE) || readerState.id !== rawE.id) return;
  const entryDateStr = parseEntryDateStr(e.created_at);
  const entryCal = getCalInfo(entryDateStr);
  const entryCalText = [entryCal.lunarWithPrefix, entryCal.ganzhiFull, getSpecialTagForDate(entryDateStr)].filter(Boolean).join(' · ');
  const scrollEl = document.getElementById('readerScroll');
  scrollEl.innerHTML = `
    <div class="reader-meta-line">
      <span>${entryDateStr} ${formatHHMM(e.created_at)}</span>
      ${entryCalText ? `<span>·</span><span class="reader-lunar-meta">${escapeHTML(entryCalText)}</span>` : ''}
      <span>·</span>
      <span class="cat-micro"><span class="cat-dot" style="background:${c.color}"></span>${c.label}</span>
    </div>
    <div class="reader-title-wrap" style="margin-bottom:8px;">
      <h1 class="reader-lead-title" id="readerTitleHeading" title="点击直接修改标题" onclick="startInlineTitleEdit('${e.id}')">${e.conflict_of ? '冲突副本 · ' : ''}${escapeHTML(title)}</h1>
      <div class="reader-title-hint">${e.title ? '点击标题可直接修改 · 双击正文直接编辑' : '智能提炼标题 · 点击可修改 · 双击正文直接编辑'}</div>
    </div>
    ${filingHTML(e)}
    <div id="atlasHint"></div>
    <div id="sp-root"></div>
    ${buildReaderTagSectionHTML(e, false)}
    ${imgHtml}
    <div class="mi" id="mi-top"></div>
    <div class="reader-body" ondblclick="enterReaderEditMode('${e.id}')">${autoFormatReaderBody(e.content || '', usedFirstLine)}</div>
    <div class="mi" id="mi-actions"></div>
    ${buildReaderRelatedNotesHTML(e)}
    <div class="reader-footer-tags">
      <span>点击上方标签可探索关联笔记</span>
      <span>共 ${(e.content || '').length} 字</span>
    </div>
  `;
  if(typeof Sprout!=='undefined')Sprout.mount();
  if(typeof Mind!=='undefined')Mind.mount(id);
  if (switchingNote) scrollEl.scrollTop = 0;
  document.getElementById('readerOverlay').classList.add('open');
}

async function enterReaderEditMode(id) {
  stopReading();
  const targetId = id || readerState.id;
  const rawE = allEntries.find((x) => x.id === targetId);
  if (!rawE || !canReadNote(rawE)) return;
  const e = (rawE.encrypted && typeof getBlogDecryptedEntry === 'function') ? getBlogDecryptedEntry(rawE) : rawE;

  readerState.id = e.id;
  readerState.editing = true;
  readerState.cat = normalizeCat(e.category);
  readerState.tags = mergeEntryTags(e.tags, extractTags(e.content));
  readerState.suggestedTags = [];
  readerState.addingTag = false;
  readerState.activeExploreTag = null;
  readerState.base = rawE;
  readerState.origImages = (e.images || []).map(i=>i.hash).join(',');
  readerState.origTitle = e.title || '';
  readerState.origContent = e.content || '';
  readerState.origCat = readerState.cat;
  readerState.origTagsKey = readerState.tags.join(',');
  // Keep the tap's keyboard focus. Fetch thumbnails after the editor is on screen.
  const pendingImages = readerState.images = (e.images || []).map(im => ({...im, existing:true}));

  setReaderToolbarMode(true);
  const c = CATS[readerState.cat];
  document.getElementById('readerTopMeta').textContent = `编辑中 · ${(e.content || '').length} 字`;

  if (!canReadNote(rawE) || readerState.id !== rawE.id) return;
  const editDateStr = parseEntryDateStr(e.created_at);
  const editCal = getCalInfo(editDateStr);
  const editCalText = [editCal.lunarWithPrefix, editCal.ganzhiFull, getSpecialTagForDate(editDateStr)].filter(Boolean).join(' · ');
  const scrollEl = document.getElementById('readerScroll');
  scrollEl.innerHTML = `
    <div class="reader-meta-line" id="readerEditDetails">
      <span>${editDateStr} ${formatHHMM(e.created_at)}</span>
      ${editCalText ? `<span>·</span><span class="reader-lunar-meta">${escapeHTML(editCalText)}</span>` : ''}
      <span>·</span>
      <button type="button" class="reader-edit-cat-pill" id="readerEditCatBtn" onclick="cycleReaderEditCat()" title="轻点切换分类">
        <span class="cat-dot" id="readerEditCatDot" style="background:${c.color}"></span>
        <span id="readerEditCatLabel">${escapeHTML(c.label)}</span>
      </button>
      ${readerState.cat !== 'journal' ? `<button type="button" class="reader-edit-cat-pill" id="readerMakePrivateBtn" onclick="moveEntryToPrivate('${escapeHTML(e.id)}')" title="加密移入私密 Blog">设为私密</button>` : ''}
    </div>
    <input type="text" id="readerEditTitle" class="reader-edit-title" style="margin-bottom:6px;" placeholder="无标题（留空将自动提炼）" value="${escapeHTML(e.title || '')}" />
    ${buildReaderTagSectionHTML(e, true)}
    <div class="reader-edit-media" id="readerEditMediaRow" style="display:none;"></div>
    <textarea id="readerEditBody" class="reader-edit-body" placeholder="直接在这里书写，支持上方排版按钮、颜色标注或 Markdown 语法…" oninput="onReaderBodyInput()"></textarea>
  `;
  const ta = document.getElementById('readerEditBody');
  ta.value = e.content || '';
  if (phoneEditor()) ta.placeholder='接着写…';
  scrollEl.scrollTop=0;
  if (phoneEditor()) ta.focus({preventScroll:true});
  renderReaderEditMedia();
  for (const im of pendingImages) {
    getMediaObjectURL(im.hash).then(url=>{
      if (!url || readerState.images!==pendingImages || !readerState.editing ||
          readerState.id!==targetId || !canReadNote(rawE) || !pendingImages.includes(im)) return;
      im.url=url;
      renderReaderEditMedia();
    }).catch(()=>{}); // Keep the original attachment reference if offline.
  }
  const cursor=await beginDraft(e.id,readerState.cat==='journal',true);
  if (!readerState.editing || readerState.id!==e.id) return;
  renderReaderEditMedia();
  autoResizeReaderTextarea();
  ta.focus({preventScroll:phoneEditor()});
  ta.setSelectionRange(cursor??ta.value.length, cursor??ta.value.length);
  if (phoneEditor() && ta.selectionStart===ta.value.length) ta.scrollTop=ta.scrollHeight;
}

function autoResizeReaderTextarea() {
  const ta = document.getElementById('readerEditBody');
  if (!ta) return;
  if (phoneEditor()) return;
  ta.style.height = 'auto';
  const minH = Math.max(360, Math.round(window.innerHeight * 0.58));
  ta.style.height = Math.max(ta.scrollHeight, minH) + 'px';
}

function onReaderBodyInput() {
  autoResizeReaderTextarea();
  scheduleDraft();
  const ta = document.getElementById('readerEditBody');
  if (ta) document.getElementById('readerTopMeta').textContent = `编辑中 · ${ta.value.length} 字`;
}

function cycleReaderEditCat() {
  if (readerState.cat === 'journal') return showToast('Blog 与普通记录分开保存');
  const allowed = CAT_KEYS.filter(k => k !== 'journal');
  const idx = allowed.indexOf(readerState.cat);
  scheduleDraft();
  readerState.cat = allowed[(idx + 1) % allowed.length];
  const c = CATS[readerState.cat];
  const dot = document.getElementById('readerEditCatDot');
  const lbl = document.getElementById('readerEditCatLabel');
  if (dot) dot.style.background = c.color;
  if (lbl) lbl.textContent = c.label;
}

function renderReaderEditMedia() {
  const row = document.getElementById('readerEditMediaRow');
  if (!row) return;
  if (!readerState.images.length) { row.style.display = 'none'; row.innerHTML = ''; return; }
  row.style.display = 'flex';
  row.innerHTML = readerState.images.map((img, idx) => `
    <div class="draft-img-item">
      ${img.url ? `<img src="${img.url}" alt="" onclick="openLightbox('${img.url}')" />` : '<span style="font-size:11px">待下载</span>'}
      <button type="button" class="draft-img-remove" onclick="removeReaderEditImg(${idx})">×</button>
    </div>
  `).join('');
}

function removeReaderEditImg(idx) {
  readerState.images.splice(idx, 1);
  renderReaderEditMedia();
  scheduleDraft();
}

async function handleReaderImageFiles(fileList) {
  if (!fileList || !fileList.length) return;
  for (const file of Array.from(fileList)) {
    const session=draftSession;
    const compressed = await compressImageFile(file);
    if (!session || session!==draftSession) return;
    if (compressed && !readerState.images.some((x) => x.hash === compressed.hash)) {
      readerState.images.push(compressed);
    }
  }
  renderReaderEditMedia();
  scheduleDraft();
}

function applyReaderFormat(cmd,compose=false) {
  const ta = document.getElementById(compose?'composerInput':'readerEditBody');
  if (!ta) return;
  const val = ta.value;
  const start = ta.selectionStart;
  const end = ta.selectionEnd;
  const selected = val.slice(start, end);

  if (cmd === 'bold' || cmd === 'italic') {
    const marker = cmd === 'bold' ? '**' : '*';
    const mLen = marker.length;
    const before = val.slice(Math.max(0, start - mLen), start);
    const after = val.slice(end, end + mLen);
    if (selected && before === marker && after === marker) {
      ta.value = val.slice(0, start - mLen) + selected + val.slice(end + mLen);
      ta.setSelectionRange(start - mLen, end - mLen);
    } else if (selected) {
      ta.value = val.slice(0, start) + marker + selected + marker + val.slice(end);
      ta.setSelectionRange(start + mLen, end + mLen);
    } else {
      const ph = cmd === 'bold' ? '加粗文字' : '斜体文字';
      ta.value = val.slice(0, start) + marker + ph + marker + val.slice(end);
      ta.setSelectionRange(start + mLen, start + mLen + ph.length);
    }
  } else if (cmd === 'hr') {
    const prefix = (start > 0 && val[start - 1] !== '\n') ? '\n\n' : (start > 1 && val[start - 2] !== '\n' ? '\n' : '');
    const insert = `${prefix}---\n\n`;
    ta.value = val.slice(0, start) + insert + val.slice(end);
    const pos = start + insert.length;
    ta.setSelectionRange(pos, pos);
  } else {
    const lineStart = val.lastIndexOf('\n', start - 1) + 1;
    const lineEndRaw = val.indexOf('\n', end);
    const lineEnd = lineEndRaw === -1 ? val.length : lineEndRaw;
    const block = val.slice(lineStart, lineEnd);
    const lines = block.split('\n');
    const formatted = lines.map((line, idx) => {
      if (cmd === 'h1') {
        if (/^#\s+/.test(line)) return line.replace(/^#\s+/, '');
        return '# ' + line.replace(/^#{1,3}\s+/, '');
      }
      if (cmd === 'h2') {
        if (/^##\s+/.test(line)) return line.replace(/^##\s+/, '');
        return '## ' + line.replace(/^#{1,3}\s+/, '');
      }
      if (cmd === 'quote') {
        if (/^>\s?/.test(line)) return line.replace(/^>\s?/, '');
        return '> ' + line;
      }
      if (cmd === 'ul') {
        if (/^[-*•]\s+/.test(line)) return line.replace(/^[-*•]\s+/, '');
        return '- ' + line.replace(/^\d+[.、]\s+/, '');
      }
      if (cmd === 'ol') {
        if (/^\d+[.、]\s+/.test(line)) return line.replace(/^\d+[.、]\s+/, '');
        return `${idx + 1}. ` + line.replace(/^[-*•]\s+/, '');
      }
      return line;
    }).join('\n');
    ta.value = val.slice(0, lineStart) + formatted + val.slice(lineEnd);
    const newEnd = lineStart + formatted.length;
    ta.setSelectionRange(lineStart, newEnd);
  }
  ta.focus();
  if(compose) onComposerInput(); else onReaderBodyInput();
}

function saveReaderEdit() {return submitDraft(true,commitReader);}
async function commitReader(session) {
  if (!readerState.editing || !readerState.id) return;
  const raw = allEntries.find((x) => x.id === readerState.id);
  if (!raw || !canReadNote(raw)) return;
  const base = (raw.encrypted && typeof getBlogDecryptedEntry === 'function') ? getBlogDecryptedEntry(raw) : raw;
  const titleVal = (document.getElementById('readerEditTitle')?.value || '').trim();
  const text = (document.getElementById('readerEditBody')?.value || '').trim();
  if (!text && !readerState.images.length) { showToast('内容不能为空'); return; }

  const isJournal = readerState.cat === 'journal';
  const original = readerState.base;
  const imageMetas = [];
  for (const img of readerState.images) {
    imageMetas.push(await draftPhoto(img, isJournal));
  }

  const nowIso = new Date().toISOString();
  if (readerState.base !== original || !readerState.editing || !canReadNote(raw)) return;
  const finalTags = mergeEntryTags(readerState.tags, extractTags(text));
  let updated = {
    ...base,
    title: titleVal,
    content: text,
    category: readerState.cat,
    tags: finalTags,
    images: imageMetas,
    updated_at: nowIso
  };
  if(typeof Mind!=='undefined')Mind.edit(updated,base);
  if (normalizeCat(updated.category) === 'journal' && typeof blogUnlocked !== 'undefined' && blogUnlocked && typeof encryptJournalEntryForSave === 'function') {
    updated = await encryptJournalEntryForSave(updated);
  }

  if (original.deleted_at !== raw.deleted_at) updated.deleted_at=original.deleted_at;
  const storedId = await guardedEdit(original, updated);
  await finishDraft(session);
  readerState.id = storedId;
  await loadLocalEntries();
  renderAll();
  syncWithServer(false);
  readerState.editing = false;
  showToast(storedId === original.id ? '已保存修改' : '另一端已修改，已保留两版');
  await openReader(readerState.id, { editMode: false });
}

async function cancelReaderEdit() {
  if (!readerState.editing) { closeReader(); return; }
  const s=draftSession;
  if (!s?.ready || s.saving || !await flushDraft(s) || s!==draftSession) return;
  draftSession=null;
  readerState.editing = false;
  if (readerState.openedDirectEdit) {
    closeReader();
  } else {
    openReader(readerState.id, { editMode: false });
  }
}

function handleReaderBackClick() {
  if (readerState.editing) cancelReaderEdit();
  else closeReader();
}

function closeReader() {
  stopReading();
  readerState.editing = false;
  readerState.activeExploreTag = null;
  readerState.addingTag = false;
  readerState.suggestedTags = [];
  if (typeof closeReaderExportMenu === 'function') closeReaderExportMenu();
  document.getElementById('readerOverlay').classList.remove('open');
  syncComposerViewport();
  readerState.id = null;
}

function updateSendReadyUI() {
  const btn = document.getElementById('saveEntryBtn');
  const inp = document.getElementById('composerInput');
  if (!btn || !inp) return;
  const ready = inp.value.trim().length > 0 || draftImages.length > 0;
  btn.classList.toggle('ready', ready);
}

async function openComposer(opts = {}) {
  if (draftSession) return;
  stopReading();
  if (opts && opts.editId) {
    return openReader(opts.editId, { editMode: true });
  }
  setLongMode(false,false);
  editingEntryId = null;
  draftImages = [];
  composerCatLocked = false;
  const input = document.getElementById('composerInput');
  const titleInput = document.getElementById('composerTitleInput');
  const hint = document.getElementById('composerEditHint');
  if (hint) hint.textContent='';
  toggleEditorDetails(false,false);
  toggleComposerFormats(false);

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
    const savedDraft = currentView === 'blog' ? '' : (typeof opts.prefill === 'string') ? opts.prefill : (localStorage.getItem('suixinji_draft_text') || '');
    input.value = savedDraft;
    if (currentView === 'blog') {
      selectComposerCat('journal', true);
    } else {
      selectComposerCat(savedDraft ? autoClassify(savedDraft) : 'idea', false);
    }
  }
  if (composerCat !== 'journal') try { localStorage.setItem('suixinji_draft_open', '1'); } catch (_) {}
  renderComposerMedia();
  updateSendReadyUI();
  document.getElementById('composerBackdrop').classList.add('open');
  syncComposerViewport();
  assignComposerFiling();
  // iOS needs the initial focus in the tap handler, before IndexedDB yields.
  if (phoneEditor() && !opts.pickImage) input.focus({preventScroll:true});
  if(typeof Mind!=='undefined')Mind.prepare();
  const cursor=await beginDraft('new',composerCat==='journal',false);
  if (!draftSession || draftSession.edit) return;
  updateLength();
  if (cursor!=null) {
    input.setSelectionRange(cursor,cursor);
    if (phoneEditor() && cursor===input.value.length) input.scrollTop=input.scrollHeight;
  }
  if (opts.pickImage) document.getElementById('imageFileInput').click();
  else if (!phoneEditor()) input.focus();
}

async function closeComposer() {
  if (draftSession && !draftSession.edit) {
    const s=draftSession;
    if (!s.ready || s.saving || !await flushDraft(s) || s!==draftSession) return;
    draftSession=null;
  }
  try {
    localStorage.removeItem('suixinji_draft_open');
    if (!editingEntryId && composerCat !== 'journal') localStorage.removeItem('suixinji_draft_text');
  } catch (_) {}
  const bd = document.getElementById('composerBackdrop');
  bd.classList.remove('open');
  if (composerCat==='journal') {
    sx('composerInput').value=sx('composerTitleInput').value='';
    draftImages=[];
    renderComposerMedia();
  }
  syncComposerViewport();
  document.getElementById('quickTagBar')?.classList.remove('open');
  document.getElementById('quickTagBtn')?.classList.remove('active');
}

function onComposerInput() {
  updateLength();
  const val = document.getElementById('composerInput').value;
  scheduleDraft();
  if (composerCat === 'journal') { updateSendReadyUI(); return; }
  if (!composerCatLocked) selectComposerCat(autoClassify(val), false);
  updateSendReadyUI();
}

function selectComposerCat(cat, lock) {
  const norm = normalizeCat(cat);
  composerCat = norm;
  const taskLabel=document.getElementById('composeTaskLabel');
  if (taskLabel) taskLabel.hidden = norm === 'secret' || norm === 'journal';
  if (lock) composerCatLocked = true;
  const c = CATS[norm];
  const dot = document.getElementById('catCycleDot');
  const lbl = document.getElementById('catCycleLabel');
  if (dot) dot.style.background = c.color;
  if (lbl) lbl.textContent = c.label;
}

function cycleComposerCat() {
  if (composerCat === 'journal') return showToast('Blog 与普通记录分开保存');
  const allowed = CAT_KEYS.filter(k => k !== 'journal');
  const idx = allowed.indexOf(composerCat);
  const next = allowed[(idx + 1) % allowed.length];
  selectComposerCat(next, true);
  scheduleDraft();
}

function toggleQuickTagBar() {
  const bar = document.getElementById('quickTagBar');
  const btn = document.getElementById('quickTagBtn');
  if (!bar) return;
  if (phoneEditor()) toggleComposerFormats(false);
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
function removeDraftImg(idx) { draftImages.splice(idx, 1); renderComposerMedia(); scheduleDraft(); }

function saveComposerEntry() {return submitDraft(false,commitComposer);}
async function commitComposer(session) {
  const text = (document.getElementById('composerInput').value || '').trim();
  if (composerCat === 'journal' && (!blogUnlocked || !blogCryptoKey)) return showToast('请先进入 Blog');
  if (!text && !draftImages.length) { showToast('先写点什么或添加一张照片吧'); return; }

  let filing;
  try { filing=composerFiling(); } catch(err){showToast(err.message);return}
  const isJournal = composerCat === 'journal';
  if (session.blog !== isJournal) throw Error('草稿保存位置已变更');
  const imageMetas = [];
  for (const img of draftImages) {
    imageMetas.push(await draftPhoto(img, isJournal));
  }
  const nowIso = new Date().toISOString();
  const device = /iPhone|iPad|Mobile/i.test(navigator.userAgent) ? 'iphone' : 'mac';
  if (isJournal !== (composerCat === 'journal') || (isJournal && (!blogUnlocked || !blogCryptoKey))) return;
  const wasEdit = Boolean(editingEntryId);
  const titleVal = (document.getElementById('composerTitleInput')?.value || '').trim();
  const todayWeather = getCachedTodayWeather();
  let entry = editingEntryId
    ? { ...allEntries.find((e) => e.id === editingEntryId), title: titleVal, content: text, category: composerCat, tags: extractTags(text), images: imageMetas, updated_at: nowIso }
    : { ...filing, id: genId(), title: titleVal || undefined, content: text, category: composerCat, tags: extractTags(text), images: imageMetas, device, weather: todayWeather || undefined, created_at: nowIso, updated_at: nowIso, deleted_at: null };
  if(typeof Mind!=='undefined')Mind.stamp(entry);
  if (normalizeCat(entry.category) === 'journal' && typeof blogUnlocked !== 'undefined' && blogUnlocked && typeof encryptJournalEntryForSave === 'function') {
    entry = await encryptJournalEntryForSave(entry);
  }

  await idbPut('entries', entry);
  // Only celebrate a committed local write. Cloud status is independent.
  playSuccessChime();
  launchPaperPlane();
  await finishDraft(session);
  if (composerCat !== 'journal') try { localStorage.removeItem('suixinji_draft_open'); localStorage.removeItem('suixinji_draft_text'); } catch (_) {}
  closeComposer();
  if (!wasEdit) { followMagLatest=true; magDateStr = toLocalDateStr(new Date()); }
  try {
    await loadLocalEntries();
    renderAll();
    if(typeof Mind!=='undefined')Mind.after(entry.id);
    const quote = wasEdit ? '已更新记录' : SUCCESS_QUOTES[Math.floor(Math.random() * SUCCESS_QUOTES.length)];
    if(!isJournal && typeof Atlas!=='undefined' && Atlas.remind(entry)){
      showToast('已存本机 · 发现关联',()=>Atlas.open(entry.id),'看看');
    }else showToast(isJournal ? '已加密保存到 Blog' : phoneEditor() ? '已保存到本机' : quote);
  } catch (_) {
    showToast('已保存到本机，列表刷新失败，请重新打开随心记');
  }
  syncWithServer(false);
}

async function deleteEntry(id) {
  const entry = allEntries.find((e) => e.id === id);
  if (!entry) return;
  const nowIso = new Date().toISOString();
  const deleted = { ...entry, deleted_at: nowIso, updated_at: nowIso };
  if (!await guardedEdit(entry, deleted)) return;
  await loadLocalEntries();
  renderAll();
  syncWithServer(false);
  showToast('已移入回收站', async () => {
    await guardedEdit(deleted, { ...deleted, deleted_at: null, updated_at: new Date().toISOString() });
    await loadLocalEntries();
    renderAll();
    syncWithServer(false);
  });
}

function setSyncUI(state, label, detail='') {
  ['magSyncDot', 'sideSyncDot', 'setSyncDot'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.className = 'sync-dot' + (state === 'offline' ? ' offline' : state === 'syncing' ? ' syncing' : '');
  });
  if (document.getElementById('magSyncLabel')) document.getElementById('magSyncLabel').textContent = label;
  if (document.getElementById('sideSyncText')) document.getElementById('sideSyncText').textContent = label;
  document.getElementById('setSyncTitle').textContent = label;
  document.getElementById('setSyncSub').textContent = detail || (state === 'syncing' ? '请稍候，正在检查记录和图片' :
    state === 'synced' ? '上次核对 ' + new Date().toLocaleTimeString() + ' · 另一台设备需单独接收' : '本机可继续编辑 · 点同步重试');
}

async function fetchServerInfo() {
  try {
    const res = await fetch('/api/info');
    if (res.ok) {
      const info = await res.json();
      if (info.lan_url) lanUrl = info.lan_url;
    }
  } catch (_) {}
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
  const payload = { app: '随心记', history:await idbGetAll('history'), version: 1, exported_at: new Date().toISOString(), entries: allEntries, media: mediaPayload };
  downloadBlob(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }), `随心记-完整备份-${toLocalDateStr(new Date())}.json`);
  localStorage.setItem('suixinji_last_backup_ts', String(Date.now()));
  document.getElementById('backupBanner').classList.remove('show');
  showToast('已导出完整 JSON 备份包');
}

function exportCSV() {
  const header = ['日期', '时间', '分类', '标签', '内容', '图片数', '设备'];
  const rows = activeEntries().filter(e=>e.category!=='secret').map((e) => [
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
  const md = activeEntries().filter(e=>e.category!=='secret').map((e) => `## ${parseEntryDateStr(e.created_at)} ${formatHHMM(e.created_at)} · ${CATS[normalizeCat(e.category)]?.label || '想法'}\n\n${e.content}\n`).join('\n---\n\n');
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
  return importTextBatch([...files]);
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
    await importVersions(data.history);
    await loadLocalEntries(); renderAll(); syncWithServer(false);
    showToast(`已导入 ${added} 条记录（含图片与规范标签），正在自动同步…`);
  } catch (_) { showToast('备份文件格式无效'); }
}

function openLightbox(url) { document.getElementById('lightboxImg').src = url; document.getElementById('lightbox').classList.add('open'); }

document.addEventListener('keydown', (e) => {
  if (document.querySelector('dialog[open]')) return;
  if (document.getElementById('blogGateModal').classList.contains('open')) {
    if (e.key==='Escape') closeBlogGateModal();
    return;
  }
  if (!draftSession && !readerState.id && (e.metaKey || e.ctrlKey) && e.key.toLowerCase()==='k') {
    e.preventDefault();switchView('library');sx('shelfQuery').focus();return;
  }
  if (draftSession && !draftSession.edit && (e.metaKey || e.ctrlKey) && e.key.toLowerCase()==='b' && longMode()) {
    e.preventDefault(); applyReaderFormat('bold',true); return;
  }
  if (readerState.editing) {
    if ((e.metaKey || e.ctrlKey) && (e.key.toLowerCase() === 's' || e.key === 'Enter')) { e.preventDefault(); saveReaderEdit(); return; }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'b') { e.preventDefault(); applyReaderFormat('bold'); return; }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'i') { e.preventDefault(); applyReaderFormat('italic'); return; }
    if (e.key === 'Escape') { e.preventDefault(); cancelReaderEdit(); return; }
    return;
  }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'n') { e.preventDefault(); openComposer(); }

  else if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && document.getElementById('composerBackdrop').classList.contains('open')) { e.preventDefault(); saveComposerEntry(); }
  else if (e.key === 'Escape') {
    if (document.getElementById('lightbox').classList.contains('open')) document.getElementById('lightbox').classList.remove('open');
    else if (document.getElementById('readerOverlay').classList.contains('open')) closeReader();
    else closeComposer();
  }
});

document.addEventListener('paste', (e) => {
  if (document.querySelector('dialog[open]'))return;
  const files = Array.from(e.clipboardData?.items || []).filter((i) => i.kind === 'file').map((i) => i.getAsFile()).filter(Boolean);
  if (!files.length) return;
  if (readerState.editing) { handleReaderImageFiles(files); return; }
  if (document.getElementById('composerBackdrop').classList.contains('open')) handleImageFiles(files);
});

function handleQuickLaunchOrRestore() {
  try {
    const params = new URLSearchParams(location.search);
    const wantsCompose = params.get('compose') === '1' || location.hash === '#compose';
    const prefillText = params.get('text');
    if (wantsCompose) {
      openComposer({ prefill: prefillText !== null ? prefillText : undefined });
      history.replaceState(null, '', location.pathname);
      return;
    }
    if (localStorage.getItem('suixinji_draft_open') === '1') {
      const bd = document.getElementById('composerBackdrop');
      if (bd && !bd.classList.contains('open')) {
        openComposer();
      }
    }
  } catch (_) {}
}

(async function init() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js',{updateViaCache:'none'}).catch(() => {});
  idb = await openIDB();
  await loadLocalEntries();
  const recDates = getRecordedDates();
  if (recDates.length > 0) magDateStr = recDates[recDates.length - 1];
  if (typeof hydrateGitHubConfigUI === 'function') hydrateGitHubConfigUI();
  renderAll();
  if(typeof Mind!=='undefined'){
    Mind.start();
    if(isMacOrigin()){
      sx('deskNav').hidden=false;
      if(location.port==='3838'&&!location.search&&!location.hash&&!localStorage.getItem('suixinji_draft_open'))switchView('desk')
    }
  }
  handleQuickLaunchOrRestore();
  setTimeout(fetchTodayWeatherAsync, 120);
  checkWeeklyReminder();
  startCloudChecks();
  if(isMacOrigin()){
    setTimeout(checkArchiveHealth,3500);
    let lastCheck=Date.now();
    window.addEventListener('focus',()=>{
      if(!draftSession && !syncRunning && !readerState.editing && !document.querySelector('dialog[open]') && Date.now()-lastCheck>3000){
        lastCheck=Date.now();
        if(currentView==='settings')checkArchiveHealth();
        // The optional browser clipper appends to disk while the Mac window is in the background.
        fetch('/api/clip/status',{cache:'no-store'}).then(r=>r.json()).then(state=>{
          if(state.id && !allEntries.some(e=>e.id===state.id))syncWithServer(false);
        }).catch(()=>{});
      }
    });
  }
  syncWithServer(false);
  window.addEventListener('online', () => syncWithServer(false));
  installEditorResume();
  // When a browser supports focus-existing it delivers a launch URL without navigation.
  window.launchQueue?.setConsumer?.(({targetURL})=>{
    if (!targetURL || draftSession || readerState.id || document.querySelector('dialog[open], #blogGateModal.open')) return;
    const url=new URL(targetURL,location.href);
    if (url.origin!==location.origin || url.pathname!==location.pathname) return;
    if (url.searchParams.get('compose')==='1' || url.hash==='#compose') {
      openComposer({prefill:url.searchParams.get('text')??undefined});
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      syncWithServer(false);
    }
  });
})();
