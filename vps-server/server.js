const http = require('http');
const crypto = require('crypto');

const PORT = Number(process.env.PORT || 3000);
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || 'admin123';
const VPS_HOST = process.env.VPS_HOST || 'SEU_IP_DA_VPS';
const APK_URL = process.env.APK_URL || 'https://github.com/uplinetech/dataproxy/releases/download/debug-latest/app-debug.apk';

const devices = new Map();
const pendingCommands = new Map();

function randCred(len = 8) {
  return crypto.randomBytes(len).toString('base64url').slice(0, len);
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data, null, 2);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (c) => { raw += c; if (raw.length > 1e6) req.destroy(); });
    req.on('end', () => {
      try { resolve(raw ? JSON.parse(raw) : {}); } catch { resolve({}); }
    });
  });
}

function buildLinks(d) {
  const auth = `${d.username}:${d.password}@`;
  const host = d.publicHost || VPS_HOST;
  return {
    socks5: `socks5h://${auth}${host}:${d.socks5Port}`,
    http: `http://${auth}${host}:${d.httpPort}`,
    rotateUrl: `http://${VPS_HOST}:${PORT}/api/devices/${d.id}/rotate`,
  };
}

function dashboardHtml() {
  return `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>DataProxy Control Panel</title>
<style>
  body{font-family:system-ui,-apple-system,sans-serif;background:#0f172a;color:#e2e8f0;margin:0;padding:24px}
  .top{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px;margin-bottom:24px}
  h1{margin:0;font-size:22px;color:#38bdf8}
  .btn{background:#2563eb;color:#fff;border:0;padding:8px 14px;border-radius:8px;cursor:pointer;text-decoration:none;font-size:13px}
  .btn:hover{background:#1d4ed8}
  .btn-warn{background:#ea580c}.btn-warn:hover{background:#c2410c}
  .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(320px,1fr));gap:16px}
  .card{background:#1e293b;border:1px solid #334155;border-radius:12px;padding:16px}
  .badge{display:inline-block;padding:2px 8px;border-radius:99px;font-size:12px;background:#16a34a;color:#fff}
  .mono{font-family:ui-monospace,monospace;font-size:12px;background:#0f172a;padding:8px;border-radius:6px;word-break:break-all;margin:6px 0}
  .row{display:flex;gap:8px;margin-top:10px;flex-wrap:wrap}
</style>
</head>
<body>
  <div class="top">
    <h1>DataProxy — Painel de Controle 4G/5G</h1>
    <div class="row">
      <a class="btn" href="${APK_URL}">Baixar APK</a>
      <button class="btn" onclick="load()">Atualizar</button>
    </div>
  </div>
  <div id="list" class="grid">Carregando...</div>
<script>
async function load(){
  const r = await fetch('/api/devices');
  const data = await r.json();
  const el = document.getElementById('list');
  if(!data.devices.length){
    el.innerHTML = '<div class="card">Nenhum celular registrado ainda.<br><small>Envie POST /api/devices/register do APK.</small></div>';
    return;
  }
  el.innerHTML = data.devices.map(d => \`
    <div class="card">
      <div style="display:flex;justify-content:space-between;align-items:center">
        <strong>\${d.name || d.id}</strong>
        <span class="badge">\${d.online ? 'ONLINE' : 'OFFLINE'}</span>
      </div>
      <div style="font-size:12px;color:#94a3b8;margin-top:4px">
        Operadora: \${d.carrier || '-'} | IP Público: \${d.ip || '-'} | Bateria: \${d.battery ?? '-'}%
      </div>
      <div class="mono"><b>SOCKS5:</b> \${d.links.socks5}</div>
      <div class="mono"><b>HTTP:</b> \${d.links.http}</div>
      <div class="row">
        <button class="btn btn-warn" onclick="rotate('\${d.id}')">Rotacionar IP (Modo Avião)</button>
        <button class="btn" onclick="regen('\${d.id}')">Nova Senha</button>
      </div>
    </div>
  \`).join('');
}
async function rotate(id){
  await fetch('/api/devices/' + id + '/rotate', { method: 'POST' });
  alert('Comando de rotação enviado para ' + id);
}
async function regen(id){
  await fetch('/api/devices/' + id + '/credentials', { method: 'POST' });
  load();
}
load();
setInterval(load, 10000);
</script>
</body>
</html>`;
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') return sendJson(res, 200, { ok: true });
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const p = url.pathname;

  if (req.method === 'GET' && p === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(dashboardHtml());
  }

  if (req.method === 'GET' && p === '/health') {
    return sendJson(res, 200, { ok: true, devices: devices.size, uptime: process.uptime() });
  }

  if (req.method === 'GET' && p === '/api/devices') {
    const now = Date.now();
    const list = Array.from(devices.values()).map((d) => ({
      ...d,
      online: now - d.lastSeen < 60_000,
      links: buildLinks(d),
    }));
    return sendJson(res, 200, { devices: list });
  }

  if (req.method === 'POST' && p === '/api/devices/register') {
    const body = await readBody(req);
    const id = body.id || `cel-${randCred(6)}`;
    const prev = devices.get(id);
    const device = {
      id,
      name: body.name || prev?.name || id,
      carrier: body.carrier || prev?.carrier || '',
      ip: body.ip || prev?.ip || '',
      battery: body.battery ?? prev?.battery ?? null,
      publicHost: body.publicHost || prev?.publicHost || '',
      socks5Port: Number(body.socks5Port || prev?.socks5Port || 1080),
      httpPort: Number(body.httpPort || prev?.httpPort || 8080),
      username: body.username || prev?.username || `u_${randCred(5)}`,
      password: body.password || prev?.password || randCred(10),
      lastSeen: Date.now(),
    };
    devices.set(id, device);
    return sendJson(res, 200, { ok: true, device: { ...device, links: buildLinks(device) } });
  }

  const mRotate = p.match(/^\/api\/devices\/([^/]+)\/rotate$/);
  if (req.method === 'POST' && mRotate) {
    const id = decodeURIComponent(mRotate[1]);
    if (!devices.has(id)) return sendJson(res, 404, { error: 'device not found' });
    pendingCommands.set(id, { action: 'rotate', requestedAt: Date.now() });
    return sendJson(res, 200, { ok: true, queued: 'rotate', id });
  }

  const mCmd = p.match(/^\/api\/devices\/([^/]+)\/command$/);
  if (req.method === 'GET' && mCmd) {
    const id = decodeURIComponent(mCmd[1]);
    const cmd = pendingCommands.get(id) || null;
    if (cmd) pendingCommands.delete(id);
    if (devices.has(id)) devices.get(id).lastSeen = Date.now();
    return sendJson(res, 200, { ok: true, command: cmd });
  }

  const mCreds = p.match(/^\/api\/devices\/([^/]+)\/credentials$/);
  if (req.method === 'POST' && mCreds) {
    const id = decodeURIComponent(mCreds[1]);
    const d = devices.get(id);
    if (!d) return sendJson(res, 404, { error: 'device not found' });
    d.username = `u_${randCred(5)}`;
    d.password = randCred(10);
    return sendJson(res, 200, { ok: true, credentials: { username: d.username, password: d.password }, links: buildLinks(d) });
  }

  sendJson(res, 404, { error: 'not found' });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`DataProxy VPS Control Panel running on http://0.0.0.0:${PORT}`);
});
