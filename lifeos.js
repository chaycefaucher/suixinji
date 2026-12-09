/* Mac-Only LifeOS Deep Workbench — strictly isolated from mobile capture DB */
const LIFEOS_DB_NAME = 'suixinji_lifeos_db';
const LIFEOS_DB_VER = 1;

let lifeosIdb = null;
let lifeosData = null;
let lifeosReviewTab = 'table';
let lifeosTodoFilter = 'open';
let lifeosCreativeTab = 'ideas';
let lifeosArchiveTab = 'logs';

function isDesktopWorkbench() {
  return window.innerWidth >= 900 && !/iPhone|iPod|Android.*Mobile/i.test(navigator.userAgent);
}

function openLifeOSDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(LIFEOS_DB_NAME, LIFEOS_DB_VER);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains('store')) db.createObjectStore('store', { keyPath: 'key' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function lifeosGet(key) {
  return new Promise((resolve) => {
    if (!lifeosIdb) return resolve(null);
    const tx = lifeosIdb.transaction('store', 'readonly');
    const req = tx.objectStore('store').get(key);
    req.onsuccess = () => resolve(req.result ? req.result.value : null);
    req.onerror = () => resolve(null);
  });
}

function isLocalMacApp() {
  return location.hostname === '127.0.0.1' || location.hostname === 'localhost';
}

function lifeosPut(key, value) {
  if (key === 'dataset' && isLocalMacApp()) {
    fetch('/api/lifeos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data: value })
    }).catch(() => {});
  }
  return new Promise((resolve, reject) => {
    if (!lifeosIdb) return resolve();
    const tx = lifeosIdb.transaction('store', 'readwrite');
    tx.objectStore('store').put({ key, value, updated_at: new Date().toISOString() });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function initLifeOS() {
  if (!isDesktopWorkbench()) return;
  try {
    lifeosIdb = await openLifeOSDB();
    if (isLocalMacApp()) {
      try {
        const res = await fetch('/api/lifeos');
        if (res.ok) {
          const json = await res.json();
          if (json && json.data) {
            lifeosData = json.data;
            const tx = lifeosIdb.transaction('store', 'readwrite');
            tx.objectStore('store').put({ key: 'dataset', value: lifeosData, updated_at: new Date().toISOString() });
          }
        }
      } catch (_) {}
    }
    if (!lifeosData) lifeosData = await lifeosGet('dataset');
    updateLifeOSBadge();
    if (currentView && currentView.startsWith('lifeos-')) renderLifeOSView(currentView);
  } catch (err) {
    console.warn('LifeOS init skipped:', err);
  }
}

function updateLifeOSBadge() {
  const el = document.getElementById('sideLifeosStatus');
  if (!el) return;
  if (lifeosData) {
    const total = (lifeosData.logs?.length || 0) + (lifeosData.ideas?.length || 0) + (lifeosData.reviews?.length || 0);
    el.textContent = `已载入 ${total}+ 条`;
  } else {
    el.textContent = '待导入数据';
  }
}

function loadSheetJSLazy() {
  if (window.XLSX) return Promise.resolve(window.XLSX);
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js';
    s.onload = () => resolve(window.XLSX);
    s.onerror = () => reject(new Error('无法加载 Excel 解析组件'));
    document.head.appendChild(s);
  });
}

function parseExcelDateCell(v) {
  if (typeof v === 'number' && v >= 40000 && v <= 55000) {
    const d = new Date(Math.round((v - 25569) * 86400 * 1000));
    return d.toISOString().slice(0, 10);
  }
  return v == null ? '' : String(v).trim();
}

function parseSafeNum(v) {
  if (v == null || v === '') return null;
  const m = String(v).match(/-?\d+(\.\d+)?/);
  return m ? parseFloat(m[0]) : null;
}

async function parseLifeOSXLSX(file) {
  const XLSX = await loadSheetJSLazy();
  const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' });
  const readSheet = (name) => {
    const ws = wb.Sheets[name];
    if (!ws) return [];
    const rows = XLSX.utils.sheet_to_json(ws, { defval: '' });
    return rows.map((r) => {
      const out = {};
      for (const [k, v] of Object.entries(r)) {
        const key = String(k).trim();
        out[key] = ['日期', '公历日期', '发布日期', '记录日'].includes(key) ? parseExcelDateCell(v) : (v == null ? '' : String(v).trim());
      }
      return out;
    }).filter((r) => Object.values(r).some((x) => x !== ''));
  };

  const reviews = readSheet('📅每日复盘总表').map((r) => ({
    date: r['日期'] || '', sleep: r['入睡'] || '', wake: r['起床'] || '', desk: r['到工位'] || '',
    highlight: r['核心成果'] || '', deep_work: r['深度工作'] || '',
    energy: parseSafeNum(r['精力(10)']), satisfaction: parseSafeNum(r['满意度(10)']),
    game: r['游戏'] || '', exercise: r['运动'] || '', reading: r['阅读'] || '', feed: r['Feed/刷手机'] || '', raw: r
  }));
  const todos = [
    ...readSheet('🎯下一步').map((r, i) => ({
      id: `next-${i + 1}`, source: '下一步', date: r['日期'] || '', priority: r['优先级'] || 'P1',
      task: r['任务'] || '', goal: r['目标'] || '', criteria: r['验收标准'] || '', note: r['风险/提醒'] || '',
      status: r['状态'] || '', done: /✅|完成/.test(r['状态'] || '')
    })),
    ...readSheet('📅明日待办').map((r, i) => ({
      id: `todo-${i + 1}`, source: '明日待办', date: r['日期'] || '', priority: r['优先级'] || 'P1',
      task: r['任务'] || '', goal: r['类别'] || '', criteria: r['预计耗时'] || '', note: r['备注'] || '',
      status: r['状态'] || '', done: /✅|完成/.test(r['状态'] || '')
    }))
  ];
  return {
    app: '随心记-LifeOS', version: 1, source_file: file.name, exported_at: new Date().toISOString(),
    reviews, todos,
    ideas: readSheet('🧠灵感观点库'), pipeline: readSheet('🎬内容生产流水线'),
    cadence: readSheet('📈内容节奏'), metrics: readSheet('📊内容数据追踪'),
    quality: readSheet('🎯内容质量迭代'), directors: readSheet('🎬导演学习库'),
    logs: readSheet('📒每日流水'), essays: readSheet('✍️随记'), diet: readSheet('🍱饮食记录'),
    habits: readSheet('🍵健康习惯'), habit_system: readSheet('🧩习惯系统'),
    screen_weeks: readSheet('📱屏幕时间周报'), app_usage: readSheet('📲App使用明细'),
    attention: readSheet('🔍注意力分析'), business: readSheet('🤝商务机会'),
    travel: readSheet('✈️旅行计划'), weather: readSheet('🌦️天气记录'),
    ganzhi: readSheet('🧭干支观察'), ganzhi_causal: readSheet('🧭命理因果观察'),
    rules: readSheet('🧾日志规则'), weekly_report: readSheet('🗓️周报_09.10-09.14'),
    photo_index: readSheet('🖼照片索引')
  };
}

async function importLifeOSJSON(file) {
  if (!file) return;
  try {
    let parsed;
    if (/\.xlsx?$/i.test(file.name)) {
      showToast('正在浏览器内直接解析 Excel 表格…');
      parsed = await parseLifeOSXLSX(file);
    } else {
      parsed = JSON.parse(await file.text());
    }
    if (!parsed || (!parsed.reviews && !parsed.logs && !parsed.ideas)) {
      showToast('不是有效的 LifeOS 数据文件');
      return;
    }
    if (!lifeosIdb) lifeosIdb = await openLifeOSDB();
    lifeosData = parsed;
    await lifeosPut('dataset', lifeosData);
    updateLifeOSBadge();
    showToast('已导入 Mac 本地 LifeOS 工作台（不影响手机端）');
    if (currentView && currentView.startsWith('lifeos-')) renderLifeOSView(currentView);
    else switchView('lifeos-overview');
  } catch (err) {
    showToast('导入失败：' + (err?.message || '请检查文件格式'));
  }
}

function exportLifeOSJSON() {
  if (!lifeosData) { showToast('当前还没有导入 LifeOS 数据'); return; }
  const payload = { ...lifeosData, exported_at: new Date().toISOString() };
  downloadBlob(
    new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }),
    `Domire-LifeOS-备份-${toLocalDateStr(new Date())}.json`
  );
  showToast('已导出 Mac 端 LifeOS 备份');
}

