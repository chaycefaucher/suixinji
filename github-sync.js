function getGitHubConfig() {
  try {
    const raw = localStorage.getItem('suixinji_github_cfg');
    return raw ? JSON.parse(raw) : { repo: '', branch: 'main', key: '' };
  } catch (_) {
    return { repo: '', branch: 'main', key: '' };
  }
}

function hydrateGitHubConfigUI() {
  const cfg = getGitHubConfig();
  const r = document.getElementById('ghRepoInput');
  const b = document.getElementById('ghBranchInput');
  const t = document.getElementById('ghTokenInput');
  if (r) r.value = cfg.repo || '';
  if (b) b.value = cfg.branch || 'main';
  if (t) t.value = cfg.key || '';
}

function saveGitHubConfig() {
  const repo = (document.getElementById('ghRepoInput').value || '')
    .trim()
    .replace(/^https?:\/\/github\.com\//i, '')
    .replace(/\.git$/i, '')
    .replace(/^\/|\/$/g, '');
  const branch = (document.getElementById('ghBranchInput').value || '').trim() || 'main';
  const key = (document.getElementById('ghTokenInput').value || '').trim();
  if (!repo || !repo.includes('/') || !key) {
    showToast('请填写「用户名/私有仓库名」和 GitHub Token');
    return;
  }
  localStorage.setItem('suixinji_github_cfg', JSON.stringify({ repo, branch, key }));
  showToast('已保存配置，正在同步…');
  syncWithServer(true);
}

function utf8ToB64(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function b64ToUtf8(b64) {
  const bin = atob((b64 || '').replace(/\s/g, ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

function blobToB64(blob) {
  return new Promise((res) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result).split(',')[1] || '');
    r.readAsDataURL(blob);
  });
}

function b64ToBlob(b64, mime) {
  const bin = atob((b64 || '').replace(/\s/g, ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mime || 'image/webp' });
}

async function ghApiFetch(cfg, path, method = 'GET', bodyObj = null) {
  const base = 'https://api.github.com/repos/' + cfg.repo + '/contents/' + path;
  const url = method === 'GET' ? base + '?ref=' + encodeURIComponent(cfg.branch) + '&t=' + Date.now() : base;
  const opts = {
    method,
    headers: {
      'Accept': 'application/vnd.github+json',
      'Authorization': 'Bearer ' + cfg.key
    }
  };
  if (bodyObj) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(bodyObj);
  }
  return fetch(url, opts);
}

async function runGitHubBidirectionalSync(cfg, manual) {
  setSyncUI('syncing', 'GitHub 同步中…');
  try {
    let remoteEntries = [];
    let remoteSha = null;
    const getRes = await ghApiFetch(cfg, 'data/db.json', 'GET');
    if (getRes.ok) {
      const fileObj = await getRes.json();
      remoteSha = fileObj.sha;
      const parsed = JSON.parse(b64ToUtf8(fileObj.content));
      remoteEntries = parsed.entries || [];
    } else if (getRes.status !== 404) {
      throw new Error('HTTP ' + getRes.status);
    }

    const mergedMap = new Map();
    for (const e of remoteEntries) if (e && e.id) mergedMap.set(e.id, e);
    let needPush = (getRes.status === 404);
    for (const e of allEntries) {
      if (!e || !e.id) continue;
      const existing = mergedMap.get(e.id);
      if (!existing || (e.updated_at || '') > (existing.updated_at || '')) {
        mergedMap.set(e.id, e);
        needPush = true;
      }
    }
    const mergedList = Array.from(mergedMap.values())
      .sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''));

    for (const e of mergedList) await idbPut('entries', e);

    const existingRemoteMedia = new Set();
    const mediaListRes = await ghApiFetch(cfg, 'data/media', 'GET');
    if (mediaListRes.ok) {
      const listJson = await mediaListRes.json();
      if (Array.isArray(listJson)) {
        for (const f of listJson) if (f && f.name) existingRemoteMedia.add(f.name);
      }
    }

    const neededImgs = new Map();
    for (const e of mergedList) {
      if (!e.deleted_at) {
        for (const im of (e.images || [])) if (im.hash) neededImgs.set(im.hash, im);
      }
    }
    const isLocalHost = (location.hostname === '127.0.0.1' || location.hostname === 'localhost');
    const missingUpload = [];
    const missingDownload = [];
    for (const [hash, im] of neededImgs.entries()) {
      const ext = (im.mime || '').includes('webp') ? 'webp' : 'jpg';
      const fileName = hash + '.' + ext;
      let localRec = await idbGet('media', hash);
      if ((!localRec || !localRec.blob) && isLocalHost) {
        try {
          const r = await fetch('./api/media/' + hash);
          if (r.ok) {
            const blob = await r.blob();
            localRec = { hash, blob, mime: blob.type || im.mime || 'image/jpeg', size: blob.size };
            await idbPut('media', localRec);
          }
        } catch (_) {}
      }
      if (localRec && localRec.blob) {
        if (!existingRemoteMedia.has(fileName) && !existingRemoteMedia.has(hash + '.jpg') && !existingRemoteMedia.has(hash + '.webp')) {
          missingUpload.push({ hash, fileName, localRec });
        }
      } else if (existingRemoteMedia.has(fileName) || existingRemoteMedia.has(hash + '.jpg') || existingRemoteMedia.has(hash + '.webp')) {
        const actualName = existingRemoteMedia.has(fileName) ? fileName : (existingRemoteMedia.has(hash + '.jpg') ? hash + '.jpg' : hash + '.webp');
        missingDownload.push({ hash, fileName: actualName, mime: im.mime });
      }
    }

    let doneUp = 0;
    for (const item of missingUpload) {
      doneUp++;
      setSyncUI('syncing', `上传图片 ${doneUp}/${missingUpload.length}…`);
      const b64 = await blobToB64(item.localRec.blob);
      await ghApiFetch(cfg, 'data/media/' + item.fileName, 'PUT', {
        message: 'media: ' + item.hash.slice(0, 8),
        content: b64,
        branch: cfg.branch
      });
    }

    let doneDown = 0;
    for (const item of missingDownload) {
      doneDown++;
      setSyncUI('syncing', `拉取图片 ${doneDown}/${missingDownload.length}…`);
      const pull = await ghApiFetch(cfg, 'data/media/' + item.fileName, 'GET');
      if (pull.ok) {
        const f = await pull.json();
        const blob = b64ToBlob(f.content, item.mime || 'image/jpeg');
        await idbPut('media', { hash: item.hash, blob, mime: blob.type, size: blob.size });
      }
    }

    if (needPush) {
      const payload = { version: 1, updated_at: new Date().toISOString(), entries: mergedList };
      const putBody = {
        message: 'sync: ' + new Date().toISOString(),
        content: utf8ToB64(JSON.stringify(payload, null, 2)),
        branch: cfg.branch
      };
      if (remoteSha) putBody.sha = remoteSha;
      const putRes = await ghApiFetch(cfg, 'data/db.json', 'PUT', putBody);
      if (!putRes.ok) throw new Error('PUT ' + putRes.status);
    }

    await loadLocalEntries();
    renderAll();
    setSyncUI('synced', 'GitHub 已同步');
    if (manual) showToast('GitHub 双向同步完成');
  } catch (err) {
    setSyncUI('offline', '离线本地');
    if (manual) showToast('GitHub 同步失败，请检查仓库名或 Token 权限');
  }
}
