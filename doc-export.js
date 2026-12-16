/* ==================== 随心记 单篇导出引擎 (.md / .docx / .pdf) ==================== */
/* 零依赖纯前端实现，Mac 与 iPhone 离线均可直接生成标准 Markdown、Word(.docx) 与打印级 PDF */

function sanitizeExportFilename(name) {
  const cleaned = String(name || '随心记录')
    .replace(/[\\/:*?"<>|\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 48);
  return cleaned || '随心记录';
}

function getResolvedEntryForExport(id) {
  const raw = allEntries.find((x) => x.id === id);
  if (!raw || !canReadNote(raw)) return null;
  return (raw.encrypted && typeof getBlogDecryptedEntry === 'function') ? getBlogDecryptedEntry(raw) : raw;
}

function getExportTitleAndBody(entry) {
  const info = smartExtractTitle(entry);
  const title = (info && info.title) ? info.title.trim() : '随心记录';
  let body = (entry.content || '').trim();
  if (info && info.usedFirstLine) {
    const lines = body.split(/\r?\n/);
    const firstIdx = lines.findIndex((l) => l.trim().length > 0);
    if (firstIdx >= 0) {
      lines.splice(firstIdx, 1);
      body = lines.join('\n').trim();
    }
  }
  return { title, body };
}

function buildNoteMarkdown(entry) {
  const { title, body } = getExportTitleAndBody(entry);
  const c = CATS[normalizeCat(entry.category)] || { label: '想法' };
  const dateStr = `${parseEntryDateStr(entry.created_at)} ${formatHHMM(entry.created_at)}`;
  const lines = [
    `# ${title}`,
    '',
    `> ${dateStr} · ${c.label}`,
    '',
    body
  ];
  return lines.join('\n').trim() + '\n';
}

/* ---------- Minimal CRC32 + Uncompressed ZIP (OOXML .docx) ---------- */
const _CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c >>> 0;
  }
  return table;
})();

function _crc32(bytes) {
  let crc = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) crc = _CRC_TABLE[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

function _buildZipBytes(files) {
  const enc = new TextEncoder();
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const f of files) {
    const nameBytes = enc.encode(f.name);
    const dataBytes = (typeof f.content === 'string') ? enc.encode(f.content) : f.content;
    const crc = _crc32(dataBytes);
    const size = dataBytes.length;

    const lh = new Uint8Array(30 + nameBytes.length);
    const lhv = new DataView(lh.buffer);
    lhv.setUint32(0, 0x04034b50, true);
    lhv.setUint16(4, 20, true);
    lhv.setUint16(6, 0x0800, true); // UTF-8 filename flag
    lhv.setUint16(8, 0, true);      // STORE
    lhv.setUint16(10, 0, true);
    lhv.setUint16(12, 0x5421, true);
    lhv.setUint32(14, crc, true);
    lhv.setUint32(18, size, true);
    lhv.setUint32(22, size, true);
    lhv.setUint16(26, nameBytes.length, true);
    lhv.setUint16(28, 0, true);
    lh.set(nameBytes, 30);
    localParts.push(lh, dataBytes);

    const cd = new Uint8Array(46 + nameBytes.length);
    const cdv = new DataView(cd.buffer);
    cdv.setUint32(0, 0x02014b50, true);
    cdv.setUint16(4, 20, true);
    cdv.setUint16(6, 20, true);
    cdv.setUint16(8, 0x0800, true);
    cdv.setUint16(10, 0, true);
    cdv.setUint16(12, 0, true);
    cdv.setUint16(14, 0x5421, true);
    cdv.setUint32(16, crc, true);
    cdv.setUint32(20, size, true);
    cdv.setUint32(24, size, true);
    cdv.setUint16(28, nameBytes.length, true);
    cdv.setUint16(30, 0, true);
    cdv.setUint16(32, 0, true);
    cdv.setUint16(34, 0, true);
    cdv.setUint16(36, 0, true);
    cdv.setUint32(38, 0, true);
    cdv.setUint32(42, offset, true);
    cd.set(nameBytes, 46);
    centralParts.push(cd);

    offset += lh.length + dataBytes.length;
  }

  let cdSize = 0;
  for (const p of centralParts) cdSize += p.length;

  const eocd = new Uint8Array(22);
  const eocdv = new DataView(eocd.buffer);
  eocdv.setUint32(0, 0x06054b50, true);
  eocdv.setUint16(4, 0, true);
  eocdv.setUint16(6, 0, true);
  eocdv.setUint16(8, files.length, true);
  eocdv.setUint16(10, files.length, true);
  eocdv.setUint32(12, cdSize, true);
  eocdv.setUint32(16, offset, true);
  eocdv.setUint16(20, 0, true);

  const totalLen = offset + cdSize + eocd.length;
  const out = new Uint8Array(totalLen);
  let pos = 0;
  for (const p of localParts) { out.set(p, pos); pos += p.length; }
  for (const p of centralParts) { out.set(p, pos); pos += p.length; }
  out.set(eocd, pos);
  return out;
}