async function clearLifeOSData() {
  if (!confirm('确定清空当前 Mac 浏览器的 LifeOS 工作台数据？（不会影响手机和随手记）')) return;
  lifeosData = null;
  await lifeosPut('dataset', null);
  updateLifeOSBadge();
  renderLifeOSView(currentView);
  showToast('已清空 Mac 工作台本地缓存');
}

function renderLifeOSEmpty(containerId) {
  const el = document.getElementById(containerId);
  if (!el) return;
  el.innerHTML = `
    <div class="lo-empty-card">
      <div class="lo-empty-title">Mac 端深度工作台已就绪</div>
      <p class="lo-empty-desc">
        这里的数据完全独立存放在 Mac 本地数据库（<code>suixinji_lifeos_db</code>），<strong>手机端绝不拉取、零负担</strong>。<br/>
        点击下方按钮，选择我为你转换好的 <code>Domire_LifeOS_import.json</code> 即可 1 秒载入全部 27 张表与趋势报表。
      </p>
      <div class="lo-btn-row">
        <button class="lo-primary-btn" onclick="document.getElementById('lifeosImportInput').click()">导入 LifeOS 数据包 (.json)</button>
      </div>
    </div>
  `;
}

function renderLifeOSView(view) {
  if (!isDesktopWorkbench()) return;
  if (view === 'lifeos-overview') renderLifeOSOverview();
  else if (view === 'lifeos-review') renderLifeOSReview();
  else if (view === 'lifeos-creative') renderLifeOSCreative();
  else if (view === 'lifeos-archive') renderLifeOSArchive();
}

