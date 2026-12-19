// 随心记 — 农历与干支历引擎（1901–2100 精准离线历表 + 东八区二十四节气天文算法）
// 干支规则严格遵循传统节气干支历（以东八区 UTC+8 为准）：
// - 年柱：立春换年（非公历1月1日，亦非农历正月初一）
// - 月柱：十二节交节换月（立春寅月、惊蛰卯月…小寒丑月），天干依五虎遁推算
// - 日柱：以 2000-01-01 戊午日（甲子序 54）为基准精确推算
(function (global) {
  'use strict';

  const STEMS = ['甲', '乙', '丙', '丁', '戊', '己', '庚', '辛', '壬', '癸'];
  const BRANCHES = ['子', '丑', '寅', '卯', '辰', '巳', '午', '未', '申', '酉', '戌', '亥'];
  const ZODIACS = ['鼠', '牛', '虎', '兔', '龙', '蛇', '马', '羊', '猴', '鸡', '狗', '猪'];
  const LUNAR_MONTH_NAMES = [
    '', '正月', '二月', '三月', '四月', '五月', '六月',
    '七月', '八月', '九月', '十月', '冬月', '腊月'
  ];
  const LUNAR_DAY_NAMES = [
    '',
    '初一', '初二', '初三', '初四', '初五', '初六', '初七', '初八', '初九', '初十',
    '十一', '十二', '十三', '十四', '十五', '十六', '十七', '十八', '十九', '二十',
    '廿一', '廿二', '廿三', '廿四', '廿五', '廿六', '廿七', '廿八', '廿九', '三十'
  ];

  // 24 节气：按太阳视黄经顺序（小寒=285° 起至 冬至=270°）
  // isJie = true 表示“节”（交节换月柱）；monthOrder 0=寅月 … 11=丑月
  const SOLAR_TERMS = [
    { name: '小寒', deg: 285, approxMonth: 1, approxDay: 5, isJie: true, monthOrder: 11, hint: '小寒料峭，岁暮天寒' },
    { name: '大寒', deg: 300, approxMonth: 1, approxDay: 20, isJie: false, hint: '岁寒将尽，春意萌动' },
    { name: '立春', deg: 315, approxMonth: 2, approxDay: 4, isJie: true, monthOrder: 0, hint: '东风解冻，万物复苏' },
    { name: '雨水', deg: 330, approxMonth: 2, approxDay: 19, isJie: false, hint: '好雨知时，草木萌芽' },
    { name: '惊蛰', deg: 345, approxMonth: 3, approxDay: 5, isJie: true, monthOrder: 1, hint: '春雷始鸣，蛰虫惊醒' },
    { name: '春分', deg: 0, approxMonth: 3, approxDay: 20, isJie: false, hint: '昼夜均分，春色满园' },
    { name: '清明', deg: 15, approxMonth: 4, approxDay: 5, isJie: true, monthOrder: 2, hint: '气清景明，万物皆显' },
    { name: '谷雨', deg: 30, approxMonth: 4, approxDay: 20, isJie: false, hint: '雨生百谷，暮春惜时' },
    { name: '立夏', deg: 45, approxMonth: 5, approxDay: 5, isJie: true, monthOrder: 3, hint: '万物至此，皆长大也' },
    { name: '小满', deg: 60, approxMonth: 5, approxDay: 21, isJie: false, hint: '小得盈满，人生正好' },
    { name: '芒种', deg: 75, approxMonth: 6, approxDay: 6, isJie: true, monthOrder: 4, hint: '有芒之谷，可稼种矣' },
    { name: '夏至', deg: 90, approxMonth: 6, approxDay: 21, isJie: false, hint: '日北至，白昼最长' },
    { name: '小暑', deg: 105, approxMonth: 7, approxDay: 7, isJie: true, monthOrder: 5, hint: '温风至，盛夏渐浓' },
    { name: '大暑', deg: 120, approxMonth: 7, approxDay: 23, isJie: false, hint: '腐草为萤，大雨时行' },
    { name: '立秋', deg: 135, approxMonth: 8, approxDay: 7, isJie: true, monthOrder: 6, hint: '一叶知秋，凉风有信' },
    { name: '处暑', deg: 150, approxMonth: 8, approxDay: 23, isJie: false, hint: '暑气至此而止，秋意初生' },
    { name: '白露', deg: 165, approxMonth: 9, approxDay: 7, isJie: true, monthOrder: 7, hint: '露凝而白，秋风渐爽' },
    { name: '秋分', deg: 180, approxMonth: 9, approxDay: 23, isJie: false, hint: '平分秋色，丹桂飘香' },
    { name: '寒露', deg: 195, approxMonth: 10, approxDay: 8, isJie: true, monthOrder: 8, hint: '露寒将凝，菊有黄华' },
    { name: '霜降', deg: 210, approxMonth: 10, approxDay: 23, isJie: false, hint: '气肃而凝，露结为霜' },
    { name: '立冬', deg: 225, approxMonth: 11, approxDay: 7, isJie: true, monthOrder: 9, hint: '水始冰，万物收藏' },
    { name: '小雪', deg: 240, approxMonth: 11, approxDay: 22, isJie: false, hint: '虹藏不见，闭塞成冬' },
    { name: '大雪', deg: 255, approxMonth: 12, approxDay: 7, isJie: true, monthOrder: 10, hint: '大雪纷飞，宜静思沉淀' },
    { name: '冬至', deg: 270, approxMonth: 12, approxDay: 21, isJie: false, hint: '一阳来复，日短之至' }
  ];

  const SOLAR_HOLIDAYS = {
    '01-01': '元旦',
    '02-14': '情人节',
    '03-08': '妇女节',
    '05-01': '劳动节',
    '06-01': '儿童节',
    '10-01': '国庆节',
    '12-25': '圣诞节'
  };

  // 1901–2100 农历压缩历表（基于东八区农历逐日校对，基准 1901-02-19 = 1901年正月初一）
  // bits 0..3: 闰月月份 (0 表示无闰月)
  // bit  4   : 闰月是否大月 (1=30天, 0=29天)
  // bits 5..16: 农历 1..12 月是否大月 (bit 4+m: 1=30天, 0=29天)
  const TABLE_START_YEAR = 1901;
  const TABLE_END_YEAR = 2100;
  const BASE_DAY_INDEX = Math.floor(Date.UTC(1901, 1, 19) / 86400000); // 1901-02-19
  const LUNAR_INFO = [
    0xea40, 0x1d4a0, 0x16545, 0xc960, 0x15360, 0x154d4, 0xad40, 0x16b20, 0x17542, 0xea40,
    0x1b4a6, 0x164a0, 0x14960, 0x14975, 0x55a0, 0xad60, 0xb633, 0x1b520, 0x1d257, 0x1d240,
    0x1a4a0, 0x1a1b6, 0x14ac0, 0x56c0, 0x15ab4, 0xda80, 0x1d520, 0x1e942, 0x1d240, 0xd4c6,
    0xa560, 0x14ae0, 0x12ad5, 0x16b40, 0xda80, 0xec33, 0xe920, 0x16277, 0x15260, 0xa560,
    0xa376, 0x155a0, 0xad40, 0x1b4b4, 0x17480, 0x16920, 0x1a962, 0x152a0, 0x155a7, 0xa6c0,
    0x155a0, 0x15955, 0x1b640, 0x1b480, 0x1d433, 0x1a940, 0xb2a8, 0x152e0, 0xaac0, 0xaea6,
    0x15aa0, 0xda40, 0xeaa4, 0x1d4a0, 0xc940, 0xc9e3, 0x15360, 0x15b47, 0xad40, 0x16d20,
    0x17645, 0x16a40, 0x164a0, 0x16564, 0x14960, 0x15568, 0x55a0, 0xada0, 0xb536, 0x1b520,
    0x1b240, 0x1d2a4, 0x1a4a0, 0x1c9aa, 0x14ac0, 0x56c0, 0x56b7, 0xdaa0, 0x1d520, 0x1ea45,
    0x1d240, 0x1a4c0, 0xa5c3, 0x14ae0, 0x15ac8, 0x6b40, 0xdaa0, 0xed25, 0xe920, 0xd260,
    0x15364, 0xa560, 0x14b60, 0x155c2, 0xad40, 0x1baa7, 0x17480, 0x16920, 0x1aa65, 0x152a0,
    0xa5a0, 0xa7a4, 0x156a0, 0x17549, 0xba40, 0x1b4a0, 0x1d156, 0x1c940, 0x192a0, 0x153c4,
    0xaac0, 0x156a0, 0x15b42, 0xda40, 0xeca6, 0x1e4a0, 0xc940, 0xcae5, 0x9560, 0xab60,
    0xadc3, 0x16d20, 0x1ea4b, 0x16a40, 0x164a0, 0x1a176, 0x14960, 0x9560, 0x5765, 0xb5a0,
    0x16d40, 0x1b542, 0x1b240, 0x1d4a7, 0x1a4a0, 0x14aa0, 0x149b5, 0x96c0, 0xb6a0, 0xda53,
    0x1d920, 0x1f248, 0x1d240, 0x1a4c0, 0xa2d6, 0x14ae0, 0x9ac0, 0x6cb4, 0xeaa0, 0xe920,
    0xe963, 0xd260, 0x15567, 0xa560, 0x14b60, 0x15745, 0xad40, 0x16ca0, 0x17544, 0x16920,
    0x1b2a8, 0x152a0, 0xa5a0, 0xada6, 0x156a0, 0xb540, 0xbaa4, 0x1b4a0, 0x1a940, 0x1c9a3,
    0x192c0, 0x199c7, 0xaac0, 0x156a0, 0x15a55, 0xda40, 0x1d4a0, 0xe544, 0xd160, 0xd2e8,
    0x9560, 0xab60, 0xaad6, 0x16d40, 0xea40, 0x172a4, 0x168a0, 0x15160, 0x149e2, 0x9560
  ];

  // 预计算每个农历年的累计天数偏移，O(log N) 查找
  const YEAR_OFFSETS = new Int32Array(LUNAR_INFO.length + 1);
  (function initOffsets() {
    let acc = 0;
    for (let i = 0; i < LUNAR_INFO.length; i++) {
      YEAR_OFFSETS[i] = acc;
      const code = LUNAR_INFO[i];
      let days = 0;
      for (let m = 1; m <= 12; m++) {
        days += (code & (1 << (4 + m))) ? 30 : 29;
      }
      if ((code & 0xf) > 0) {
        days += (code & 0x10) ? 30 : 29;
      }
      acc += days;
    }
    YEAR_OFFSETS[LUNAR_INFO.length] = acc;
  })();

  function pad2(n) {
    return n < 10 ? '0' + n : String(n);
  }

  function formatDateStr(y, m, d) {
    return y + '-' + pad2(m) + '-' + pad2(d);
  }

  function parseYMD(input) {
    if (input instanceof Date) {
      return { y: input.getFullYear(), m: input.getMonth() + 1, d: input.getDate() };
    }
    const s = String(input || '').trim();
    const match = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (match) {
      return {
        y: parseInt(match[1], 10),
        m: parseInt(match[2], 10),
        d: parseInt(match[3], 10)
      };
    }
    const now = new Date();
    return { y: now.getFullYear(), m: now.getMonth() + 1, d: now.getDate() };
  }

  function getLunarMonthDays(lunarYear, lunarMonth, isLeap) {
    const idx = lunarYear - TABLE_START_YEAR;
    if (idx < 0 || idx >= LUNAR_INFO.length) return 30;
    const code = LUNAR_INFO[idx];
    if (isLeap) {
      return (code & 0x10) ? 30 : 29;
    }
    return (code & (1 << (4 + lunarMonth))) ? 30 : 29;
  }

  function getLunarDateFromTable(y, m, d) {
    const dayIdx = Math.floor(Date.UTC(y, m - 1, d) / 86400000);
    const offset = dayIdx - BASE_DAY_INDEX;
    const totalDays = YEAR_OFFSETS[LUNAR_INFO.length];
    if (offset < 0 || offset >= totalDays) return null;

    // 二分查找所属农历年
    let lo = 0;
    let hi = LUNAR_INFO.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (YEAR_OFFSETS[mid] <= offset) {
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    const yi = hi;
    const lunarYear = TABLE_START_YEAR + yi;
    const code = LUNAR_INFO[yi];
    const leapMonth = code & 0xf;
    let rem = offset - YEAR_OFFSETS[yi];

    let lunarMonth = 1;
    let isLeap = false;
    let monthDays = 29;

    for (let cm = 1; cm <= 12; cm++) {
      const normalDays = (code & (1 << (4 + cm))) ? 30 : 29;
      if (rem < normalDays) {
        lunarMonth = cm;
        isLeap = false;
        monthDays = normalDays;
        break;
      }
      rem -= normalDays;
      if (leapMonth === cm) {
        const leapDays = (code & 0x10) ? 30 : 29;
        if (rem < leapDays) {
          lunarMonth = cm;
          isLeap = true;
          monthDays = leapDays;
          break;
        }
        rem -= leapDays;
      }
    }

    return {
      lunarYear: lunarYear,
      lunarMonth: lunarMonth,
      lunarDay: rem + 1,
      isLeap: isLeap,
      monthDays: monthDays
    };
  }

  let icuFallbackFmt = null;
  function getLunarDateViaIntl(y, m, d) {
    try {
      if (!icuFallbackFmt) {
        icuFallbackFmt = new Intl.DateTimeFormat('en-US-u-ca-chinese', {
          timeZone: 'Asia/Shanghai',
          year: 'numeric',
          month: 'numeric',
          day: 'numeric'
        });
      }
      const dt = new Date(Date.UTC(y, m - 1, d, 4, 0, 0));
      const parts = icuFallbackFmt.formatToParts(dt);
      let rYear = y, monthStr = '1', lDay = 1;
      for (let i = 0; i < parts.length; i++) {
        const p = parts[i];
        if (p.type === 'relatedYear') rYear = parseInt(p.value, 10);
        else if (p.type === 'month') monthStr = p.value;
        else if (p.type === 'day') lDay = parseInt(p.value, 10);
      }
      const isLeap = monthStr.indexOf('bis') !== -1;
      const lMonth = parseInt(monthStr, 10) || 1;
      return { lunarYear: rYear, lunarMonth: lMonth, lunarDay: lDay, isLeap: isLeap, monthDays: 30 };
    } catch (e) {
      return null;
    }
  }

  function getLunarRaw(y, m, d) {
    return getLunarDateFromTable(y, m, d) || getLunarDateViaIntl(y, m, d);
  }

  // ===== 天文算法：Jean Meeus 太阳视黄经求解 24 节气（东八区 UTC+8）=====
  const RAD = Math.PI / 180;

  function julianDayFromUTC(ms) {
    return ms / 86400000 + 2440587.5;
  }

  function utcFromJulianDay(jd) {
    return (jd - 2440587.5) * 86400000;
  }

  // 太阳视黄经（度，0..360）
  function apparentSolarLongitude(jd) {
    const T = (jd - 2451545.0) / 36525.0;
    const T2 = T * T;
    const L0 = (280.46646 + 36000.76983 * T + 0.0003032 * T2) % 360;
    const M = (357.52911 + 35999.05029 * T - 0.0001537 * T2) % 360;
    const Mr = M * RAD;
    const C =
      (1.914602 - 0.004817 * T - 0.000014 * T2) * Math.sin(Mr) +
      (0.019993 - 0.000101 * T) * Math.sin(2 * Mr) +
      0.000289 * Math.sin(3 * Mr);
    const trueLong = L0 + C;
    const omega = (125.04 - 1934.136 * T) * RAD;
    let app = trueLong - 0.00569 - 0.00478 * Math.sin(omega);
    app = ((app % 360) + 360) % 360;
    return app;
  }

  // ΔT（地球自转时差，秒），精确到秒级足够定节气日期与分钟
  function deltaTSeconds(year) {
    if (year >= 2005 && year <= 2050) {
      const t = year - 2000;
      return 62.92 + 0.32217 * t + 0.005589 * t * t;
    }
    const u = (year - 1820) / 100;
    return -20 + 32 * u * u;
  }

  function angleDiff(a, b) {
    let d = a - b;
    while (d > 180) d -= 360;
    while (d < -180) d += 360;
    return d;
  }

  function solveSolarTermUTC(year, targetDeg, approxMonth, approxDay) {
    // 初始猜测：东八区中午 12:00 = UTC 04:00
    let jdTT = julianDayFromUTC(Date.UTC(year, approxMonth - 1, approxDay, 4, 0, 0));
    for (let iter = 0; iter < 8; iter++) {
      const lon = apparentSolarLongitude(jdTT);
      const diff = angleDiff(lon, targetDeg);
      if (Math.abs(diff) < 1e-6) break;
      // 太阳平均每天前进约 0.985647°
      jdTT -= diff / 0.98564736;
    }
    const jdUTC = jdTT - deltaTSeconds(year) / 86400.0;
    return utcFromJulianDay(jdUTC);
  }

  const YEAR_TERMS_CACHE = {};

  function getYearSolarTerms(year) {
    if (YEAR_TERMS_CACHE[year]) return YEAR_TERMS_CACHE[year];
    const list = [];
    const byDate = {};
    const jies = [];
    for (let i = 0; i < SOLAR_TERMS.length; i++) {
      const def = SOLAR_TERMS[i];
      const utcMs = solveSolarTermUTC(year, def.deg, def.approxMonth, def.approxDay);
      // 转为东八区墙上时钟
      const cst = new Date(utcMs + 8 * 3600000);
      const y = cst.getUTCFullYear();
      const m = cst.getUTCMonth() + 1;
      const d = cst.getUTCDate();
      const hh = cst.getUTCHours();
      const mm = cst.getUTCMinutes();
      const dateStr = formatDateStr(y, m, d);
      const item = {
        name: def.name,
        hint: def.hint,
        isJie: def.isJie,
        monthOrder: def.isJie ? def.monthOrder : -1,
        dateStr: dateStr,
        timeCST: pad2(hh) + ':' + pad2(mm),
        utcMs: utcMs
      };
      list.push(item);
      byDate[dateStr] = item;
      if (def.isJie) jies.push(item);
    }
    const result = { list: list, byDate: byDate, jies: jies };
    YEAR_TERMS_CACHE[year] = result;
    return result;
  }

  function getDayIndex60(y, m, d) {
    // 2000-01-01 为戊午日（60甲子序号 54: 戊=4, 午=6）
    const baseDays = Math.floor(Date.UTC(2000, 0, 1) / 86400000);
    const curDays = Math.floor(Date.UTC(y, m - 1, d) / 86400000);
    return (((curDays - baseDays + 54) % 60) + 60) % 60;
  }

  function getLunarFestival(lunar) {
    if (!lunar || lunar.isLeap) return '';
    const lm = lunar.lunarMonth;
    const ld = lunar.lunarDay;
    if (lm === 12 && ld === lunar.monthDays) return '除夕';
    if (lm === 1 && ld === 1) return '春节';
    if (lm === 1 && ld === 15) return '元宵节';
    if (lm === 2 && ld === 2) return '龙抬头';
    if (lm === 5 && ld === 5) return '端午节';
    if (lm === 7 && ld === 7) return '七夕';
    if (lm === 7 && ld === 15) return '中元节';
    if (lm === 8 && ld === 15) return '中秋节';
    if (lm === 9 && ld === 9) return '重阳节';
    if (lm === 12 && ld === 8) return '腊八节';
    if (lm === 12 && ld === 23) return '小年';
    return '';
  }

  const DAY_CACHE = {};

  function getDateInfo(input) {
    const p = parseYMD(input);
    const dateStr = formatDateStr(p.y, p.m, p.d);
    if (DAY_CACHE[dateStr]) return DAY_CACHE[dateStr];

    const yTerms = getYearSolarTerms(p.y);
    const solarTermObj = yTerms.byDate[dateStr] || null;

    // 1. 年柱：以当年立春为界（交节当日计入新岁）
    const lichun = yTerms.jies[1]; // index 0 = 小寒, index 1 = 立春
    const gzYear = dateStr >= lichun.dateStr ? p.y : p.y - 1;
    const yearIdx60 = (((gzYear - 4) % 60) + 60) % 60;
    const yearStemIdx = yearIdx60 % 10;
    const yearBranchIdx = yearIdx60 % 12;
    const yearGz = STEMS[yearStemIdx] + BRANCHES[yearBranchIdx];
    const zodiac = ZODIACS[yearBranchIdx];

    // 2. 月柱：依当年 12 节确定当前所处节令月（0=寅月 … 11=丑月）
    // 若在当年小寒之前（1月1日~小寒前一日），属于上一年大雪后的子月（monthOrder=10）
    let monthOrder = 10; // 子月（大雪后、小寒前）
    for (let i = yTerms.jies.length - 1; i >= 0; i--) {
      if (dateStr >= yTerms.jies[i].dateStr) {
        monthOrder = yTerms.jies[i].monthOrder;
        break;
      }
    }
    // 五虎遁：根据年干推寅月天干，顺推各月
    const monthStemIdx = ((yearStemIdx % 5) * 2 + 2 + monthOrder) % 10;
    const monthBranchIdx = (2 + monthOrder) % 12; // 寅=2
    const monthGz = STEMS[monthStemIdx] + BRANCHES[monthBranchIdx];

    // 3. 日柱
    const dayIdx60 = getDayIndex60(p.y, p.m, p.d);
    const dayStemIdx = dayIdx60 % 10;
    const dayBranchIdx = dayIdx60 % 12;
    const dayGz = STEMS[dayStemIdx] + BRANCHES[dayBranchIdx];

    // 4. 农历
    const lunar = getLunarRaw(p.y, p.m, p.d);
    let lunarMonthName = '';
    let lunarDayName = '';
    let lunarShort = '';
    let lunarWithPrefix = '';
    let lunarFestival = '';
    let lunarYear = p.y;
    let lunarMonth = 1;
    let lunarDay = 1;
    let isLeap = false;

    if (lunar) {
      lunarYear = lunar.lunarYear;
      lunarMonth = lunar.lunarMonth;
      lunarDay = lunar.lunarDay;
      isLeap = lunar.isLeap;
      lunarMonthName = (isLeap ? '闰' : '') + (LUNAR_MONTH_NAMES[lunarMonth] || (lunarMonth + '月'));
      lunarDayName = LUNAR_DAY_NAMES[lunarDay] || String(lunarDay);
      lunarShort = lunarMonthName + lunarDayName;
      lunarWithPrefix = '农历' + lunarShort;
      lunarFestival = getLunarFestival(lunar);
    }

    const solarHoliday = SOLAR_HOLIDAYS[pad2(p.m) + '-' + pad2(p.d)] || '';
    const solarTerm = solarTermObj ? solarTermObj.name : '';
    const solarTermHint = solarTermObj ? solarTermObj.hint : '';
    const specialTag = solarTerm || lunarFestival || solarHoliday || '';

    // 日历格底部紧凑标签优先级：节气 > 农历传统节 > 公历大节 > 农历初一显示月份名 > 农历日
    let calLabel = lunarDayName;
    let calLabelType = 'day';
    if (solarTerm) {
      calLabel = solarTerm;
      calLabelType = 'term';
    } else if (lunarFestival) {
      calLabel = lunarFestival.length > 2 ? lunarFestival.replace(/节$/, '') : lunarFestival;
      calLabelType = 'festival';
    } else if (solarHoliday) {
      calLabel = solarHoliday.length > 2 ? solarHoliday.replace(/节$/, '') : solarHoliday;
      calLabelType = 'holiday';
    } else if (lunarDay === 1 && lunarMonthName) {
      calLabel = lunarMonthName;
      calLabelType = 'month';
    }

    const info = {
      dateStr: dateStr,
      year: p.y,
      month: p.m,
      day: p.d,
      // 农历字段
      lunarYear: lunarYear,
      lunarMonth: lunarMonth,
      lunarDay: lunarDay,
      isLeap: isLeap,
      lunarMonthName: lunarMonthName,
      lunarDayName: lunarDayName,
      lunarShort: lunarShort,           // 例：冬月初十 / 闰六月初一
      lunarWithPrefix: lunarWithPrefix, // 例：农历冬月初十
      // 干支历字段（年、月、日三柱）
      zodiac: zodiac,                   // 例：马
      yearGz: yearGz,                   // 例：丙午
      monthGz: monthGz,                 // 例：庚子
      dayGz: dayGz,                     // 例：丙寅
      yearGzLabel: yearGz + '年',       // 例：丙午年
      monthGzLabel: monthGz + '月',     // 例：庚子月
      dayGzLabel: dayGz + '日',         // 例：丙寅日
      ganzhiFull: yearGz + '年 ' + monthGz + '月 ' + dayGz + '日',
      ganzhiCompact: yearGz + '年' + monthGz + '月' + dayGz + '日',
      // 节气与节日
      solarTerm: solarTerm,
      solarTermHint: solarTermHint,
      solarTermTimeCST: solarTermObj ? solarTermObj.timeCST : '',
      lunarFestival: lunarFestival,
      solarHoliday: solarHoliday,
      specialTag: specialTag,
      calLabel: calLabel,
      calLabelType: calLabelType
    };

    // 限制缓存大小避免长期占用内存
    if (Object.keys(DAY_CACHE).length > 1200) {
      for (const k in DAY_CACHE) delete DAY_CACHE[k];
    }
    DAY_CACHE[dateStr] = info;
    return info;
  }

  // 获取某公历月份涉及的年柱/月柱摘要（例：丙午年 己亥/庚子月）
  function getMonthGanzhiSummary(year, month) {
    const first = getDateInfo(formatDateStr(year, month, 1));
    const lastDay = new Date(year, month, 0).getDate();
    const last = getDateInfo(formatDateStr(year, month, lastDay));
    const yearPart = first.yearGz === last.yearGz
      ? first.yearGz + '年'
      : first.yearGz + '/' + last.yearGz + '年';
    const monthPart = first.monthGz === last.monthGz
      ? first.monthGz + '月'
      : first.monthGz + '/' + last.monthGz + '月';
    return yearPart + ' · ' + monthPart;
  }

  global.LunarCal = {
    STEMS: STEMS,
    BRANCHES: BRANCHES,
    ZODIACS: ZODIACS,
    getDateInfo: getDateInfo,
    getYearSolarTerms: getYearSolarTerms,
    getMonthGanzhiSummary: getMonthGanzhiSummary
  };
})(typeof window !== 'undefined' ? window : globalThis);
