/* ==================== Blog (Journal) Encrypted Space & Face ID / Passcode Gate ==================== */
const BLOG_META_ID = '__blog_vault_meta__';
const BLOG_KEY_STORE = 'suixinji_blog_key_db';
const BLOG_CRED_STORAGE = 'suixinji_blog_webauthn_cred';
const BLOG_AUTOLOCK_MS = 30 * 1000;

let blogCryptoKey = null;
let blogUnlocked = false;
let blogPlainCache = new Map(); // id -> { title, content, tags }
let blogYearFilter = 'all';
let blogSearchQuery = '';
let blogHiddenAt = 0;

function isMobileIOS() {
  return /iPhone|iPad|iPod/i.test(navigator.userAgent);
}

function isWebAuthnSupported() {
  const host = location.hostname;
  const validHost = location.protocol === 'https:' || host === 'localhost';
  return Boolean(validHost && window.PublicKeyCredential && navigator.credentials);
}

function bytesToB64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function b64ToBytes(b64) {
  const bin = atob((b64 || '').replace(/\s/g, ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function openBlogKeyDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(BLOG_KEY_STORE, 1);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains('keys')) db.createObjectStore('keys', { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function saveDeviceBlogKey(cryptoKey) {
  try {
    const db = await openBlogKeyDB();
    await new Promise((res, rej) => {
      const tx = db.transaction('keys', 'readwrite');
      tx.objectStore('keys').put({ id: 'primary', key: cryptoKey, saved_at: Date.now() });
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
  } catch (_) {}
}

async function loadDeviceBlogKey() {
  try {
    const db = await openBlogKeyDB();
    return await new Promise((res) => {
      const tx = db.transaction('keys', 'readonly');
      const req = tx.objectStore('keys').get('primary');
      req.onsuccess = () => res(req.result ? req.result.key : null);
      req.onerror = () => res(null);
    });
  } catch (_) {
    return null;
  }
}

async function deriveBlogKey(passcode, saltBytes) {
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey('raw', enc.encode(passcode), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: saltBytes, iterations: 120000, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false, // non-extractable for device key storage safety
    ['encrypt', 'decrypt']
  );
}

async function aesEncryptJSON(key, obj) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = new TextEncoder().encode(JSON.stringify(obj));
  const ctBuf = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plain);
  return { iv: bytesToB64(iv), ct: bytesToB64(new Uint8Array(ctBuf)) };
}

async function aesDecryptJSON(key, ivB64, ctB64) {
  const iv = b64ToBytes(ivB64);
  const ct = b64ToBytes(ctB64);
  const plainBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ct);
  return JSON.parse(new TextDecoder().decode(plainBuf));
}

function getBlogVaultMeta() {
  const metaEntry = allEntries.find((e) => e && e.id === BLOG_META_ID && !e.deleted_at);
  if (metaEntry && metaEntry.salt && metaEntry.verifier_ct) return metaEntry;
  try {
    const local = localStorage.getItem('suixinji_blog_meta');
    return local ? JSON.parse(local) : null;
  } catch (_) {
    return null;
  }
}

function getStoredWebAuthnCredId() {
  try {
    return localStorage.getItem(BLOG_CRED_STORAGE) || '';
  } catch (_) {
    return '';
  }
}

async function enrollDeviceBiometric() {
  if (!isWebAuthnSupported()) return false;
  try {
    const challenge = crypto.getRandomValues(new Uint8Array(32));
    const userId = crypto.getRandomValues(new Uint8Array(16));
    const cred = await navigator.credentials.create({
      publicKey: {
        challenge,
        rp: { name: '随心记 Blog', id: location.hostname },
        user: { id: userId, name: 'blog-owner', displayName: 'Blog' },
        pubKeyCredParams: [
          { type: 'public-key', alg: -7 },
          { type: 'public-key', alg: -257 }
        ],
        authenticatorSelection: {
          authenticatorAttachment: 'platform',
          userVerification: 'required',
          residentKey: 'preferred'
        },
        timeout: 60000,
        attestation: 'none'
      }
    });
    if (cred && cred.rawId) {
      localStorage.setItem(BLOG_CRED_STORAGE, bytesToB64(new Uint8Array(cred.rawId)));
      if (blogCryptoKey) await saveDeviceBlogKey(blogCryptoKey);
      return true;
    }
  } catch (err) {
    console.warn('Biometric enroll skipped/cancelled:', err);
  }
  return false;
}

async function verifyDeviceBiometric() {
  if (!isWebAuthnSupported()) return false;
  const credB64 = getStoredWebAuthnCredId();
  if (!credB64) return false;
  try {
    const challenge = crypto.getRandomValues(new Uint8Array(32));
    const assertion = await navigator.credentials.get({
      publicKey: {
        challenge,
        rpId: location.hostname,
        allowCredentials: [{ type: 'public-key', id: b64ToBytes(credB64), transports: ['internal'] }],
        userVerification: 'required',
        timeout: 60000
      }
    });
    return Boolean(assertion);
  } catch (err) {
    console.warn('Biometric verify cancelled/failed:', err);
    return false;
  }
}

async function setupNewBlogVault(passcode, bindBio) {
  if (!passcode || passcode.length < 4) {
    showToast('请设置至少 4 位密码');
    return false;
  }
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await deriveBlogKey(passcode, salt);
  const verifier = await aesEncryptJSON(key, { check: 'suixinji-blog-ok', v: 1 });
  const nowIso = new Date().toISOString();
  const metaEntry = {
    id: BLOG_META_ID,
    category: '__meta__',
    content: '',
    tags: [],
    images: [],
    salt: bytesToB64(salt),
    verifier_iv: verifier.iv,
    verifier_ct: verifier.ct,
    created_at: nowIso,
    updated_at: nowIso,
    deleted_at: null
  };
  await idbPut('entries', metaEntry);
  try { localStorage.setItem('suixinji_blog_meta', JSON.stringify(metaEntry)); } catch (_) {}
  await loadLocalEntries();

  blogCryptoKey = key;
  blogUnlocked = true;
  await migratePlaintextJournals();
  await decryptAllBlogEntries();

  if (isMobileIOS() && !isWebAuthnSupported()) {
    lockBlogVault(true);
    showToast('当前环境不支持设备验证');
    return false;
  }
  if (bindBio && isWebAuthnSupported()) {
    const ok = await enrollDeviceBiometric();
    if (!ok && isMobileIOS()) {
      lockBlogVault(true);
      showToast('需先完成设备验证');
      return false;
    }
    showToast(ok ? 'Blog 已开启并绑定面容/触控 ID' : 'Blog 已开启（可在顶部重新绑定面容）');
  } else {
    showToast('Blog 已开启');
  }
  await completeBlogUnlock();
  syncWithServer(false);
  return true;
}

async function unlockBlogWithPasscode(passcode, alsoBindBio) {
  const meta = getBlogVaultMeta();
  if (!meta) return setupNewBlogVault(passcode, alsoBindBio);
  if (!passcode) {
    showToast('请输入密码');
    return false;
  }
  try {
    const key = await deriveBlogKey(passcode, b64ToBytes(meta.salt));
    const res = await aesDecryptJSON(key, meta.verifier_iv, meta.verifier_ct);
    if (!res || res.check !== 'suixinji-blog-ok') throw new Error('bad');
    blogCryptoKey = key;
    blogUnlocked = true;
    await migratePlaintextJournals();
    await decryptAllBlogEntries();
    if (isMobileIOS() && !getStoredWebAuthnCredId()) {
      if (!isWebAuthnSupported() || !await enrollDeviceBiometric()) {
        lockBlogVault(true);
        showToast('需先完成设备验证');
        return false;
      }
    } else if (alsoBindBio && isWebAuthnSupported()) {
      await enrollDeviceBiometric();
    } else if (getStoredWebAuthnCredId()) {
      await saveDeviceBlogKey(key);
    }
    await completeBlogUnlock();
    return true;
  } catch (_) {
    showToast('密码不正确');
    return false;
  }
}

async function unlockBlogWithBiometric() {
  const meta = getBlogVaultMeta();
  if (!meta) {
    if (!isMobileIOS() || !getStoredWebAuthnCredId()) openBlogGateModal();
    return false;
  }
  const storedKey = await loadDeviceBlogKey();
  if (!storedKey || !getStoredWebAuthnCredId()) {
    if (!isMobileIOS() || !getStoredWebAuthnCredId()) openBlogGateModal();
    return false;
  }
  const verified = await verifyDeviceBiometric();
  if (!verified) {
    if (!isMobileIOS() || !getStoredWebAuthnCredId()) openBlogGateModal();
    return false;
  }
  try {
    const res = await aesDecryptJSON(storedKey, meta.verifier_iv, meta.verifier_ct);
    if (!res || res.check !== 'suixinji-blog-ok') throw new Error('key-mismatch');
    blogCryptoKey = storedKey;
    blogUnlocked = true;
    await migratePlaintextJournals();
    await decryptAllBlogEntries();
    await completeBlogUnlock();
    return true;
  } catch (_) {
    if (!isMobileIOS() || !getStoredWebAuthnCredId()) openBlogGateModal();
    return false;
  }
}

function lockBlogVault(silent = false) {
  stopReading();
  if (draftSession?.blog) { flushDraft(); draftSession=null; }
  closeRecovery();
  blogCryptoKey = null;
  blogUnlocked = false;
  blogPlainCache.clear();
  if(typeof Mind!=='undefined')Mind.locked();
  blogSearchQuery='';
  for (const url of blogPhotoCache.values()) URL.revokeObjectURL(url);
  blogPhotoCache.clear();
  document.getElementById('blogRoot').replaceChildren();
  document.getElementById('lightbox').classList.remove('open');
  document.getElementById('lightboxImg').removeAttribute('src');
  if (readerState.cat==='journal' || allEntries.some(e=>e.id===readerState.id && e.category==='journal') || currentView==='blog') {
    closeReader();
    document.getElementById('readerScroll').replaceChildren();
    document.getElementById('readerTopMeta').textContent='';
    Object.assign(readerState,{base:null,cat:'idea',origTitle:'',origContent:'',origTagsKey:'',images:[],tags:[]});
  }
  if (composerCat==='journal') {
    closeComposer();
    draftImages=[];
    renderComposerMedia();
    document.getElementById('composerInput').value='';
    document.getElementById('composerTitleInput').value='';
  }
  updateBlogStatusUI();
  if (currentView === 'blog') {
    switchView('magazine');
  }
  if (!silent) showToast('Blog 已锁定');
}

async function migratePlaintextJournals() {
  if (!blogCryptoKey) return;
  let changed = false;
  const nowIso = new Date().toISOString();
  for (const e of allEntries) {
    if (!e || e.deleted_at || e.id === BLOG_META_ID) continue;
    if (normalizeCat(e.category) === 'journal' && !e.encrypted) {
      const enc = await aesEncryptJSON(blogCryptoKey, {
        title: e.title || '',
        content: e.content || '',
        tags: e.tags || []
      });
      const updated = {
        ...e,
        title: '',
        content: '',
        tags: [],
        encrypted: true,
        iv: enc.iv,
        ct: enc.ct,
        updated_at: nowIso
      };
      await idbPut('entries', updated);
      changed = true;
    }
  }
  if (changed) {
    await loadLocalEntries();
    syncWithServer(false);
  }
}

async function decryptAllBlogEntries() {
  const key=blogCryptoKey;
  const source=allEntries;
  const next=new Map();
  if (!key) return;
  for (const e of allEntries) {
    if (!e || e.deleted_at || e.id === BLOG_META_ID) continue;
    if (normalizeCat(e.category) !== 'journal') continue;
    if (e.encrypted && e.iv && e.ct) {
      try {
        const plain = await aesDecryptJSON(key, e.iv, e.ct);
        next.set(e.id, { title: plain.title || '', mind:plain.mind, content: plain.content || '', tags: plain.tags || [] });
      } catch (_) {
        continue;
      }
    } else {
      next.set(e.id, { title: e.title || '', content: e.content || '', tags: e.tags || [] });
    }
  }
  if (key===blogCryptoKey && source===allEntries) {blogPlainCache=next;if(typeof Mind!=='undefined')Mind.wake()}
}

async function encryptJournalEntryForSave(entryObj) {
  if (!blogCryptoKey || !blogUnlocked) throw Error('Blog 已锁定');
  const key=blogCryptoKey;
  const enc = await aesEncryptJSON(blogCryptoKey, {
    title: entryObj.title || '', mind:entryObj.mind,
    content: entryObj.content || '',
    tags: entryObj.tags || []
  });
  if (key!==blogCryptoKey) throw Error("Blog 已锁定");
  const {mind,...envelope}=entryObj;
  return {
    ...envelope,
    title: '',
    content: '',
    tags: [],
    encrypted: true,
    iv: enc.iv,
    ct: enc.ct
  };
}

function getBlogDecryptedEntry(e) {
  if (!e) return e;
  const cached = blogPlainCache.get(e.id);
  if (cached) return { ...e, mind:cached.mind, title: cached.title || '', content: cached.content, tags: cached.tags };
  return e;
}

function getBlogEntries() {
  if (!blogUnlocked) return [];
  return allEntries
    .filter((e) => e && !e.deleted_at && e.id !== BLOG_META_ID && normalizeCat(e.category) === 'journal')
    .map(getBlogDecryptedEntry)
    .sort((a, b) => entryTimeMs(b) - entryTimeMs(a));
}

function getYearGanzhiLabel(yearNum) {
  const stems = '甲乙丙丁戊己庚辛壬癸';
  const branches = '子丑寅卯辰巳午未申酉戌亥';
  const offset = ((yearNum - 1984) % 60 + 60) % 60;
  return stems[offset % 10] + branches[offset % 12] + ' ' + yearNum;
}

async function requestOpenBlog() {
  if (blogUnlocked) {
    await completeBlogUnlock();
    return;
  }
  const meta = getBlogVaultMeta();
  if (meta && isMobileIOS() && getStoredWebAuthnCredId()) {
    const ok = await unlockBlogWithBiometric();
    if (!ok) {
      closeBlogGateModal();
      showToast('未完成设备验证，Blog 仍已锁定');
    }
    return;
  }
  openBlogGateModal();
}

function enterBlogViewDirect() {
  updateBlogStatusUI();
  switchView('blog');
}

function updateBlogStatusUI() {
  const segBlog = document.getElementById('segBlog');
  if (segBlog) segBlog.classList.toggle('unlocked', blogUnlocked);
  const sideBlog = document.getElementById('sideBlogBtn');
  if (sideBlog) sideBlog.classList.toggle('unlocked', blogUnlocked);
  const journalTab = document.getElementById('streamJournalTab');
  if (journalTab) journalTab.style.display = 'none';
}

function openBlogGateModal() {
  const modal = document.getElementById('blogGateModal');
  if (!modal) return;
  const meta = getBlogVaultMeta();
  const isSetup = !meta;
  const canBio = isWebAuthnSupported();
  const hasBio = canBio && Boolean(getStoredWebAuthnCredId());

  document.getElementById('blogGateTitle').textContent = isSetup ? '启用 Blog' : '进入 Blog';
  document.getElementById('blogGateSub').textContent = isSetup
    ? '设置一个口令用于本地加密「日志」分类，手机端将同步开启 Face ID 扫脸解锁'
    : (isMobileIOS() ? '首次绑定需输入口令并完成设备验证' : '输入口令回车解锁，或使用面容 / 触控 ID');

  const bioBtn = document.getElementById('blogBioUnlockBtn');
  if (bioBtn) {
    bioBtn.style.display = (!isSetup && hasBio) ? 'flex' : 'none';
    bioBtn.textContent = isMobileIOS() ? 'Face ID 扫脸进入' : '使用面容 / 触控 ID';
  }

  const bindRow = document.getElementById('blogBindBioRow');
  if (bindRow) {
    bindRow.style.display = (canBio && !isMobileIOS() && (isSetup || !hasBio)) ? 'flex' : 'none';
    const chk = document.getElementById('blogBindBioCheck');
    if (chk) chk.checked = true;
  }

  const confirmInp = document.getElementById('blogPassConfirm');
  if (confirmInp) {
    confirmInp.style.display = isSetup ? 'block' : 'none';
    confirmInp.value = '';
  }

  const passInp = document.getElementById('blogPassInput');
  if (passInp) {
    passInp.value = '';
    passInp.placeholder = isSetup ? '设置口令（至少 4 位）' : '输入口令';
  }

  document.getElementById('blogSubmitBtn').textContent = isSetup ? '开启并加密日志' : '进入 Blog';
  if (privacyRequest) {
    document.getElementById('blogGateTitle').textContent=isSetup?'设置私密 · 启用 Blog':'设置私密 · 解锁 Blog';
    document.getElementById('blogGateSub').textContent+='。完成后回到原文，私密记录不显示在待办和已发布中。';
  }
  modal.classList.add('open');
  if (!isMobileIOS() || isSetup || !hasBio) {
    setTimeout(() => passInp?.focus(), 80);
  }
}

function closeBlogGateModal() {
  if (privacyRequest) showToast('未设置私密，仍为普通记录');
  privacyRequest=null;
  for (const id of ['blogPassInput','blogPassConfirm']) document.getElementById(id).value='';
  document.getElementById('blogGateModal')?.classList.remove('open');
}

async function handleBlogGateSubmit() {
  const meta = getBlogVaultMeta();
  if (meta && isMobileIOS() && getStoredWebAuthnCredId()) return unlockBlogWithBiometric();
  const pass = (document.getElementById('blogPassInput')?.value || '').trim();
  const bindBio = isMobileIOS() || Boolean(document.getElementById('blogBindBioCheck')?.checked);
  if (!meta) {
    const confirmPass = (document.getElementById('blogPassConfirm')?.value || '').trim();
    if (pass.length < 4) { showToast('口令至少需要 4 位'); return; }
    if (pass !== confirmPass) { showToast('两次输入的口令不一致'); return; }
    await setupNewBlogVault(pass, bindBio);
  } else {
    await unlockBlogWithPasscode(pass, bindBio);
  }
}

async function bindBiometricFromBlog() {
  if (!blogUnlocked || !blogCryptoKey) return;
  if (!isWebAuthnSupported()) {
    showToast('当前地址不支持扫脸绑定，请在手机 HTTPS 版或 localhost 绑定');
    return;
  }
  const ok = await enrollDeviceBiometric();
  if (ok) {
    showToast(isMobileIOS() ? '已绑定 Face ID，下次点 Blog 直接扫脸' : '已绑定面容 / 触控 ID');
    renderBlogView();
  } else {
    showToast('未完成生物识别绑定');
  }
}

function setBlogYearFilter(yr) {
  blogYearFilter = yr;
  renderBlogView();
}

function onBlogSearchInput(val) {
  blogSearchQuery = (val || '').trim().toLowerCase();
  renderBlogView();
}

async function renderBlogView() {
  const root = document.getElementById('blogRoot');
  if (!root) return;
  if (!blogUnlocked) {
    root.innerHTML = `<div class="empty-state">请先验证身份进入 Blog</div>`;
    return;
  }

  const allBlog = getBlogEntries();
  const years = Array.from(new Set(allBlog.map((e) => parseEntryDateStr(e.created_at).slice(0, 4)))).sort().reverse();
  if (blogYearFilter !== 'all' && !years.includes(blogYearFilter)) blogYearFilter = 'all';

  let list = allBlog;
  if (blogYearFilter !== 'all') {
    list = list.filter((e) => parseEntryDateStr(e.created_at).startsWith(blogYearFilter));
  }
  if (blogSearchQuery) {
    list = list.filter((e) => ((e.title || '') + ' ' + (e.content || '')+' '+(e.mind?.result?.clean||'')).toLowerCase().includes(blogSearchQuery));
  }

  const canBindBio = isWebAuthnSupported() && !getStoredWebAuthnCredId();

  root.innerHTML = `
    <div class="blog-top-bar">
      <div>
        <div class="blog-title-row">
          <h1 class="blog-title">Blog</h1>
          <span class="blog-count-pill">${allBlog.length} 篇日志</span>
        </div>
        <div class="blog-sub">AES-256 本地加密 · 切出后台自动锁定</div>
      </div>
      <div class="blog-top-actions">
        ${canBindBio ? `<button class="pill-btn" onclick="bindBiometricFromBlog()">绑定扫脸</button>` : ''}
        <button class="pill-btn" onclick="openRecovery('drafts',true)">草稿</button>
        <button class="pill-btn" onclick="openRecovery('trash',true)">回收站</button>
        <button class="pill-btn" onclick="Mind.day()">当日日记</button><button class="pill-btn" onclick="lockBlogVault(false)">锁定</button>
      </div>
    </div>

    <div class="blog-controls">
      <div class="blog-year-tabs">
        <button class="blog-year-pill ${blogYearFilter === 'all' ? 'active' : ''}" onclick="setBlogYearFilter('all')">全部</button>
        ${years.map((y) => `
          <button class="blog-year-pill ${blogYearFilter === y ? 'active' : ''}" onclick="setBlogYearFilter('${y}')">${getYearGanzhiLabel(Number(y))}</button>
        `).join('')}
      </div>
      <div class="search-box" style="margin-bottom:14px;">
        <svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
        <input type="search" value="${escapeHTML(blogSearchQuery)}" placeholder="搜索日志内容或 #标签" oninput="onBlogSearchInput(this.value)" />
      </div>
    </div>

    <div id="blogListContainer"></div>
  `;

  const container = document.getElementById('blogListContainer');
  if (!list.length) {
    container.innerHTML = `<div class="empty-state">还没有日志记录，点击下方输入框直接写一篇吧。</div>`;
    return;
  }

  const groups = new Map();
  for (const e of list) {
    const day = parseEntryDateStr(e.created_at);
    if (!groups.has(day)) groups.set(day, []);
    groups.get(day).push(e);
  }

  container.innerHTML = '';
  for (const [day, items] of groups.entries()) {
    const d = new Date(day + 'T12:00:00');
    const cal = typeof getCalInfo === 'function' ? getCalInfo(day) : null;
    const gz = typeof getDayGanzhi === 'function' ? getDayGanzhi(day) : '';
    const calTag = typeof getSpecialTagForDate === 'function' ? getSpecialTagForDate(day) : '';
    const calMeta = cal ? [cal.lunarWithPrefix, cal.ganzhiFull, calTag].filter(Boolean).join(' · ') : gz;
    const label = `<span>${day} · ${WEEKDAYS[d.getDay()]}</span>${calMeta ? `<span class="day-lunar-meta">${escapeHTML(calMeta)}</span>` : ''}`;
    const groupEl = document.createElement('div');
    groupEl.className = 'stream-day-group';
    groupEl.innerHTML = `<div class="stream-day-label">${label}</div><div class="stream-list"></div>`;
    const listEl = groupEl.querySelector('.stream-list');

    for (const e of items) {
      const imgs = e.images || [];
      const long = isLongText(e.content);
      const card = document.createElement('article');
      card.className = 'stream-card blog-card' + (long ? ' is-long' : '');
      card.onclick = () => openReader(e.id);
      const singleThumbHtml = imgs.length === 1 ? `<img class="card-thumb" data-hash="${imgs[0].hash}" alt="" onclick="event.stopPropagation()" />` : '';
      const multiImgsHtml = imgs.length > 1 ? `<div class="card-multi-imgs" onclick="event.stopPropagation()">${imgs.map((im) => `<img data-hash="${im.hash}" alt="" />`).join('')}</div>` : '';
      const titleHtml = (e.conflict_of ? '<div class="cat-micro">冲突副本</div>' : '') + (e.title ? `<div class="card-entry-title">${escapeHTML(e.title)}</div>` : '');
      card.innerHTML = `
        <div class="card-top">
          <div class="card-meta-left">
            <span>${formatHHMM(e.created_at)}</span>
            <span class="cat-micro"><span class="cat-dot" style="background:var(--dot-journal)"></span>日志</span>
          </div>
          <div class="card-actions" onclick="event.stopPropagation()">
            <button onclick="openComposer({ editId: '${e.id}' })">编辑</button>
            <button onclick="openRecovery('history',true,'${e.id}')">历史</button>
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

  container.querySelectorAll('img[data-hash]').forEach(async (imgEl) => {
    const url = await getMediaObjectURL(imgEl.dataset.hash);
    if (url) { imgEl.src = url; imgEl.onclick = () => openLightbox(url); }
  });
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    if (blogUnlocked) { flushDraft(); blogHiddenAt = Date.now(); }
  } else if (document.visibilityState === 'visible') {
    if (blogUnlocked && blogHiddenAt && (Date.now() - blogHiddenAt) > BLOG_AUTOLOCK_MS) {
      lockBlogVault(true);
    }
    blogHiddenAt = 0;
  }
});

function canReadNote(e) {
  return !(e.encrypted || e.category==='journal') ||
    Boolean(blogUnlocked && blogCryptoKey && (!e.encrypted || blogPlainCache.has(e.id)));
}

const blogPhotoCache=new Map();
async function storeAttachment(img, journal) {
  const {blob,url,existing,...meta}=img;
  if (!blob) return meta;
  let stored=blob;
  if (journal) {
    const key=blogCryptoKey;
    if (!key || !blogUnlocked) throw Error('Blog 已锁定');
    const iv=crypto.getRandomValues(new Uint8Array(12));
    const cipher=await crypto.subtle.encrypt({name:'AES-GCM',iv},key,await blob.arrayBuffer());
    stored=new Blob([iv,cipher],{type:'application/octet-stream'});
    meta.hash=await sha256Hex(await stored.arrayBuffer());
    meta.sealed=true;
    if (key!==blogCryptoKey) throw Error('Blog 已锁定');
  } else mediaUrlCache.set(meta.hash,url);
  await idbPut('media',{hash:meta.hash,blob:stored,mime:meta.mime,size:stored.size});
  return meta;
}
async function blogPhotoURL(hash) {
  const key=blogCryptoKey;
  if (!key || !blogUnlocked) return null;
  if (blogPhotoCache.has(hash)) return blogPhotoCache.get(hash);
  try {
    const rec=await idbGet('media',hash);
    if (!rec?.blob) return null;
    const data=await rec.blob.arrayBuffer();
    const bytes=await crypto.subtle.decrypt({name:'AES-GCM',iv:data.slice(0,12)},key,data.slice(12));
    if (key!==blogCryptoKey) return null;
    const url=URL.createObjectURL(new Blob([bytes],{type:rec.mime}));
    blogPhotoCache.set(hash,url);
    return url;
  } catch (_) { return null; }
}

const draftWrites=new Map();
function clearBlogDraft(id) {
  draftWrites.delete(id);
  localStorage.removeItem('sxj-blog-draft:'+id);
}
async function restoreBlogDraft(id) {
  try {
    const key=blogCryptoKey;
    await draftWrites.get(id);
    const enc=JSON.parse(localStorage.getItem('sxj-blog-draft:'+id)||'null');
    if (!enc || !key) return;
    const d=await aesDecryptJSON(key,enc.iv,enc.ct);
    const editing=id!=='new';
    if (key!==blogCryptoKey || (editing && readerState.id!==id)) return;
    if (!confirm('发现未提交的 Blog 草稿，继续编辑？')) return;
    document.getElementById(editing?'readerEditTitle':'composerTitleInput').value=d.title;
    document.getElementById(editing?'readerEditBody':'composerInput').value=d.body;
    if (editing && readerState.base.updated_at!==d.base) readerState.base={...readerState.base,updated_at:d.base};
    if (!editing) updateSendReadyUI();
  } catch (_) { showToast('草稿暂时无法读取'); }
}


// New notes may move into the vault. They never move back implicitly.
let privacyRequest=null;
function showComposerPrivacy(sealed) {
  sx('composeFiling').hidden=false;
  sx('composePrivacy').value=sealed?'blog':'note';
  if(sealed&&localStorage.getItem('mind-private')==='off'&&sx('mi-auto'))sx('mi-auto').checked=false;
  sx('composePrivacy').disabled=sealed;
  sx('privacyChoice').classList.toggle('sealed',sealed);
  sx('privacyLabel').textContent=sealed?'已私密 · Blog':'设置私密';
  sx('composeFolder').hidden=sx('composePublishedLabel').hidden=sealed;
  sx('composeTaskLabel').hidden=sealed || composerCat==='secret';
}
async function choosePrivacy(menu) {
  if (menu.value!=='blog') return;
  const s=draftSession;
  menu.value=s?.blog?'blog':'note';
  if (!s?.ready || s.edit || s.blog || s.saving || s.readError || privacyRequest) {
    showToast('请等待草稿读取完成再设置私密');
    return;
  }
  privacyRequest=s;
  try { await requestOpenBlog(); }
  catch (_) { closeBlogGateModal(); showToast('未解锁，仍为普通记录'); }
}
async function completeBlogUnlock() {
  const s=privacyRequest;
  privacyRequest=null;
  closeBlogGateModal();
  if (!s) {
    if (!draftSession) enterBlogViewDirect();
    return;
  }
  if (s.kind==='entry') {
    await sealExistingEntryToBlog(s.entryId, s.wasEditing);
    return;
  }
  if (s!==draftSession || s.saving || !blogUnlocked || !blogCryptoKey) return;
  const key=blogCryptoKey;
  const valid=()=>s===draftSession && key===blogCryptoKey && blogUnlocked;
  s.saving=true;
  clearTimeout(s.timer);
  sx('flomoCard').inert=true;
  try {
    const target=draftKey('new',true);
    await Promise.all([draftSaves.get(s.key),draftSaves.get(target)]);
    if (!valid()) return;
    const input=captureDraft(s);
    const {title,body,images,cursor,expanded}=input;
    const blank=!title && !body && !images.length;
    const resume=!!(await idbGet('drafts',target) || localStorage.getItem('sxj-blog-draft:new'));
    if (resume && !blank) {
      showToast('仍为普通记录，请先到 Blog 完成已有私密草稿');
      return;
    }
    const seed=localStorage.getItem('suixinji_draft_text');
    const removeSeed=seed && s.seedHash && await digestRow(seed)===s.seedHash;
    const sealed=[];
    for (const photo of images) {
      const blob=photo.blob || (await idbGet('media',photo.hash))?.blob;
      if (!blob || !valid()) throw Error('图片未就绪');
      // Never reuse the ordinary attachment cache for an encrypted photo.
      sealed.push(await storeAttachment({...photo,blob},true));
    }
    const data={body,title,cursor,expanded,images:sealed,cat:'journal',tags:[],base:null};
    const value=blank?null:await aesEncryptJSON(key,data);
    if (!valid() || draftFingerprint(captureDraft(s))!==draftFingerprint(input)) throw Error('输入已变化');
    // Removing the ordinary draft and adding its sealed replacement must succeed together.
    await new Promise((resolve,reject)=>{
      const tx=idb.transaction('drafts','readwrite');
      const store=tx.objectStore('drafts');
      const read=store.get(s.key);
      read.onsuccess=()=>{
        if (!valid() || read.result?.at!==s.recordAt) return tx.abort();
        if (value) store.add({id:target,note:'new',blog:true,at:new Date().toISOString(),value});
        if (read.result) store.delete(s.key);
      };
      tx.oncomplete=resolve;
      tx.onabort=()=>reject(tx.error);
    });
    // The transaction already committed. Never resume ordinary autosave after this point.
    Object.assign(s,{blog:true,key:target,seedHash:null,dirty:false,original:'',last:draftFingerprint(data),lastCursor:cursor});
    try {
      if (removeSeed && localStorage.getItem('suixinji_draft_text')===seed) localStorage.removeItem('suixinji_draft_text');
      localStorage.removeItem('suixinji_draft_open');
    } catch (_) { showToast('已转为私密，请检查本机旧草稿'); }
    if (!valid()) {
      draftSession=null;
      sx('composerInput').value=sx('composerTitleInput').value='';
      draftImages=[]; renderComposerMedia(); closeComposer();
      return;
    }
    selectComposerCat('journal',true);
    sx('composeTask').checked=sx('composePublished').checked=false;
    sx('composeFolder').value='';
    showComposerPrivacy(true);
    draftImages=sealed.map((im,i)=>({...im,url:images[i].url,existing:true}));
    renderComposerMedia();
    if (resume) {
      await beginDraft('new',true,false);
      updateLength();
    } else {
      draftStatus(s,'私密 · Blog');
    }
    updateBlogStatusUI();
  } catch (_) {
    showToast(s.blog?'私密草稿已保存，请重新进入 Blog 查看':'未转为私密，已保留原文，请检查图片和草稿后重试');
  } finally {
    s.saving=false;
    sx('flomoCard').inert=false;
    if (s===draftSession && !s.blog) scheduleDraft();
    if (draftSession?.blog) sx('composerInput').focus({preventScroll:true});
  }
}

async function moveEntryToPrivate(id) {
  const raw = allEntries.find((e) => e.id === id);
  if (!raw || raw.deleted_at || raw.encrypted || normalizeCat(raw.category) === 'journal') return;
  const wasEditing = Boolean(readerState.editing && readerState.id === id);
  if (!blogUnlocked || !blogCryptoKey) {
    privacyRequest = { kind: 'entry', entryId: id, wasEditing };
    try {
      await requestOpenBlog();
    } catch (_) {
      closeBlogGateModal();
      showToast('未解锁，仍为普通记录');
    }
    return;
  }
  await sealExistingEntryToBlog(id, wasEditing);
}

async function sealExistingEntryToBlog(id, fromEditMode) {
  const raw = allEntries.find((e) => e.id === id);
  if (!raw || raw.deleted_at || raw.encrypted || normalizeCat(raw.category) === 'journal' || !blogUnlocked || !blogCryptoKey) return;
  let titleVal, contentVal, tags, srcImages, original;
  if (fromEditMode && readerState.editing && readerState.id === id) {
    titleVal = (document.getElementById('readerEditTitle')?.value || '').trim();
    contentVal = (document.getElementById('readerEditBody')?.value || '').trim();
    tags = mergeEntryTags(readerState.tags, extractTags(contentVal));
    srcImages = readerState.images || [];
    original = readerState.base || raw;
  } else {
    titleVal = (raw.title || '').trim();
    contentVal = raw.content || '';
    tags = mergeEntryTags(raw.tags, extractTags(contentVal));
    srcImages = raw.images || [];
    original = raw;
  }

  try {
    const sealedImages = [];
    for (const img of srcImages) {
      const blob = img.blob || (await idbGet('media', img.hash))?.blob;
      if (blob) sealedImages.push(await storeAttachment({ ...img, blob }, true));
      else sealedImages.push(img);
    }

    const plain = {
      ...raw,
      title: titleVal,
      content: contentVal,
      category: 'journal',
      tags,
      images: sealedImages,
      updated_at: new Date().toISOString()
    };
    if(typeof Mind!=='undefined')Mind.edit(plain,raw);
    delete plain.task_status;
    delete plain.published;
    delete plain.folder;
    delete plain.clip;
    delete plain.clip_hash;

    const sealed = await encryptJournalEntryForSave(plain);
    const storedId = await guardedEdit(original, sealed, '设为私密前');
    if (fromEditMode && draftSession?.edit) {
      await finishDraft(draftSession);
    }
    await loadLocalEntries();
    updateBlogStatusUI();
    renderAll();
    syncWithServer(false);
    if (readerState.id === id || readerState.id === storedId) {
      readerState.editing = false;
      await openReader(storedId, { editMode: false });
    }
    showToast('已设为私密，移入 Blog 加密空间');
  } catch (_) {
    showToast('设为私密失败，原记录未改动');
  }
}