/* ==================== 1. OVERVIEW & CHARTS ==================== */
function renderLifeOSOverview() {
  const root = document.getElementById('loOverviewRoot');
  if (!root) return;
  if (!lifeosData) { renderLifeOSEmpty('loOverviewRoot'); return; }

  const reviews = lifeosData.reviews || [];
  const validEnergy = reviews.filter((r) => typeof r.energy === 'number');
  const validSat = reviews.filter((r) => typeof r.satisfaction === 'number');
  const avgEnergy = validEnergy.length ? (validEnergy.reduce((a, b) => a + b.energy, 0) / validEnergy.length).toFixed(1) : '—';
  const avgSat = validSat.length ? (validSat.reduce((a, b) => a + b.satisfaction, 0) / validSat.length).toFixed(1) : '—';

  const fullWeeks = (lifeosData.screen_weeks || []).filter((w) => (w['完整性'] || '').includes('完整'));
  const avgDailyScreen = fullWeeks.length
    ? (fullWeeks.reduce((a, b) => a + (parseFloat(b['日均(h)']) || 0), 0) / fullWeeks.length).toFixed(1)
    : '—';

  const openTodos = (lifeosData.todos || []).filter((t) => !t.done).length;
  const mobileEntriesCount = activeEntries().length;

  root.innerHTML = `
    <div class="lo-kpi-grid">
      <div class="lo-kpi-card"><div class="lo-kpi-val">${reviews.length}<span>天</span></div><div class="lo-kpi-label">复盘覆盖</div></div>
      <div class="lo-kpi-card"><div class="lo-kpi-val">${avgEnergy}<span>/10</span></div><div class="lo-kpi-label">平均精力</div></div>
      <div class="lo-kpi-card"><div class="lo-kpi-val">${avgSat}<span>/10</span></div><div class="lo-kpi-label">平均满意度</div></div>
      <div class="lo-kpi-card"><div class="lo-kpi-val">${(lifeosData.ideas || []).length}<span>条</span></div><div class="lo-kpi-label">灵感观点库</div></div>
      <div class="lo-kpi-card"><div class="lo-kpi-val">${(lifeosData.pipeline || []).length}<span>篇</span></div><div class="lo-kpi-label">内容流水线</div></div>
      <div class="lo-kpi-card"><div class="lo-kpi-val">${avgDailyScreen}<span>h/天</span></div><div class="lo-kpi-label">完整周日均屏幕</div></div>
    </div>

    <div class="lo-two-col">
      <div class="lo-panel">
        <div class="lo-panel-head">
          <div>
            <div class="lo-panel-title">精力与满意度趋势</div>
            <div class="lo-panel-sub">每日复盘主曲线 · 暖棕为精力 / 鼠尾草绿为满意度</div>
          </div>
          <div class="lo-legend">
            <span><i style="background:#B8734B"></i>精力</span>
            <span><i style="background:#5C8266"></i>满意度</span>
          </div>
        </div>
        <div class="lo-chart-wrap">${buildDualLineChartSVG(reviews)}</div>
      </div>

      <div class="lo-panel">
        <div class="lo-panel-head">
          <div>
            <div class="lo-panel-title">屏幕时间结构与注意力</div>
            <div class="lo-panel-sub">完整周各品类小时分布</div>
          </div>
        </div>
        <div class="lo-bars-wrap">${buildScreenBarsHTML(lifeosData.screen_weeks || [])}</div>
      </div>
    </div>

    <div class="lo-two-col" style="margin-top:16px;">
      <div class="lo-panel">
        <div class="lo-panel-head">
          <div>
            <div class="lo-panel-title">App 使用时长 Top 8（汇总）</div>
            <div class="lo-panel-sub">来自 App 使用明细，自动区分 Feed 消耗 vs AI 生产力</div>
          </div>
        </div>
        <div>${buildTopAppsHTML(lifeosData.app_usage || [])}</div>
      </div>

      <div class="lo-panel">
        <div class="lo-panel-head">
          <div>
            <div class="lo-panel-title">双库隔离状态与快捷入口</div>
            <div class="lo-panel-sub">随手记轻数据与 LifeOS 深度库物理分离</div>
          </div>
        </div>
        <div class="lo-bridge-list">
          <div class="lo-bridge-item">
            <div>
              <div class="lo-bridge-name">轻数据层 · 随手记（手机 ⇄ Mac 实时同步）</div>
              <div class="lo-bridge-meta">当前 ${mobileEntriesCount} 条随手记 · 手机端仅同步此库，保持秒开</div>
            </div>
            <button class="pill-btn" onclick="switchView('magazine')">查看手账</button>
          </div>
          <div class="lo-bridge-item">
            <div>
              <div class="lo-bridge-name">深度数据层 · LifeOS（仅 Mac 本地工作台）</div>
              <div class="lo-bridge-meta">含 ${(lifeosData.logs || []).length} 条流水、${openTodos} 项待办、${(lifeosData.ideas || []).length} 条灵感</div>
            </div>
            <button class="pill-btn" onclick="switchView('lifeos-review')">进入复盘</button>
          </div>
          <div class="lo-bridge-item">
            <div>
              <div class="lo-bridge-name">数据来源：${escapeHTML(lifeosData.source_file || 'Domire_LifeOS')}</div>
              <div class="lo-bridge-meta">导入时间：${escapeHTML((lifeosData.exported_at || '').replace('T', ' ').slice(0, 16))}</div>
            </div>
            <button class="pill-btn" onclick="exportLifeOSJSON()">导出备份</button>
          </div>
        </div>
      </div>
    </div>
  `;
}

