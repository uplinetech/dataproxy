const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

function hashPass(pass) {
  return crypto.createHash('sha256').update(String(pass)).digest('hex');
}

function randStr(len = 10) {
  return crypto.randomBytes(len).toString('base64url').slice(0, len);
}

function defaultDb() {
  return {
    settings: {
      vpsHost: process.env.VPS_HOST || '20.195.200.174',
      apkUrl: process.env.APK_URL || 'https://github.com/uplinetech/dataproxy/releases/download/debug-latest/app-debug.apk',
      defaultSocks5Port: 1080,
      defaultHttpPort: 8080,
      airplaneDelaySec: 4,
      adminUser: process.env.ADMIN_USER || 'admin',
      adminPassHash: hashPass(process.env.ADMIN_PASS || 'admin123'),
    },
    devices: [],
    users: [],
    logs: [],
    stats: { rotations: 0 },
  };
}

let db = defaultDb();
try {
  if (fs.existsSync(DB_FILE)) {
    const loaded = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    db = {
      ...defaultDb(),
      ...loaded,
      settings: { ...defaultDb().settings, ...(loaded.settings || {}) },
      stats: { ...defaultDb().stats, ...(loaded.stats || {}) },
    };
  }
} catch (e) {
  console.error('Erro ao carregar db.json:', e.message);
}

function saveDb() {
  try {
    fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
  } catch (e) {
    console.error('Erro ao salvar db.json:', e.message);
  }
}

function addLog(type, message) {
  db.logs.unshift({
    id: randStr(8),
    ts: new Date().toISOString(),
    type,
    message,
  });
  if (db.logs.length > 200) db.logs.length = 200;
  saveDb();
}

const sessions = new Map();
const pendingCommands = new Map();

function getSession(req) {
  const auth = req.headers['authorization'] || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!token) return null;
  const s = sessions.get(token);
  if (!s || Date.now() > s.exp) {
    sessions.delete(token);
    return null;
  }
  return s;
}

function sendJson(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
  });
  res.end(JSON.stringify(data));
}

function readBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (c) => { raw += c; if (raw.length > 2e6) req.destroy(); });
    req.on('end', () => {
      try { resolve(raw ? JSON.parse(raw) : {}); } catch { resolve({}); }
    });
  });
}

function buildLinks(d) {
  const host = d.publicHost || db.settings.vpsHost;
  const auth = `${d.username}:${d.password}@`;
  return {
    socks5: `socks5h://${auth}${host}:${d.socks5Port}`,
    http: `http://${auth}${host}:${d.httpPort}`,
    rotateUrl: `http://${db.settings.vpsHost}:3001/api/devices/${encodeURIComponent(d.id)}/rotate`,
  };
}