function _xmlEsc(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '');
}

function _docxRun(text, opts = {}) {
  const rPr = [];
  const font = opts.mono ? 'Menlo' : (opts.serif ? 'Songti SC' : 'PingFang SC');
  const asciiFont = opts.mono ? 'Menlo' : (opts.serif ? 'Georgia' : 'Helvetica Neue');
  rPr.push(`<w:rFonts w:ascii="${asciiFont}" w:hAnsi="${asciiFont}" w:eastAsia="${font}"/>`);
  if (opts.bold) rPr.push('<w:b/>');
  if (opts.italic) rPr.push('<w:i/>');
  if (opts.size) rPr.push(`<w:sz w:val="${opts.size}"/><w:szCs w:val="${opts.size}"/>`);
  if (opts.color) rPr.push(`<w:color w:val="${opts.color}"/>`);
  if (opts.shading) rPr.push(`<w:shd w:val="clear" w:color="auto" w:fill="${opts.shading}"/>`);
  return `<w:r><w:rPr>${rPr.join('')}</w:rPr><w:t xml:space="preserve">${_xmlEsc(text)}</w:t></w:r>`;
}

const _DOCX_COLOR_MAP = {
  orange: 'C85A28',
  red: 'B83B3B',
  blue: '2E5E8E',
  green: '3D7A56',
  purple: '7A4E8C',
  gray: '7A746C'
};

function _parseInlineToDocxRuns(text, baseOpts = {}) {
  const runs = [];
  const tokenRe = /(`[^`\n]+`|\[c:(orange|red|blue|green|purple|gray)\][^\n]+?\[\/c\]|==[^=\n]+?==|\*\*[^*\n]+?\*\*|__[^_\n]+?__|\*[^*\n]+?\*)/g;
  let lastIdx = 0;
  let m;
  while ((m = tokenRe.exec(text)) !== null) {
    if (m.index > lastIdx) {
      runs.push(_docxRun(text.slice(lastIdx, m.index), baseOpts));
    }
    const tok = m[0];
    if (tok.startsWith('`')) {
      runs.push(_docxRun(tok.slice(1, -1), { ...baseOpts, mono: true, color: '7C3F23', shading: 'F2EFEA', size: baseOpts.size ? Math.max(18, baseOpts.size - 2) : 20 }));
    } else if (tok.startsWith('[c:')) {
      const cm = tok.match(/^\[c:(orange|red|blue|green|purple|gray)\]([\s\S]+)\[\/c\]$/);
      if (cm) runs.push(_parseInlineToDocxRuns(cm[2], { ...baseOpts, color: _DOCX_COLOR_MAP[cm[1]] || baseOpts.color }));
    } else if (tok.startsWith('==') && tok.endsWith('==')) {
      runs.push(_parseInlineToDocxRuns(tok.slice(2, -2), { ...baseOpts, shading: 'FCECB2' }));
    } else if (tok.startsWith('**') || tok.startsWith('__')) {
      runs.push(_parseInlineToDocxRuns(tok.slice(2, -2), { ...baseOpts, bold: true }));
    } else if (tok.startsWith('*')) {
      runs.push(_parseInlineToDocxRuns(tok.slice(1, -1), { ...baseOpts, italic: true }));
    }
    lastIdx = tokenRe.lastIndex;
  }
  if (lastIdx < text.length) {
    runs.push(_docxRun(text.slice(lastIdx), baseOpts));
  }
  return runs.length ? runs.join('') : _docxRun('', baseOpts);
}