function buildDualLineChartSVG(reviews) {
  const pts = reviews.filter((r) => r.date && (typeof r.energy === 'number' || typeof r.satisfaction === 'number'));
  if (!pts.length) return '<div class="empty-state">暂无评分数据</div>';
  const W = 560, H = 220, padL = 32, padR = 16, padT = 18, padB = 30;
  const cw = W - padL - padR;
  const ch = H - padT - padB;
  const xAt = (i) => padL + (pts.length === 1 ? cw / 2 : (i / (pts.length - 1)) * cw);
  const yAt = (v) => padT + ch - (Math.max(0, Math.min(10, v)) / 10) * ch;

  let grid = '';
  for (let v = 0; v <= 10; v += 2) {
    const y = yAt(v);
    grid += `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="rgba(26,25,23,0.07)" stroke-width="1"/>`;
    grid += `<text x="${padL - 8}" y="${y + 3}" text-anchor="end" font-size="10" fill="#A19B91">${v}</text>`;
  }

  const buildPath = (key) => {
    let d = '';
    pts.forEach((p, i) => {
      if (typeof p[key] === 'number') {
        d += (d ? ' L ' : 'M ') + `${xAt(i).toFixed(1)} ${yAt(p[key]).toFixed(1)}`;
      }
    });
    return d;
  };

  let dots = '';
  let labels = '';
  const step = Math.max(1, Math.ceil(pts.length / 7));
  pts.forEach((p, i) => {
    const x = xAt(i);
    if (typeof p.energy === 'number') {
      dots += `<circle cx="${x.toFixed(1)}" cy="${yAt(p.energy).toFixed(1)}" r="3.2" fill="#B8734B" stroke="#FAF8F5" stroke-width="1.5"><title>${p.date} 精力 ${p.energy}</title></circle>`;
    }
    if (typeof p.satisfaction === 'number') {
      dots += `<circle cx="${x.toFixed(1)}" cy="${yAt(p.satisfaction).toFixed(1)}" r="3.2" fill="#5C8266" stroke="#FAF8F5" stroke-width="1.5"><title>${p.date} 满意度 ${p.satisfaction}</title></circle>`;
    }
    if (i % step === 0 || i === pts.length - 1) {
      labels += `<text x="${x.toFixed(1)}" y="${H - 8}" text-anchor="middle" font-size="10" fill="#8D877E">${(p.date || '').slice(5)}</text>`;
    }
  });

  return `
    <svg viewBox="0 0 ${W} ${H}" class="lo-svg-chart">
      ${grid}
      <path d="${buildPath('energy')}" fill="none" stroke="#B8734B" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
      <path d="${buildPath('satisfaction')}" fill="none" stroke="#5C8266" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
      ${dots}
      ${labels}
    </svg>
  `;
}

function buildScreenBarsHTML(weeks) {
  const valid = weeks.filter((w) => parseFloat(w['总屏幕时间(h)']) > 0);
  if (!valid.length) return '<div class="empty-state">暂无屏幕时间周报</div>';
  const maxH = Math.max(...valid.map((w) => parseFloat(w['总屏幕时间(h)']) || 1), 1);
  return valid.slice(0, 6).map((w) => {
    const total = parseFloat(w['总屏幕时间(h)']) || 0;
    const social = parseFloat(w['社交(h)']) || 0;
    const prod = parseFloat(w['效率与财务(h)']) || 0;
    const creative = parseFloat(w['创意(h)']) || 0;
    const game = parseFloat(w['游戏(h)']) || 0;
    const daily = parseFloat(w['日均(h)']) || 0;
    const pct = (v) => ((v / maxH) * 100).toFixed(1) + '%';
    return `
      <div class="lo-week-row">
        <div class="lo-week-meta">
          <span class="lo-week-name">${escapeHTML((w['周期'] || '').replace(/（.*?）/g, ''))}</span>
          <span class="lo-week-num">${total.toFixed(1)}h · 日均 ${daily.toFixed(1)}h</span>
        </div>
        <div class="lo-stack-track">
          <div style="width:${pct(social)};background:#C87D55" title="社交/Feed ${social.toFixed(1)}h"></div>
          <div style="width:${pct(prod)};background:#5C8266" title="效率与财务 ${prod.toFixed(1)}h"></div>
          <div style="width:${pct(creative)};background:#5B7083" title="创意 ${creative.toFixed(1)}h"></div>
          <div style="width:${pct(game)};background:#9A8C98" title="游戏 ${game.toFixed(1)}h"></div>
        </div>
      </div>
    `;
  }).join('') + `
    <div class="lo-legend" style="margin-top:12px;">
      <span><i style="background:#C87D55"></i>社交/Feed</span>
      <span><i style="background:#5C8266"></i>效率与财务</span>
      <span><i style="background:#5B7083"></i>创意</span>
      <span><i style="background:#9A8C98"></i>游戏</span>
    </div>
  `;
}