const DASHBOARD_HTML = `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>DataProxy — Painel de Controle</title>
<style>
  :root{--bg:#0b1120;--panel:#111827;--card:#1e293b;--border:#334155;--text:#e2e8f0;--muted:#94a3b8;--accent:#38bdf8;--primary:#2563eb;--ok:#16a34a;--warn:#ea580c;--danger:#dc2626}
  *{box-sizing:border-box}
  body{margin:0;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:var(--bg);color:var(--text)}
  .hidden{display:none!important}
  /* Login */
  .login-wrap{min-height:100vh;display:flex;align-items:center;justify-content:center;padding:20px}
  .login-box{width:100%;max-width:380px;background:var(--panel);border:1px solid var(--border);border-radius:16px;padding:28px}
  .login-box h1{margin:0 0 6px;font-size:22px;color:var(--accent)}
  .login-box p{margin:0 0 20px;color:var(--muted);font-size:13px}
  input,select,textarea{width:100%;padding:10px 12px;border-radius:8px;border:1px solid var(--border);background:var(--bg);color:var(--text);font-size:14px;outline:none}
  input:focus,select:focus{border-color:var(--accent)}
  label{display:block;font-size:12px;color:var(--muted);margin:12px 0 4px}
  .btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;border:0;border-radius:8px;padding:9px 14px;font-size:13px;font-weight:600;cursor:pointer;background:var(--primary);color:#fff;text-decoration:none}
  .btn:hover{filter:brightness(1.1)}
  .btn-ok{background:var(--ok)}.btn-warn{background:var(--warn)}.btn-danger{background:var(--danger)}.btn-ghost{background:var(--card);border:1px solid var(--border)}
  .btn-sm{padding:6px 10px;font-size:12px}
  /* Layout */
  .app{display:flex;min-height:100vh}
  .sidebar{width:240px;background:var(--panel);border-right:1px solid var(--border);padding:20px 14px;display:flex;flex-direction:column;gap:6px}
  .brand{font-size:18px;font-weight:700;color:var(--accent);padding:4px 10px 16px;border-bottom:1px solid var(--border);margin-bottom:8px}
  .nav{padding:10px 12px;border-radius:8px;cursor:pointer;color:var(--muted);font-size:14px;font-weight:500}
  .nav:hover,.nav.active{background:var(--card);color:var(--text)}
  .main{flex:1;padding:24px;overflow-x:auto}
  .topbar{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px;margin-bottom:20px}
  .stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:14px;margin-bottom:20px}
  .stat{background:var(--card);border:1px solid var(--border);border-radius:12px;padding:16px}
  .stat .k{font-size:12px;color:var(--muted)}
  .stat .v{font-size:26px;font-weight:700;margin-top:6px;color:var(--text)}
  .card{background:var(--card);border:1px solid var(--border);border-radius:12px;padding:16px;margin-bottom:14px}
  .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(330px,1fr));gap:14px}
  .mono{font-family:ui-monospace,monospace;font-size:12px;background:var(--bg);border:1px solid var(--border);padding:8px;border-radius:6px;word-break:break-all;margin:6px 0}
  .badge{display:inline-block;padding:2px 8px;border-radius:99px;font-size:11px;font-weight:700}
  .on{background:#14532d;color:#86efac}.off{background:#7f1d1d;color:#fca5a5}
  .row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
  table{width:100%;border-collapse:collapse;font-size:13px}
  th,td{padding:10px;border-bottom:1px solid var(--border);text-align:left}
  th{color:var(--muted);font-weight:600}
  .toast{position:fixed;bottom:20px;right:20px;background:#0f172a;border:1px solid var(--accent);color:var(--text);padding:12px 16px;border-radius:10px;font-size:13px;z-index:999}
  @media(max-width:780px){.app{flex-direction:column}.sidebar{width:100%;flex-direction:row;overflow-x:auto;border-right:0;border-bottom:1px solid var(--border)}.brand{display:none}}
</style>
</head>
<body>

<div id="loginView" class="login-wrap">
  <div class="login-box">
    <h1>DataProxy Panel</h1>
    <p>Controle completo de Proxies 4G/5G, Usuários e Senhas</p>
    <label>Usuário</label>
    <input id="loginUser" value="admin" />
    <label>Senha</label>
    <input id="loginPass" type="password" placeholder="admin123" onkeydown="if(event.key==='Enter')doLogin()" />
    <div id="loginErr" style="color:#f87171;font-size:12px;margin-top:8px"></div>
    <button class="btn" style="width:100%;margin-top:16px" onclick="doLogin()">Entrar no Painel</button>
  </div>
</div>

<div id="appView" class="app hidden">
  <aside class="sidebar">
    <div class="brand">DataProxy 5G</div>
    <div class="nav active" data-tab="overview" onclick="tab('overview')">Visão Geral</div>
    <div class="nav" data-tab="devices" onclick="tab('devices')">Celulares / Proxies</div>
    <div class="nav" data-tab="users" onclick="tab('users')">Usuários & Senhas</div>
    <div class="nav" data-tab="settings" onclick="tab('settings')">Configurações</div>
    <div class="nav" data-tab="logs" onclick="tab('logs')">Logs do Sistema</div>
    <div style="flex:1"></div>
    <a id="apkLinkSide" class="btn btn-ok btn-sm" href="#" target="_blank">Baixar APK</a>
    <button class="btn btn-ghost btn-sm" onclick="logout()">Sair</button>
  </aside>

  <main class="main">
    <div class="topbar">
      <h2 id="pageTitle" style="margin:0">Visão Geral</h2>
      <div class="row">
        <button class="btn btn-ghost btn-sm" onclick="refreshAll()">Atualizar</button>
      </div>
    </div>

    <!-- OVERVIEW -->
    <section id="tab-overview">
      <div class="stats">
        <div class="stat"><div class="k">Celulares Cadastrados</div><div class="v" id="stTotalDev">0</div></div>
        <div class="stat"><div class="k">Celulares Online</div><div class="v" id="stOnlineDev" style="color:#4ade80">0</div></div>
        <div class="stat"><div class="k">Usuários Ativos</div><div class="v" id="stUsers" style="color:#38bdf8">0</div></div>
        <div class="stat"><div class="k">Rotações de IP</div><div class="v" id="stRotations" style="color:#fb923c">0</div></div>
      </div>
      <div class="card">
        <h3 style="margin-top:0">Acesso Rápido & Endpoint da API</h3>
        <div class="mono"><b>Registro de APK (POST):</b> <span id="epReg"></span></div>
        <div class="mono"><b>Polling de Comandos (GET):</b> <span id="epCmd"></span></div>
        <div class="row" style="margin-top:10px">
          <button class="btn btn-sm" onclick="tab('devices')">Gerenciar Celulares</button>
          <button class="btn btn-ok btn-sm" onclick="tab('users')">Novo Usuário / Senha</button>
          <button class="btn btn-ghost btn-sm" onclick="exportBackup()">Exportar Backup JSON</button>
        </div>
      </div>
    </section>

    <!-- DEVICES -->
    <section id="tab-devices" class="hidden">
      <div class="card">
        <h3 style="margin-top:0">Adicionar Celular / Proxy Manualmente</h3>
        <div class="row">
          <input id="devName" placeholder="Nome (ex: Celular 01 - Vivo)" style="max-width:240px" />
          <input id="devCarrier" placeholder="Operadora (Vivo/Claro/TIM)" style="max-width:190px" />
          <input id="devSocks" type="number" value="1080" placeholder="SOCKS5" style="max-width:110px" />
          <input id="devHttp" type="number" value="8080" placeholder="HTTP" style="max-width:110px" />
          <button class="btn" onclick="addDevice()">+ Adicionar</button>
        </div>
      </div>
      <div id="devicesGrid" class="grid"></div>
    </section>

    <!-- USERS -->
    <section id="tab-users" class="hidden">
      <div class="card">
        <h3 style="margin-top:0">Criar Usuário & Senha de Proxy</h3>
        <div class="row">
          <input id="uName" placeholder="Usuário (ex: cliente01)" style="max-width:180px" />
          <input id="uPass" placeholder="Senha (vazio = gerar)" style="max-width:180px" />
          <select id="uDevice" style="max-width:220px"><option value="">Qualquer celular</option></select>
          <input id="uNote" placeholder="Observação / Limite" style="max-width:200px" />
          <button class="btn btn-ok" onclick="addUser()">+ Criar Usuário</button>
        </div>
      </div>
      <div class="card" style="overflow-x:auto">
        <table>
          <thead><tr><th>Usuário</th><th>Senha</th><th>Status</th><th>Celular</th><th>Obs</th><th>Ações</th></tr></thead>
          <tbody id="usersTable"></tbody>
        </table>
      </div>
    </section>

    <!-- SETTINGS -->
    <section id="tab-settings" class="hidden">
      <div class="card" style="max-width:600px">
        <h3 style="margin-top:0">Configurações Gerais</h3>
        <label>Host / IP Público da VPS</label>
        <input id="cfgHost" />
        <label>URL de Download do APK</label>
        <input id="cfgApk" />
        <label>Porta SOCKS5 padrão</label>
        <input id="cfgSocks" type="number" />
        <label>Porta HTTP padrão</label>
        <input id="cfgHttp" type="number" />
        <label>Tempo de Modo Avião (segundos)</label>
        <input id="cfgDelay" type="number" />
        <div class="row" style="margin-top:16px">
          <button class="btn" onclick="saveSettings()">Salvar Configurações</button>
        </div>
      </div>
      <div class="card" style="max-width:600px">
        <h3 style="margin-top:0">Alterar Senha do Admin</h3>
        <label>Nova senha do painel</label>
        <input id="newAdminPass" type="password" placeholder="Digite a nova senha" />
        <div class="row" style="margin-top:12px">
          <button class="btn btn-warn" onclick="changeAdminPass()">Atualizar Senha</button>
        </div>
      </div>
    </section>

    <!-- LOGS -->
    <section id="tab-logs" class="hidden">
      <div class="card">
        <div class="row" style="justify-content:space-between;margin-bottom:10px">
          <h3 style="margin:0">Histórico de Eventos</h3>
          <button class="btn btn-danger btn-sm" onclick="clearLogs()">Limpar Logs</button>
        </div>
        <table>
          <thead><tr><th>Data/Hora</th><th>Tipo</th><th>Mensagem</th></tr></thead>
          <tbody id="logsTable"></tbody>
        </table>
      </div>
    </section>
  </main>
</div>

<div id="toast" class="toast hidden"></div>

<script>
let TOKEN = localStorage.getItem('dp_token') || '';
let STATE = { devices: [], users: [], settings: {}, logs: [], stats: {} };

function toast(msg){
  const t = document.getElementById('toast');
  t.textContent = msg; t.classList.remove('hidden');
  clearTimeout(window._tt); window._tt = setTimeout(() => t.classList.add('hidden'), 2600);
}
function copy(txt){
  navigator.clipboard.writeText(txt).then(() => toast('Copiado!')).catch(() => prompt('Copie:', txt));
}
async function api(url, opts={}){
  opts.headers = { 'Content-Type':'application/json', ...(opts.headers||{}), ...(TOKEN?{Authorization:'Bearer '+TOKEN}:{}) };
  const r = await fetch(url, opts);
  if (r.status === 401 && url !== '/api/auth/login') { logout(); throw new Error('unauthorized'); }
  return r.json();
}
async function doLogin(){
  const username = document.getElementById('loginUser').value.trim();
  const password = document.getElementById('loginPass').value;
  const r = await api('/api/auth/login', { method:'POST', body: JSON.stringify({ username, password }) });
  if (r.ok && r.token) {
    TOKEN = r.token;
    localStorage.setItem('dp_token', TOKEN);
    document.getElementById('loginErr').textContent = '';
    showApp();
  } else {
    document.getElementById('loginErr').textContent = r.error || 'Usuário ou senha inválidos';
  }
}
function logout(){
  TOKEN = '';
  localStorage.removeItem('dp_token');
  document.getElementById('appView').classList.add('hidden');
  document.getElementById('loginView').classList.remove('hidden');
}
function showApp(){
  document.getElementById('loginView').classList.add('hidden');
  document.getElementById('appView').classList.remove('hidden');
  refreshAll();
}
function tab(name){
  document.querySelectorAll('main section').forEach(s => s.classList.add('hidden'));
  document.getElementById('tab-' + name).classList.remove('hidden');
  document.querySelectorAll('.nav').forEach(n => n.classList.toggle('active', n.dataset.tab === name));
  const titles = { overview:'Visão Geral', devices:'Celulares / Proxies', users:'Usuários & Senhas', settings:'Configurações', logs:'Logs do Sistema' };
  document.getElementById('pageTitle').textContent = titles[name] || name;
}
async function refreshAll(){
  const data = await api('/api/state');
  if (!data.ok) return;
  STATE = data;
  document.getElementById('stTotalDev').textContent = data.devices.length;
  document.getElementById('stOnlineDev').textContent = data.devices.filter(d => d.online).length;
  document.getElementById('stUsers').textContent = data.users.filter(u => u.active).length;
  document.getElementById('stRotations').textContent = data.stats.rotations || 0;
  document.getElementById('apkLinkSide').href = data.settings.apkUrl;
  const base = location.origin;
  document.getElementById('epReg').textContent = base + '/api/devices/register';
  document.getElementById('epCmd').textContent = base + '/api/devices/{ID}/command';

  // Settings
  document.getElementById('cfgHost').value = data.settings.vpsHost || '';
  document.getElementById('cfgApk').value = data.settings.apkUrl || '';
  document.getElementById('cfgSocks').value = data.settings.defaultSocks5Port || 1080;
  document.getElementById('cfgHttp').value = data.settings.defaultHttpPort || 8080;
  document.getElementById('cfgDelay').value = data.settings.airplaneDelaySec || 4;

  // Devices select
  const sel = document.getElementById('uDevice');
  sel.innerHTML = '<option value="">Qualquer celular</option>' + data.devices.map(d => '<option value="'+d.id+'">'+(d.name||d.id)+'</option>').join('');

  // Devices grid
  const grid = document.getElementById('devicesGrid');
  if (!data.devices.length) {
    grid.innerHTML = '<div class="card">Nenhum celular cadastrado. Adicione acima ou registre via APK.</div>';
  } else {
    grid.innerHTML = data.devices.map(d => \`
      <div class="card">
        <div class="row" style="justify-content:space-between">
          <strong>\${d.name || d.id}</strong>
          <span class="badge \${d.online?'on':'off'}">\${d.online?'ONLINE':'OFFLINE'}</span>
        </div>
        <div style="font-size:12px;color:#94a3b8;margin-top:6px">
          ID: \${d.id} | Operadora: \${d.carrier||'-'} | IP: \${d.ip||'-'} | Bateria: \${d.battery??'-'}%
        </div>
        <div class="mono"><b>SOCKS5:</b> \${d.links.socks5}</div>
        <div class="mono"><b>HTTP:</b> \${d.links.http}</div>
        <div class="row" style="margin-top:10px">
          <button class="btn btn-sm btn-warn" onclick="rotateDev('\${d.id}')">Rotacionar IP</button>
          <button class="btn btn-sm" onclick="copy('\${d.links.socks5}')">Copiar SOCKS5</button>
          <button class="btn btn-sm" onclick="copy('\${d.links.http}')">Copiar HTTP</button>
          <button class="btn btn-sm btn-ghost" onclick="regenDev('\${d.id}')">Nova Senha</button>
          <button class="btn btn-sm btn-danger" onclick="delDev('\${d.id}')">Excluir</button>
        </div>
      </div>
    \`).join('');
  }

  // Users table
  const tb = document.getElementById('usersTable');
  tb.innerHTML = data.users.map(u => {
    const dev = data.devices.find(d => d.id === u.deviceId);
    const host = (dev && dev.publicHost) || data.settings.vpsHost;
    const sp = dev ? dev.socks5Port : data.settings.defaultSocks5Port;
    const hp = dev ? dev.httpPort : data.settings.defaultHttpPort;
    const sLink = 'socks5h://' + u.username + ':' + u.password + '@' + host + ':' + sp;
    const hLink = 'http://' + u.username + ':' + u.password + '@' + host + ':' + hp;
    return \`<tr>
      <td><b>\${u.username}</b></td>
      <td><code>\${u.password}</code></td>
      <td><span class="badge \${u.active?'on':'off'}">\${u.active?'ATIVO':'INATIVO'}</span></td>
      <td>\${dev ? dev.name : 'Todos'}</td>
      <td>\${u.note || '-'}</td>
      <td>
        <div class="row">
          <button class="btn btn-sm" onclick="copy('\${sLink}')">SOCKS5</button>
          <button class="btn btn-sm" onclick="copy('\${hLink}')">HTTP</button>
          <button class="btn btn-sm btn-ghost" onclick="toggleUser('\${u.id}')">\${u.active?'Pausar':'Ativar'}</button>
          <button class="btn btn-sm btn-danger" onclick="delUser('\${u.id}')">Excluir</button>
        </div>
      </td>
    </tr>\`;
  }).join('') || '<tr><td colspan="6" style="color:#94a3b8">Nenhum usuário cadastrado.</td></tr>';

  // Logs table
  document.getElementById('logsTable').innerHTML = data.logs.map(l => \`
    <tr><td>\${new Date(l.ts).toLocaleString('pt-BR')}</td><td><b>\${l.type}</b></td><td>\${l.message}</td></tr>
  \`).join('') || '<tr><td colspan="3" style="color:#94a3b8">Sem logs ainda.</td></tr>';
}
async function addDevice(){
  const name = document.getElementById('devName').value.trim();
  const carrier = document.getElementById('devCarrier').value.trim();
  const socks5Port = Number(document.getElementById('devSocks').value || 1080);
  const httpPort = Number(document.getElementById('devHttp').value || 8080);
  if (!name) return toast('Informe o nome do celular');
  await api('/api/devices/register', { method:'POST', body: JSON.stringify({ name, carrier, socks5Port, httpPort }) });
  document.getElementById('devName').value = '';
  toast('Celular adicionado!');
  refreshAll();
}
async function rotateDev(id){
  await api('/api/devices/' + encodeURIComponent(id) + '/rotate', { method:'POST' });
  toast('Comando de rotação enviado!');
  refreshAll();
}
async function regenDev(id){
  await api('/api/devices/' + encodeURIComponent(id) + '/credentials', { method:'POST' });
  toast('Nova senha gerada!');
  refreshAll();
}
async function delDev(id){
  if (!confirm('Excluir este celular?')) return;
  await api('/api/devices/' + encodeURIComponent(id), { method:'DELETE' });
  toast('Celular removido');
  refreshAll();
}
async function addUser(){
  const username = document.getElementById('uName').value.trim();
  const password = document.getElementById('uPass').value.trim();
  const deviceId = document.getElementById('uDevice').value;
  const note = document.getElementById('uNote').value.trim();
  if (!username) return toast('Informe o usuário');
  await api('/api/users', { method:'POST', body: JSON.stringify({ username, password, deviceId, note }) });
  document.getElementById('uName').value = '';
  document.getElementById('uPass').value = '';
  document.getElementById('uNote').value = '';
  toast('Usuário criado!');
  refreshAll();
}
async function toggleUser(id){
  await api('/api/users/' + encodeURIComponent(id) + '/toggle', { method:'POST' });
  refreshAll();
}
async function delUser(id){
  if (!confirm('Excluir este usuário?')) return;
  await api('/api/users/' + encodeURIComponent(id), { method:'DELETE' });
  refreshAll();
}
async function saveSettings(){
  await api('/api/settings', { method:'POST', body: JSON.stringify({
    vpsHost: document.getElementById('cfgHost').value.trim(),
    apkUrl: document.getElementById('cfgApk').value.trim(),
    defaultSocks5Port: Number(document.getElementById('cfgSocks').value),
    defaultHttpPort: Number(document.getElementById('cfgHttp').value),
    airplaneDelaySec: Number(document.getElementById('cfgDelay').value),
  }) });
  toast('Configurações salvas!');
  refreshAll();
}
async function changeAdminPass(){
  const newPassword = document.getElementById('newAdminPass').value;
  if (newPassword.length < 4) return toast('Senha muito curta');
  await api('/api/settings/password', { method:'POST', body: JSON.stringify({ newPassword }) });
  document.getElementById('newAdminPass').value = '';
  toast('Senha do admin atualizada!');
}
async function clearLogs(){
  await api('/api/logs/clear', { method:'POST' });
  refreshAll();
}
function exportBackup(){
  const blob = new Blob([JSON.stringify(STATE, null, 2)], { type:'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'dataproxy-backup.json';
  a.click();
}
if (TOKEN) showApp();
</script>
</body>
</html>`;

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') return sendJson(res, 200, { ok: true });
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const p = url.pathname;

  if (req.method === 'GET' && p === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(DASHBOARD_HTML);
  }
  if (req.method === 'GET' && p === '/health') {
    return sendJson(res, 200, { ok: true, devices: db.devices.length, users: db.users.length, uptime: process.uptime() });
  }
  if (req.method === 'GET' && p === '/api/app/version') {
    return sendJson(res, 200, {
      ok: true,
      versionCode: Number(db.settings.appVersionCode || 1),
      versionName: db.settings.appVersionName || '1.5-pro',
      apkUrl: db.settings.apkUrl,
      notes: 'Atualização automática via DataProxy VPS',
    });
  }

  // Auth login
  if (req.method === 'POST' && p === '/api/auth/login') {
    const body = await readBody(req);
    if (body.username === db.settings.adminUser && hashPass(body.password) === db.settings.adminPassHash) {
      const token = randStr(32);
      sessions.set(token, { user: body.username, exp: Date.now() + 7 * 86400_000 });
      addLog('LOGIN', `Admin '${body.username}' entrou no painel`);
      return sendJson(res, 200, { ok: true, token });
    }
    return sendJson(res, 401, { ok: false, error: 'Usuário ou senha inválidos' });
  }

  // App login (email + password) -> registers device & returns SOCKS5/HTTP/rotateUrl
  if (req.method === 'POST' && p === '/api/app/login') {
    const body = await readBody(req);
    const email = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || '');
    if (!email || !password) {
      return sendJson(res, 400, { ok: false, error: 'Informe email e senha' });
    }
    let u = db.users.find((x) => (x.email && x.email.toLowerCase() === email) || x.username.toLowerCase() === email);
    if (!u) {
      u = {
        id: `usr-${randStr(6)}`,
        username: email,
        email,
        password,
        deviceId: body.deviceId || '',
        note: 'Criado via App',
        active: true,
        createdAt: new Date().toISOString(),
      };
      db.users.push(u);
      addLog('USER', `Usuário criado via App: ${email}`);
    } else if (u.password !== password) {
      return sendJson(res, 401, { ok: false, error: 'Senha incorreta' });
    } else if (!u.active) {
      return sendJson(res, 403, { ok: false, error: 'Usuário pausado pelo administrador' });
    }

    const id = body.deviceId || u.deviceId || `cel-${randStr(6)}`;
    let d = db.devices.find((x) => x.id === id);
    if (!d) {
      d = {
        id,
        name: body.deviceName || `Celular de ${email.split('@')[0]}`,
        carrier: body.carrier || '',
        ip: body.ip || '',
        battery: body.battery ?? null,
        publicHost: '',
        socks5Port: Number(body.socks5Port || db.settings.defaultSocks5Port),
        httpPort: Number(body.httpPort || db.settings.defaultHttpPort),
        username: u.username,
        password: u.password,
        email,
        lastSeen: Date.now(),
      };
      db.devices.push(d);
      addLog('DEVICE', `Celular registrado via login: ${d.name} (${email})`);
    } else {
      d.username = u.username;
      d.password = u.password;
      d.email = email;
      d.lastSeen = Date.now();
    }
    u.deviceId = d.id;
    saveDb();
    return sendJson(res, 200, { ok: true, user: { id: u.id, email }, device: { ...d, links: buildLinks(d) } });
  }

  // APK public endpoints
  if (req.method === 'POST' && p === '/api/devices/register') {
    const body = await readBody(req);
    const id = body.id || `cel-${randStr(6)}`;
    let d = db.devices.find((x) => x.id === id);
    if (!d) {
      d = {
        id,
        name: body.name || id,
        carrier: body.carrier || '',
        ip: body.ip || '',
        battery: body.battery ?? null,
        publicHost: body.publicHost || '',
        socks5Port: Number(body.socks5Port || db.settings.defaultSocks5Port),
        httpPort: Number(body.httpPort || db.settings.defaultHttpPort),
        username: body.username || `u_${randStr(5)}`,
        password: body.password || randStr(10),
        lastSeen: Date.now(),
      };
      db.devices.push(d);
      addLog('DEVICE', `Novo celular cadastrado: ${d.name} (${d.id})`);
    } else {
      Object.assign(d, {
        name: body.name ?? d.name,
        carrier: body.carrier ?? d.carrier,
        ip: body.ip ?? d.ip,
        battery: body.battery ?? d.battery,
        publicHost: body.publicHost ?? d.publicHost,
        socks5Port: Number(body.socks5Port || d.socks5Port),
        httpPort: Number(body.httpPort || d.httpPort),
        lastSeen: Date.now(),
      });
    }
    saveDb();
    return sendJson(res, 200, { ok: true, device: { ...d, links: buildLinks(d) } });
  }

  const mCmd = p.match(/^\/api\/devices\/([^/]+)\/command$/);
  if (req.method === 'GET' && mCmd) {
    const id = decodeURIComponent(mCmd[1]);
    const d = db.devices.find((x) => x.id === id);
    if (d) { d.lastSeen = Date.now(); saveDb(); }
    const cmd = pendingCommands.get(id) || null;
    if (cmd) pendingCommands.delete(id);
    return sendJson(res, 200, { ok: true, command: cmd });
  }

  // Protected routes
  if (!getSession(req)) return sendJson(res, 401, { ok: false, error: 'Não autenticado' });

  if (req.method === 'GET' && p === '/api/state') {
    const now = Date.now();
    const { adminPassHash, ...safeSettings } = db.settings;
    return sendJson(res, 200, {
      ok: true,
      settings: safeSettings,
      devices: db.devices.map((d) => ({ ...d, online: now - (d.lastSeen || 0) < 120_000, links: buildLinks(d) })),
      users: db.users,
      logs: db.logs,
      stats: db.stats,
    });
  }

  const mRotate = p.match(/^\/api\/devices\/([^/]+)\/rotate$/);
  if (req.method === 'POST' && mRotate) {
    const id = decodeURIComponent(mRotate[1]);
    const d = db.devices.find((x) => x.id === id);
    if (!d) return sendJson(res, 404, { error: 'device not found' });
    pendingCommands.set(id, { action: 'rotate', delaySec: db.settings.airplaneDelaySec, requestedAt: Date.now() });
    db.stats.rotations = (db.stats.rotations || 0) + 1;
    addLog('ROTATE', `Rotação de IP solicitada para ${d.name} (${d.id})`);
    return sendJson(res, 200, { ok: true, queued: 'rotate', id });
  }

  const mCreds = p.match(/^\/api\/devices\/([^/]+)\/credentials$/);
  if (req.method === 'POST' && mCreds) {
    const id = decodeURIComponent(mCreds[1]);
    const d = db.devices.find((x) => x.id === id);
    if (!d) return sendJson(res, 404, { error: 'device not found' });
    d.username = `u_${randStr(5)}`;
    d.password = randStr(10);
    addLog('CRED', `Credenciais renovadas para ${d.name}`);
    return sendJson(res, 200, { ok: true, links: buildLinks(d) });
  }

  const mDelDev = p.match(/^\/api\/devices\/([^/]+)$/);
  if (req.method === 'DELETE' && mDelDev) {
    const id = decodeURIComponent(mDelDev[1]);
    db.devices = db.devices.filter((x) => x.id !== id);
    addLog('DEVICE', `Celular removido: ${id}`);
    return sendJson(res, 200, { ok: true });
  }

  if (req.method === 'POST' && p === '/api/users') {
    const body = await readBody(req);
    const u = {
      id: `usr-${randStr(6)}`,
      username: body.username || `user_${randStr(4)}`,
      password: body.password || randStr(10),
      deviceId: body.deviceId || '',
      note: body.note || '',
      active: true,
      createdAt: new Date().toISOString(),
    };
    db.users.push(u);
    addLog('USER', `Usuário criado: ${u.username}`);
    return sendJson(res, 200, { ok: true, user: u });
  }

  const mToggleU = p.match(/^\/api\/users\/([^/]+)\/toggle$/);
  if (req.method === 'POST' && mToggleU) {
    const id = decodeURIComponent(mToggleU[1]);
    const u = db.users.find((x) => x.id === id);
    if (!u) return sendJson(res, 404, { error: 'user not found' });
    u.active = !u.active;
    addLog('USER', `Usuário ${u.username} ${u.active ? 'ativado' : 'pausado'}`);
    return sendJson(res, 200, { ok: true, user: u });
  }

  const mDelU = p.match(/^\/api\/users\/([^/]+)$/);
  if (req.method === 'DELETE' && mDelU) {
    const id = decodeURIComponent(mDelU[1]);
    db.users = db.users.filter((x) => x.id !== id);
    addLog('USER', `Usuário removido: ${id}`);
    return sendJson(res, 200, { ok: true });
  }

  if (req.method === 'POST' && p === '/api/settings') {
    const body = await readBody(req);
    Object.assign(db.settings, {
      vpsHost: body.vpsHost || db.settings.vpsHost,
      apkUrl: body.apkUrl || db.settings.apkUrl,
      defaultSocks5Port: Number(body.defaultSocks5Port || db.settings.defaultSocks5Port),
      defaultHttpPort: Number(body.defaultHttpPort || db.settings.defaultHttpPort),
      airplaneDelaySec: Number(body.airplaneDelaySec || db.settings.airplaneDelaySec),
    });
    addLog('CONFIG', 'Configurações gerais atualizadas');
    return sendJson(res, 200, { ok: true });
  }

  if (req.method === 'POST' && p === '/api/settings/password') {
    const body = await readBody(req);
    if (!body.newPassword || body.newPassword.length < 4) {
      return sendJson(res, 400, { error: 'Senha muito curta' });
    }
    db.settings.adminPassHash = hashPass(body.newPassword);
    addLog('SEC', 'Senha do administrador alterada');
    return sendJson(res, 200, { ok: true });
  }

  if (req.method === 'POST' && p === '/api/logs/clear') {
    db.logs = [];
    saveDb();
    return sendJson(res, 200, { ok: true });
  }

  sendJson(res, 404, { error: 'not found' });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`DataProxy Full Dashboard running on http://0.0.0.0:${PORT}`);
});