function _docxPara(runsXml, pPrXml = '') {
  return `<w:p>${pPrXml ? `<w:pPr>${pPrXml}</w:pPr>` : ''}${runsXml}</w:p>`;
}

function buildNoteDocxBlob(entry) {
  const { title, body } = getExportTitleAndBody(entry);
  const c = CATS[normalizeCat(entry.category)] || { label: '想法' };
  const dateStr = `${parseEntryDateStr(entry.created_at)} ${formatHHMM(entry.created_at)} · ${c.label}`;

  const paras = [];
  // Document Title
  paras.push(_docxPara(
    _docxRun(title, { bold: true, serif: true, size: 44, color: '1A1917' }),
    '<w:spacing w:before="0" w:after="120" w:line="320" w:lineRule="auto"/>'
  ));
  // Meta Subtitle
  paras.push(_docxPara(
    _docxRun(dateStr, { size: 19, color: '8C857B' }),
    '<w:spacing w:before="0" w:after="280"/><w:pBdr><w:bottom w:val="single" w:sz="4" w:space="10" w:color="E5E0D8"/></w:pBdr>'
  ));

  const lines = body.split(/\r?\n/);
  let i = 0;
  while (i < lines.length) {
    const rawLine = lines[i];
    const line = rawLine.trim();
    if (!line) { i++; continue; }

    // Fenced code block
    if (line.startsWith('```')) {
      i++;
      const codeLines = [];
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      for (const cl of codeLines) {
        paras.push(_docxPara(
          _docxRun(cl || ' ', { mono: true, size: 19, color: '2B2825' }),
          '<w:shd w:val="clear" w:color="auto" w:fill="F4F1EC"/><w:ind w:left="240" w:right="240"/><w:spacing w:before="40" w:after="40" w:line="280" w:lineRule="auto"/>'
        ));
      }
      continue;
    }

    // Horizontal rule
    if (/^[-*_]{3,}$/.test(line)) {
      paras.push(_docxPara(
        _docxRun('', { size: 12 }),
        '<w:spacing w:before="160" w:after="160"/><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="D8D2C8"/></w:pBdr>'
      ));
      i++; continue;
    }

    // Headings
    const hMatch = line.match(/^(#{1,3})\s+(.+)$/);
    if (hMatch) {
      const lvl = hMatch[1].length;
      const text = hMatch[2].trim();
      if (lvl === 1) {
        paras.push(_docxPara(
          _parseInlineToDocxRuns(text, { bold: true, serif: true, size: 34, color: '1A1917' }),
          '<w:spacing w:before="320" w:after="140" w:line="300" w:lineRule="auto"/><w:pBdr><w:bottom w:val="single" w:sz="4" w:space="6" w:color="E5E0D8"/></w:pBdr>'
        ));
      } else if (lvl === 2) {
        paras.push(_docxPara(
          _parseInlineToDocxRuns(text, { bold: true, serif: true, size: 28, color: '1A1917' }),
          '<w:spacing w:before="260" w:after="110" w:line="290" w:lineRule="auto"/>'
        ));
      } else {
        paras.push(_docxPara(
          _parseInlineToDocxRuns(text, { bold: true, size: 24, color: '1A1917' }),
          '<w:spacing w:before="200" w:after="80" w:line="280" w:lineRule="auto"/>'
        ));
      }
      i++; continue;
    }

    // Chinese numeral heading
    if (/^[一二三四五六七八九十]+、\s*.{1,28}$/.test(line) && !/[。！？]$/.test(line)) {
      paras.push(_docxPara(
        _parseInlineToDocxRuns(line, { bold: true, serif: true, size: 28, color: '1A1917' }),
        '<w:spacing w:before="260" w:after="110" w:line="290" w:lineRule="auto"/>'
      ));
      i++; continue;
    }

    // Blockquote
    if (/^>\s?/.test(line)) {
      const qText = line.replace(/^>\s?/, '');
      paras.push(_docxPara(
        _parseInlineToDocxRuns(qText, { size: 21, color: '4A453E' }),
        '<w:ind w:left="320" w:right="160"/><w:shd w:val="clear" w:color="auto" w:fill="F9F5F0"/><w:pBdr><w:left w:val="single" w:sz="18" w:space="10" w:color="D97745"/></w:pBdr><w:spacing w:before="80" w:after="100" w:line="340" w:lineRule="auto"/>'
      ));
      i++; continue;
    }

    // Unordered list
    if (/^[-*•]\s+/.test(line)) {
      const itemText = line.replace(/^[-*•]\s+/, '');
      paras.push(_docxPara(
        _docxRun('•  ', { bold: true, size: 22, color: 'D97745' }) + _parseInlineToDocxRuns(itemText, { size: 22, color: '262421' }),
        '<w:ind w:left="360" w:hanging="200"/><w:spacing w:before="40" w:after="90" w:line="340" w:lineRule="auto"/>'
      ));
      i++; continue;
    }

    // Ordered list
    const olMatch = line.match(/^(\d+[.、])\s+(.+)$/);
    if (olMatch) {
      paras.push(_docxPara(
        _docxRun(olMatch[1] + ' ', { bold: true, size: 22, color: '6E6A63' }) + _parseInlineToDocxRuns(olMatch[2], { size: 22, color: '262421' }),
        '<w:ind w:left="360" w:hanging="240"/><w:spacing w:before="40" w:after="90" w:line="340" w:lineRule="auto"/>'
      ));
      i++; continue;
    }

    // Normal paragraph
    paras.push(_docxPara(
      _parseInlineToDocxRuns(line, { size: 22, color: '262421' }),
      '<w:spacing w:before="0" w:after="150" w:line="360" w:lineRule="auto"/>'
    ));
    i++;
  }

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`;

  const relsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

  const docRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:docDefaults>
    <w:rPrDefault>
      <w:rPr>
        <w:rFonts w:ascii="Helvetica Neue" w:hAnsi="Helvetica Neue" w:eastAsia="PingFang SC"/>
        <w:sz w:val="22"/>
        <w:szCs w:val="22"/>
      </w:rPr>
    </w:rPrDefault>
  </w:docDefaults>
</w:styles>`;

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    ${paras.join('\n    ')}
    <w:sectPr>
      <w:pgSz w:w="11906" w:h="16838"/>
      <w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>
    </w:sectPr>
  </w:body>
</w:document>`;

  const zipBytes = _buildZipBytes([
    { name: '[Content_Types].xml', content: contentTypesXml },
    { name: '_rels/.rels', content: relsXml },
    { name: 'word/_rels/document.xml.rels', content: docRelsXml },
    { name: 'word/styles.xml', content: stylesXml },
    { name: 'word/document.xml', content: documentXml }
  ]);
  return new Blob([zipBytes], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
}

function _blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => {
      const s = String(r.result || '');
      const idx = s.indexOf(',');
      resolve(idx >= 0 ? s.slice(idx + 1) : s);
    };
    r.onerror = reject;
    r.readAsDataURL(blob);
  });
}

async function saveExportBlobSmart(blob, filename) {
  const isLocal = (location.hostname === '127.0.0.1' || location.hostname === 'localhost');
  if (isLocal) {
    try {
      const b64 = await _blobToBase64(blob);
      const res = await fetch('./api/export/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filename, content_base64: b64 })
      });
      if (res.ok) {
        const data = await res.json();
        if (data && data.cancelled) return false;
        if (data && data.ok) {
          showToast(`已保存：${data.filename || filename}`);
          return true;
        }
      }
    } catch (_) {}
  }

  // Desktop modern browsers: native Save-As picker
  if (typeof window.showSaveFilePicker === 'function') {
    try {
      const ext = filename.includes('.') ? filename.slice(filename.lastIndexOf('.')).toLowerCase() : '.txt';
      const handle = await window.showSaveFilePicker({
        suggestedName: filename,
        types: [{
          description: ext === '.docx' ? 'Word 文档' : 'Markdown 文档',
          accept: { [blob.type || 'application/octet-stream']: [ext] }
        }]
      });
      const writable = await handle.createWritable();
      await writable.write(blob);
      await writable.close();
      showToast(`已保存：${handle.name || filename}`);
      return true;
    } catch (err) {
      if (err && err.name === 'AbortError') return false;
    }
  }

  // Mobile / iOS PWA: Web Share Sheet lets user pick any folder via '存储到文件'
  if (navigator.canShare) {
    try {
      const file = new File([blob], filename, { type: blob.type || 'application/octet-stream' });
      if (navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title: filename });
        return true;
      }
    } catch (err) {
      if (err && err.name === 'AbortError') return false;
    }
  }

  downloadBlob(blob, filename);
  showToast(`已导出：${filename}`);
  return true;
}

function buildStandalonePrintHTML(entry, imgDataUrls) {
  const { title, body } = getExportTitleAndBody(entry);
  const c = CATS[normalizeCat(entry.category)] || { label: '想法' };
  const dateStr = `${parseEntryDateStr(entry.created_at)} ${formatHHMM(entry.created_at)} · ${c.label}`;
  const imgsHtml = (imgDataUrls || []).length
    ? `<div class="p-imgs">${imgDataUrls.map((u) => `<img src="${u}" alt="" />`).join('')}</div>`
    : '';
  const bodyHtml = autoFormatReaderBody(body, false);
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<title>${escapeHTML(title)}</title>
<style>
  @page { size: A4; margin: 20mm 18mm; }
  * { box-sizing: border-box; }
  body {
    margin: 0; padding: 0; background: #fff; color: #1A1917;
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
    font-size: 11pt; line-height: 1.85;
  }
  .p-wrap { max-width: 680px; margin: 0 auto; padding: 12px 0; }
  .p-title { font-family: "Songti SC", "Noto Serif CJK SC", Georgia, serif; font-size: 22pt; font-weight: 700; line-height: 1.35; margin: 0 0 8px; color: #1A1917; }
  .p-meta { font-size: 9.5pt; color: #7C766E; padding-bottom: 14px; margin-bottom: 20px; border-bottom: 1px solid #E5E0D8; }
  .p-imgs { display: grid; gap: 10px; margin-bottom: 18px; }
  .p-imgs img { max-width: 100%; max-height: 360px; object-fit: contain; border-radius: 8px; }
  h2.md-h1 { font-family: "Songti SC", Georgia, serif; font-size: 16pt; font-weight: 700; margin: 24px 0 10px; padding-bottom: 6px; border-bottom: 1px solid #E5E0D8; page-break-after: avoid; }
  h3.md-h2 { font-family: "Songti SC", Georgia, serif; font-size: 13.5pt; font-weight: 600; margin: 20px 0 8px; padding-left: 9px; border-left: 3px solid #D97745; page-break-after: avoid; }
  h4.md-h3 { font-size: 12pt; font-weight: 600; margin: 16px 0 6px; page-break-after: avoid; }
  p { margin: 0 0 11pt; word-break: break-word; }
  blockquote.md-quote { margin: 12px 0; padding: 8px 14px; border-left: 3px solid #D97745; background: #FAF6F1; color: #4A453E; }
  ul.md-list, ol.md-list { margin: 6px 0 12px; padding-left: 22px; }
  li { margin-bottom: 5px; }
  hr.md-hr { border: none; height: 1px; background: #DDD7CE; margin: 18px 0; }
  code.md-inline-code { font-family: Menlo, monospace; font-size: 9.5pt; background: #F2EFEA; padding: 1px 4px; border-radius: 3px; color: #7C3F23; }
  pre.md-code-block { background: #F5F2ED; padding: 10px 12px; border-radius: 6px; font-family: Menlo, monospace; font-size: 9pt; white-space: pre-wrap; }
  .tag-link { color: #5B7083; }
  .md-c-orange { color: #C85A28; } .md-c-red { color: #B83B3B; } .md-c-blue { color: #2E5E8E; }
  .md-c-green { color: #3D7A56; } .md-c-purple { color: #7A4E8C; } .md-c-gray { color: #7A746C; }
  mark.md-hl { background: #FCECB2; color: #2B2825; padding: 0 3px; border-radius: 3px; }
  .p-tip { position: fixed; top: 14px; right: 16px; background: #1A1917; color: #fff; border: none; border-radius: 999px; padding: 8px 16px; font-size: 13px; cursor: pointer; }
  @media print { .p-tip { display: none !important; } }
</style>
</head>
<body>
  <button class="p-tip" onclick="window.print()">打印 / 存储为 PDF</button>
  <article class="p-wrap">
    <h1 class="p-title">${escapeHTML(title)}</h1>
    <div class="p-meta">${escapeHTML(dateStr)}</div>
    ${imgsHtml}
    <div class="p-body">${bodyHtml}</div>
  </article>
  <script>window.addEventListener('load', () => setTimeout(() => window.print(), 260));</script>
</body>
</html>`;
}

async function exportEntryAsPDF(entry) {
  const { title, body } = getExportTitleAndBody(entry);
  const c = CATS[normalizeCat(entry.category)] || { label: '想法' };
  const dateStr = `${parseEntryDateStr(entry.created_at)} ${formatHHMM(entry.created_at)} · ${c.label}`;

  // Collect images as data URLs if any
  const imgDataUrls = [];
  for (const im of (entry.images || [])) {
    try {
      if (im.sealed) {
        const u=await blogPhotoURL(im.hash);
        if (u) imgDataUrls.push(await blobToDataURL(await (await fetch(u)).blob()));
        continue;
      }
      const rec = await idbGet('media', im.hash);
      if (rec && rec.blob) {
        imgDataUrls.push(await blobToDataURL(rec.blob));
      } else {
        const u = await getMediaObjectURL(im.hash);
        if (u) imgDataUrls.push(u);
      }
    } catch (_) {}
  }

  // Detect macOS WKWebView (随心记.app) where window.print() is not wired natively
  const ua = navigator.userAgent || '';
  const isLocal = (location.hostname === '127.0.0.1' || location.hostname === 'localhost');
  const isMacWKWebView = isLocal && /Macintosh/i.test(ua) && !/Safari\/|Chrome\/|Firefox\//i.test(ua);

  if (isMacWKWebView) {
    try {
      const html = buildStandalonePrintHTML(entry, imgDataUrls);
      const res = await fetch('./api/export/print-open', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filename: sanitizeExportFilename(title), html })
      });
      if (res.ok) {
        showToast('已在浏览器打开打印页，点击「存储为 PDF」即可');
        return;
      }
    } catch (_) {}
  }

  // Standard in-page print (iPhone PWA, Safari, Chrome, Edge)
  let printRoot = document.getElementById('printContainer');
  if (!printRoot) {
    printRoot = document.createElement('div');
    printRoot.id = 'printContainer';
    document.body.appendChild(printRoot);
  }
  const imgsHtml = imgDataUrls.length
    ? `<div class="print-imgs">${imgDataUrls.map((u) => `<img src="${u}" alt="" />`).join('')}</div>`
    : '';
  printRoot.innerHTML = `
    <article class="print-article">
      <h1 class="print-title">${escapeHTML(title)}</h1>
      <div class="print-meta">${escapeHTML(dateStr)}</div>
      ${imgsHtml}
      <div class="reader-body">${autoFormatReaderBody(body, false)}</div>
    </article>
  `;
  const prevTitle = document.title;
  document.title = sanitizeExportFilename(title);
  setTimeout(() => {
    window.print();
    setTimeout(() => { document.title = prevTitle; }, 600);
  }, 60);
}

async function exportSingleNote(id, format) {
  closeReaderExportMenu();
  const entry = getResolvedEntryForExport(id);
  if (!entry) { showToast('未找到该篇内容'); return; }
  const { title } = getExportTitleAndBody(entry);
  const baseName = `${sanitizeExportFilename(title)}-${parseEntryDateStr(entry.created_at)}`;

  if (format === 'md') {
    const md = buildNoteMarkdown(entry);
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    await saveExportBlobSmart(blob, `${baseName}.md`);
  } else if (format === 'docx') {
    const blob = buildNoteDocxBlob(entry);
    await saveExportBlobSmart(blob, `${baseName}.docx`);
  } else if (format === 'pdf') {
    await exportEntryAsPDF(entry);
  }
}

function toggleReaderExportMenu(ev) {
  if (ev) ev.stopPropagation();
  const menu = document.getElementById('readerExportMenu');
  if (!menu) return;
  menu.classList.toggle('open');
}

function closeReaderExportMenu() {
  document.getElementById('readerExportMenu')?.classList.remove('open');
}

document.addEventListener('click', (ev) => {
  const wrap = document.getElementById('readerExportWrap');
  if (wrap && !wrap.contains(ev.target)) closeReaderExportMenu();
});