function buildTopAppsHTML(appUsage) {
  if (!appUsage.length) return '<div class="empty-state">暂无 App 明细</div>';
  const map = new Map();
  for (const r of appUsage) {
    const app = r['App'];
    const h = parseFloat(r['使用时间(h)']) || 0;
    if (!app || h <= 0) continue;
    const cur = map.get(app) || { app, hours: 0, type: r['性质'] || '' };
    cur.hours += h;
    map.set(app, cur);
  }
  const top = Array.from(map.values()).sort((a, b) => b.hours - a.hours).slice(0, 8);
  const max = top[0]?.hours || 1;
  return top.map((item) => {
    const isAI = /AI|生产力/i.test(item.type);
    const barColor = isAI ? '#5C8266' : (/游戏/i.test(item.type) ? '#9A8C98' : '#C87D55');
    return `
      <div class="lo-app-row">
        <div class="lo-app-head">
          <span><strong>${escapeHTML(item.app)}</strong> <small>${escapeHTML(item.type)}</small></span>
          <span>${item.hours.toFixed(1)} h</span>
        </div>
        <div class="lo-mini-bar"><div style="width:${((item.hours / max) * 100).toFixed(1)}%;background:${barColor}"></div></div>
      </div>
    `;
  }).join('');
}

/* ==================== 2. DAILY REVIEW & TODOS ==================== */
function setLifeOSReviewTab(tab) { lifeosReviewTab = tab; renderLifeOSReview(); }
function setLifeOSTodoFilter(f) { lifeosTodoFilter = f; renderLifeOSReview(); }

async function toggleLifeOSTodo(id) {
  if (!lifeosData || !lifeosData.todos) return;
  const t = lifeosData.todos.find((x) => x.id === id);
  if (!t) return;
  t.done = !t.done;
  t.status = t.done ? '✅ 已完成' : '⏳ 待办';
  await lifeosPut('dataset', lifeosData);
  renderLifeOSReview();
}

async function addQuickLifeOSTodo() {
  const inp = document.getElementById('loNewTodoInput');
  const prio = document.getElementById('loNewTodoPrio')?.value || 'P1';
  const task = (inp?.value || '').trim();
  if (!task || !lifeosData) return;
  lifeosData.todos = lifeosData.todos || [];
  lifeosData.todos.unshift({
    id: 'mac-' + Date.now().toString(36),
    source: 'Mac工作台',
    date: toLocalDateStr(new Date()),
    priority: prio,
    task,
    goal: '',
    criteria: '',
    note: '',
    status: '⏳ 待办',
    done: false
  });
  await lifeosPut('dataset', lifeosData);
  inp.value = '';
  renderLifeOSReview();
  showToast('已添加到 Mac 待办清单');
}

function renderLifeOSReview() {
  const root = document.getElementById('loReviewRoot');
  if (!root) return;
  if (!lifeosData) { renderLifeOSEmpty('loReviewRoot'); return; }

  const tabsHtml = `
    <div class="filter-tabs" style="margin-bottom:18px;">
      <button class="filter-tab ${lifeosReviewTab === 'table' ? 'active' : ''}" onclick="setLifeOSReviewTab('table')">每日复盘总表 (${(lifeosData.reviews || []).length})</button>
      <button class="filter-tab ${lifeosReviewTab === 'todos' ? 'active' : ''}" onclick="setLifeOSReviewTab('todos')">待办清单 (${(lifeosData.todos || []).filter(t => !t.done).length} 未完)</button>
      <button class="filter-tab ${lifeosReviewTab === 'habits' ? 'active' : ''}" onclick="setLifeOSReviewTab('habits')">健康与习惯系统</button>
    </div>
  `;

  if (lifeosReviewTab === 'table') {
    const rows = [...(lifeosData.reviews || [])].reverse();
    root.innerHTML = tabsHtml + `
      <div class="lo-review-list">
        ${rows.map((r) => `
          <div class="lo-review-card">
            <div class="lo-review-top">
              <div class="lo-review-date">${escapeHTML(r.date)}</div>
              <div class="lo-review-times">入睡 ${escapeHTML(r.sleep || '—')} · 起床 ${escapeHTML(r.wake || '—')} · 工位 ${escapeHTML(r.desk || '—')}</div>
              <div class="lo-score-pills">
                <span class="lo-pill warm">精力 ${r.energy ?? '—'}</span>
                <span class="lo-pill sage">满意 ${r.satisfaction ?? '—'}</span>
              </div>
            </div>
            <div class="lo-review-highlight">${escapeHTML(r.highlight || '无核心成果记录')}</div>
            <div class="lo-review-grid">
              <div><span>深度工作</span>${escapeHTML(r.deep_work || '—')}</div>
              <div><span>运动</span>${escapeHTML(r.exercise || '—')}</div>
              <div><span>阅读</span>${escapeHTML(r.reading || '—')}</div>
              <div><span>游戏 / Feed</span>${escapeHTML([r.game, r.feed].filter(Boolean).join(' · ') || '—')}</div>
            </div>
          </div>
        `).join('')}
      </div>
    `;
  } else if (lifeosReviewTab === 'todos') {
    const all = lifeosData.todos || [];
    const list = all.filter((t) => lifeosTodoFilter === 'all' ? true : (lifeosTodoFilter === 'done' ? t.done : !t.done));
    root.innerHTML = tabsHtml + `
      <div class="lo-toolbar">
        <div class="lo-inline-add">
          <select id="loNewTodoPrio">
            <option value="P0">P0</option>
            <option value="P1" selected>P1</option>
            <option value="P2">P2</option>
          </select>
          <input id="loNewTodoInput" type="text" placeholder="添加新的下一步待办，回车保存…" onkeydown="if(event.key==='Enter') addQuickLifeOSTodo()" />
          <button class="pill-btn" onclick="addQuickLifeOSTodo()">添加</button>
        </div>
        <div class="lo-seg-mini">
          <button class="${lifeosTodoFilter === 'open' ? 'active' : ''}" onclick="setLifeOSTodoFilter('open')">未完成</button>
          <button class="${lifeosTodoFilter === 'done' ? 'active' : ''}" onclick="setLifeOSTodoFilter('done')">已完成</button>
          <button class="${lifeosTodoFilter === 'all' ? 'active' : ''}" onclick="setLifeOSTodoFilter('all')">全部</button>
        </div>
      </div>
      <div class="lo-todo-list">
        ${list.map((t) => `
          <div class="lo-todo-row ${t.done ? 'done' : ''}" onclick="toggleLifeOSTodo('${t.id}')">
            <span class="lo-check">${t.done ? '✓' : ''}</span>
            <div class="lo-todo-body">
              <div class="lo-todo-head">
                <span class="lo-prio prio-${(t.priority || 'P1').toLowerCase()}">${escapeHTML(t.priority || 'P1')}</span>
                <span class="lo-todo-title">${escapeHTML(t.task)}</span>
                <span class="lo-todo-date">${escapeHTML(t.date)} · ${escapeHTML(t.source)}</span>
              </div>
              ${t.goal || t.note ? `<div class="lo-todo-sub">${escapeHTML([t.goal, t.note].filter(Boolean).join(' — '))}</div>` : ''}
            </div>
          </div>
        `).join('') || '<div class="empty-state">当前筛选下没有待办</div>'}
      </div>
    `;
  } else {
    const habits = lifeosData.habits || [];
    const sys = lifeosData.habit_system || [];
    root.innerHTML = tabsHtml + `
      <div class="lo-two-col">
        <div class="lo-panel">
          <div class="lo-panel-head"><div class="lo-panel-title">健康习惯追踪 (${habits.length})</div></div>
          <div class="lo-compact-list">
            ${habits.map((h) => `
              <div class="lo-compact-item">
                <div class="lo-compact-top"><strong>${escapeHTML(h['习惯'] || '')}</strong><span>${escapeHTML(h['状态'] || '')} · ${escapeHTML(h['日期/周期'] || '')}</span></div>
                <div class="lo-compact-sub">${escapeHTML([h['频次/时长'], h['内容'], h['感受/作用']].filter(Boolean).join(' · '))}</div>
              </div>
            `).join('')}
          </div>
        </div>
        <div class="lo-panel">
          <div class="lo-panel-head"><div class="lo-panel-title">行为习惯系统原则 (${sys.length})</div></div>
          <div class="lo-compact-list">
            ${sys.map((s) => `
              <div class="lo-compact-item">
                <div class="lo-compact-top"><strong>${escapeHTML(s['原则'] || '')}</strong></div>
                <div class="lo-compact-sub">最小动作：${escapeHTML(s['最低动作'] || '—')}<br/>恢复规则：${escapeHTML(s['失败后的恢复规则'] || '—')}</div>
              </div>
            `).join('')}
          </div>
        </div>
      </div>
    `;
  }
}

/* ==================== 3. CREATIVE & IDEAS ==================== */
function setLifeOSCreativeTab(tab) { lifeosCreativeTab = tab; renderLifeOSCreative(); }

async function pullMobileInspirationsToLifeOS() {
  if (!lifeosData) return;
  const mobileInsp = activeEntries().filter((e) => e.category === 'inspiration');
  const existing = new Set((lifeosData.ideas || []).map((x) => x['原始想法 / 观察']));
  let added = 0;
  for (const e of mobileInsp) {
    if (!e.content || existing.has(e.content)) continue;
    lifeosData.ideas.unshift({
      '日期': parseEntryDateStr(e.created_at),
      '来源': '手机随心记',
      '主题标签': (e.tags || []).map((t) => '#' + t).join(' ') || '随手灵感',
      '原始想法 / 观察': e.content,
      '可发展内容': '',
      '状态': '💡 新收录',
      '备注': '从手机随手记同步收纳'
    });
    added++;
  }
  if (added > 0) {
    await lifeosPut('dataset', lifeosData);
    renderLifeOSCreative();
    showToast(`已从随手记收纳 ${added} 条新灵感`);
  } else {
    showToast('手机随手记的灵感已全部收纳过了');
  }
}

function renderLifeOSCreative() {
  const root = document.getElementById('loCreativeRoot');
  if (!root) return;
  if (!lifeosData) { renderLifeOSEmpty('loCreativeRoot'); return; }

  const q = (document.getElementById('loCreativeSearch')?.value || '').trim().toLowerCase();
  const tabsHtml = `
    <div class="lo-toolbar" style="margin-bottom:14px;">
      <div class="filter-tabs" style="margin-bottom:0;border-bottom:none;">
        <button class="filter-tab ${lifeosCreativeTab === 'ideas' ? 'active' : ''}" onclick="setLifeOSCreativeTab('ideas')">灵感观点库 (${(lifeosData.ideas || []).length})</button>
        <button class="filter-tab ${lifeosCreativeTab === 'pipeline' ? 'active' : ''}" onclick="setLifeOSCreativeTab('pipeline')">内容流水线与AI成本</button>
        <button class="filter-tab ${lifeosCreativeTab === 'directors' ? 'active' : ''}" onclick="setLifeOSCreativeTab('directors')">导演学习库 (${(lifeosData.directors || []).length})</button>
      </div>
      <div style="display:flex;gap:8px;align-items:center;">
        <input id="loCreativeSearch" class="lo-search-mini" type="search" value="${escapeHTML(q)}" placeholder="搜索灵感/选题/成本…" oninput="renderLifeOSCreative()" />
        ${lifeosCreativeTab === 'ideas' ? `<button class="pill-btn" onclick="pullMobileInspirationsToLifeOS()">收纳手机灵感</button>` : ''}
      </div>
    </div>
  `;

  if (lifeosCreativeTab === 'ideas') {
    let list = [...(lifeosData.ideas || [])];
    if (q) list = list.filter((x) => JSON.stringify(x).toLowerCase().includes(q));
    root.innerHTML = tabsHtml + `
      <div class="lo-ideas-grid">
        ${list.map((it) => `
          <div class="lo-idea-card">
            <div class="lo-idea-meta">
              <span>${escapeHTML(it['日期'] || '')} · ${escapeHTML(it['来源'] || '')}</span>
              <span class="lo-pill">${escapeHTML(it['状态'] || '💡 灵感')}</span>
            </div>
            <div class="lo-idea-tag">${escapeHTML(it['主题标签'] || '')}</div>
            <div class="lo-idea-raw">${escapeHTML(it['原始想法 / 观察'] || '')}</div>
            ${it['可发展内容'] ? `<div class="lo-idea-dev"><span>可发展选题</span>${escapeHTML(it['可发展内容'])}</div>` : ''}
          </div>
        `).join('') || '<div class="empty-state">没有匹配的灵感</div>'}
      </div>
    `;
  } else if (lifeosCreativeTab === 'pipeline') {
    const pipe = lifeosData.pipeline || [];
    const qual = lifeosData.quality || [];
    const met = lifeosData.metrics || [];
    root.innerHTML = tabsHtml + `
      <div class="lo-panel" style="margin-bottom:16px;">
        <div class="lo-panel-head"><div class="lo-panel-title">内容生产流水线 (${pipe.length})</div></div>
        <div class="lo-table-scroll">
          <table class="lo-table">
            <thead><tr><th>内容</th><th>发布/周期</th><th>自评</th><th>AI 介入</th><th>最大摩擦 / 复盘</th><th>状态</th></tr></thead>
            <tbody>
              ${pipe.map((p) => `
                <tr>
                  <td><strong>${escapeHTML(p['内容'] || '')}</strong><div class="lo-td-sub">${escapeHTML(p['主要目的'] || '')}</div></td>
                  <td>${escapeHTML(p['发布'] || '—')}<div class="lo-td-sub">${escapeHTML(p['总周期'] || '')}</div></td>
                  <td>${escapeHTML(p['自评质量'] || '—')}</td>
                  <td>${escapeHTML(p['AI介入'] || '—')}</td>
                  <td>${escapeHTML(p['复盘'] || p['最大摩擦'] || '—')}</td>
                  <td>${escapeHTML(p['状态'] || '')}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </div>

      <div class="lo-two-col">
        <div class="lo-panel">
          <div class="lo-panel-head"><div class="lo-panel-title">内容质量迭代 & AI 单位成本 (${qual.length})</div></div>
          <div class="lo-compact-list">
            ${qual.map((x) => `
              <div class="lo-compact-item">
                <div class="lo-compact-top"><strong>${escapeHTML(x['内容'] || '')} · ${escapeHTML(x['维度'] || '')}</strong><span>${escapeHTML(x['日期'] || '')}</span></div>
                <div class="lo-compact-sub"><strong>现状/成本：</strong>${escapeHTML(x['新状态/评分'] || x['旧状态'] || '')}<br/><strong>复盘：</strong>${escapeHTML(x['变化原因'] || '')} ${escapeHTML(x['下一步实验'] ? '｜下一步：' + x['下一步实验'] : '')}</div>
              </div>
            `).join('')}
          </div>
        </div>
        <div class="lo-panel">
          <div class="lo-panel-head"><div class="lo-panel-title">内容数据追踪 (${met.length})</div></div>
          <div class="lo-compact-list">
            ${met.map((m) => `
              <div class="lo-compact-item">
                <div class="lo-compact-top"><strong>${escapeHTML(m['内容范围'] || '')}</strong><span>${escapeHTML(m['记录日'] || '')}</span></div>
                <div class="lo-compact-sub">${escapeHTML(m['客观结论'] || '')}<br/><strong>下一步：</strong>${escapeHTML(m['下一步'] || '—')}</div>
              </div>
            `).join('')}
          </div>
        </div>
      </div>
    `;
  } else {
    const dirs = lifeosData.directors || [];
    root.innerHTML = tabsHtml + `
      <div class="lo-ideas-grid">
        ${dirs.map((d) => `
          <div class="lo-idea-card">
            <div class="lo-idea-meta"><span>${escapeHTML(d['导演'] || '')} · ${escapeHTML(d['类型/方向'] || '')}</span><span>${escapeHTML(d['状态'] || '')}</span></div>
            <div class="lo-idea-tag" style="color:var(--ink);font-size:15px;">${escapeHTML(d['作品'] || '')}</div>
            <div class="lo-idea-raw">${escapeHTML(d['今天记住的点'] || '')}</div>
            ${d['后续研究问题'] ? `<div class="lo-idea-dev"><span>后续研究问题</span>${escapeHTML(d['后续研究问题'])}</div>` : ''}
          </div>
        `).join('')}
      </div>
    `;
  }
}

/* ==================== 4. ARCHIVE ==================== */
function setLifeOSArchiveTab(tab) { lifeosArchiveTab = tab; renderLifeOSArchive(); }

function renderLifeOSArchive() {
  const root = document.getElementById('loArchiveRoot');
  if (!root) return;
  if (!lifeosData) { renderLifeOSEmpty('loArchiveRoot'); return; }

  const q = (document.getElementById('loArchiveSearch')?.value || '').trim().toLowerCase();
  const map = {
    logs: { label: `每日流水 (${(lifeosData.logs || []).length})`, rows: lifeosData.logs || [] },
    diet: { label: `饮食记录 (${(lifeosData.diet || []).length})`, rows: lifeosData.diet || [] },
    essays: { label: `随记与周报`, rows: [...(lifeosData.essays || []), ...(lifeosData.weekly_report || [])] },
    biz: { label: `商务与旅行`, rows: [...(lifeosData.business || []), ...(lifeosData.travel || [])] },
    env: { label: `干支与天气`, rows: [...(lifeosData.ganzhi || []), ...(lifeosData.weather || [])] },
    rules: { label: `日志规则`, rows: lifeosData.rules || [] }
  };

  const tabsHtml = `
    <div class="lo-toolbar" style="margin-bottom:14px;">
      <div class="filter-tabs" style="margin-bottom:0;border-bottom:none;">
        ${Object.entries(map).map(([k, v]) => `
          <button class="filter-tab ${lifeosArchiveTab === k ? 'active' : ''}" onclick="setLifeOSArchiveTab('${k}')">${v.label}</button>
        `).join('')}
      </div>
      <input id="loArchiveSearch" class="lo-search-mini" type="search" value="${escapeHTML(q)}" placeholder="过滤当前档案…" oninput="renderLifeOSArchive()" />
    </div>
  `;

  let rows = map[lifeosArchiveTab]?.rows || [];
  if (q) rows = rows.filter((r) => JSON.stringify(r).toLowerCase().includes(q));
  if (!rows.length) {
    root.innerHTML = tabsHtml + '<div class="empty-state">当前分类下暂无记录</div>';
    return;
  }

  const keys = Array.from(new Set(rows.slice(0, 20).flatMap((r) => Object.keys(r)))).slice(0, 7);
  root.innerHTML = tabsHtml + `
    <div class="lo-panel">
      <div class="lo-table-scroll">
        <table class="lo-table">
          <thead><tr>${keys.map((k) => `<th>${escapeHTML(k)}</th>`).join('')}</tr></thead>
          <tbody>
            ${rows.map((r) => `
              <tr>${keys.map((k) => `<td>${escapeHTML(r[k] || '')}</td>`).join('')}</tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

window.addEventListener('DOMContentLoaded', () => {
  setTimeout(initLifeOS, 120);
});
