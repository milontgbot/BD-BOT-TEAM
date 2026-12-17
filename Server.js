// actions-host: GitHub Actions-এ চলা বট হোস্টিং সাইট
// টোকেন দিয়ে কানেক্ট -> রিপো বাছাই -> Run / Stop / Restart
const express = require('express');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

const { SECRET, ENCRYPTION_KEY, ALLOWED_USERS = '', PORT = 4000 } = process.env;
if (!SECRET || !ENCRYPTION_KEY) throw new Error('SECRET and ENCRYPTION_KEY are required');

const MAX_PER_USER = 2;
const MAX_TOTAL = 40;
const allowed = ALLOWED_USERS.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);

const DATA_DIR = path.join(__dirname, 'data');
const APPS_DIR = path.join(__dirname, 'apps');
const STATE_FILE = path.join(DATA_DIR, 'state.enc');
fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(APPS_DIR, { recursive: true });

// ---------- এনক্রিপ্টেড state ----------
const KEY = crypto.createHash('sha256').update(ENCRYPTION_KEY).digest();
const enc = (text) => {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const data = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), data]).toString('base64');
};
const dec = (b64) => {
  const b = Buffer.from(b64, 'base64');
  const d = crypto.createDecipheriv('aes-256-gcm', KEY, b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
};

let state = { users: {} }; // users[login] = { token, bots: { repo: { env, want } } }
try { state = JSON.parse(dec(fs.readFileSync(STATE_FILE, 'utf8'))); } catch { /* নতুন state */ }
const save = () => {
  fs.writeFileSync(STATE_FILE + '.tmp', enc(JSON.stringify(state)));
  fs.renameSync(STATE_FILE + '.tmp', STATE_FILE);
};

// ---------- সেশন (cookie = login.signature) ----------
const sign = (login) => crypto.createHmac('sha256', SECRET).update(login).digest('hex');
const getUser = (req) => {
  const m = /(?:^|; )sid=([^;]+)/.exec(req.headers.cookie || '');
  if (!m) return null;
  const [login, sig] = decodeURIComponent(m[1]).split('.');
  if (!login || !sig) return null;
  const a = Buffer.from(sig), b = Buffer.from(sign(login));
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  return state.users[login] ? login : null;
};

// ---------- হেল্পার ----------
const run = (cmd, args, opts = {}) =>
  new Promise((resolve, reject) =>
    execFile(cmd, args, { maxBuffer: 20 * 1024 * 1024, ...opts }, (e, out, err) =>
      e ? reject(new Error(err || e.message)) : resolve(out + err)));
const safe = (s) => /^[A-Za-z0-9._-]+$/.test(s || '');
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const gh = (url, token) =>
  fetch(url, { headers: { Authorization: `Bearer ${token}`, 'User-Agent': 'actions-host' } }).then((r) => r.json());
const parseEnv = (text) => Object.fromEntries(
  (text || '').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#') && l.includes('='))
    .map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()]));

// ---------- বট প্রসেস ----------
const bots = new Map(); // "login/repo" -> { proc, logs, status }
const keyOf = (login, repo) => `${login}/${repo}`;
const addLog = (b, line) => { b.logs.push(line); if (b.logs.length > 300) b.logs.shift(); };

async function startBot(login, repo) {
  const key = keyOf(login, repo);
  if (bots.has(key)) return;
  const user = state.users[login];
  const b = { proc: null, logs: [], status: 'starting' };
  bots.set(key, b);
  const dir = path.join(APPS_DIR, login, repo);
  try {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    addLog(b, '> clone করা হচ্ছে...');
    await run('git', ['clone', '--depth', '1', `https://x-access-token:${user.token}@github.com/${login}/${repo}.git`, dir]);
    // টোকেন যেন বটের কোড পড়তে না পারে
    await run('git', ['remote', 'set-url', 'origin', `https://github.com/${login}/${repo}.git`], { cwd: dir });
    if (bots.get(key) !== b) return; // এর মধ্যে Stop চাপা হয়েছে
    addLog(b, '> npm install...');
    await run('npm', ['install', '--omit=dev', '--no-audit', '--no-fund'], { cwd: dir, timeout: 300000 });
    if (bots.get(key) !== b) return;
    // বটের কাছে সার্ভারের কোনো সিক্রেট যাবে না, শুধু ইউজারের নিজের env যাবে
    const env = {
      PATH: process.env.PATH, HOME: dir, NODE_ENV: 'production',
      NODE_OPTIONS: '--max-old-space-size=150', ...parseEnv(user.bots[repo]?.env),
    };
    const proc = spawn('npm', ['start'], { cwd: dir, env, detached: true });
    b.proc = proc; b.status = 'running';
    addLog(b, '> বট চালু হয়েছে');
    proc.stdout.on('data', (d) => d.toString().split('\n').filter(Boolean).forEach((l) => addLog(b, l)));
    proc.stderr.on('data', (d) => d.toString().split('\n').filter(Boolean).forEach((l) => addLog(b, l)));
    proc.on('exit', (code) => {
      addLog(b, `> বট বন্ধ হয়েছে (code ${code})`);
      if (bots.get(key) === b) bots.delete(key);
    });
  } catch (e) {
    addLog(b, 'ERROR: ' + e.message.split(user.token).join('***'));
    b.status = 'failed';
  }
}

function stopBot(login, repo) {
  const key = keyOf(login, repo);
  const b = bots.get(key);
  if (!b) return;
  bots.delete(key);
  if (b.proc) { try { process.kill(-b.proc.pid, 'SIGTERM'); } catch { /* আগেই বন্ধ */ } }
}

// ---------- ওয়েব ----------
const page = (body) => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>body{font-family:sans-serif;max-width:640px;margin:20px auto;padding:0 12px}
.card{border:1px solid #ccc;border-radius:8px;padding:10px;margin:8px 0}
button{padding:6px 12px;margin-right:4px;border:0;border-radius:4px;color:#fff;background:#555}
.run{background:#2da44e}.stop{background:#cf222e}.rs{background:#bf8700}
.on{color:#2da44e}.off{color:#888}.wait{color:#bf8700}</style>${body}`;

const app = express();
app.use(express.urlencoded({ extended: true }));
const need = (req, res, next) => { req.login = getUser(req); return req.login ? next() : res.redirect('/'); };
const repoOk = (req, res, next) => (safe(req.params.repo) ? next() : res.sendStatus(400));

app.get('/health', (req, res) => res.send('ok'));

app.get('/', async (req, res) => {
  const login = getUser(req);
  if (!login)
    return res.send(page(`<h2>My Bot Hosting</h2>
      <form method="post" action="/connect">
        <p>GitHub Personal Access Token (repo permission):</p>
        <input name="token" type="password" size="40" required>
        <button class="run">Connect</button>
      </form>`));
  const repos = await gh('https://api.github.com/user/repos?per_page=100&sort=updated&affiliation=owner', state.users[login].token);
  const cards = (Array.isArray(repos) ? repos : []).map((r) => {
    const b = bots.get(keyOf(login, r.name));
    const st = !b ? '<span class="off">○ stopped</span>'
      : b.status === 'running' ? '<span class="on">● running</span>'
      : b.status === 'starting' ? '<span class="wait">… starting</span>' : '<span class="stop" style="background:none">✕ failed</span>';
    const n = esc(r.name);
    return `<div class="card"><b>${n}</b> ${st}<br><br>
      <form method="post" action="/run/${n}" style="display:inline"><button class="run">Run</button></form>
      <form method="post" action="/restart/${n}" style="display:inline"><button class="rs">Restart</button></form>
      <form method="post" action="/stop/${n}" style="display:inline"><button class="stop">Stop</button></form>
      <a href="/logs/${n}">Logs</a> · <a href="/env/${n}">Env</a></div>`;
  });
  res.send(page(`<h2>Hi ${esc(login)}</h2>${cards.join('') || 'কোনো রিপো পাওয়া যায়নি'}<p><a href="/logout">Disconnect</a></p>`));
});

app.post('/connect', async (req, res) => {
  const token = String(req.body.token || '').trim();
  const u = await gh('https://api.github.com/user', token).catch(() => ({}));
  if (!u.login) return res.status(401).send(page('Token ঠিক নয়। <a href="/">আবার চেষ্টা</a>'));
  if (allowed.length && !allowed.includes(u.login.toLowerCase()))
    return res.status(403).send(page('এই সাইট ব্যবহারের অনুমতি নেই।'));
  state.users[u.login] = { bots: {}, ...state.users[u.login], token };
  save();
  res.setHeader('Set-Cookie', `sid=${encodeURIComponent(u.login + '.' + sign(u.login))}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=2592000`);
  res.redirect('/');
});
app.get('/logout', (req, res) => { res.setHeader('Set-Cookie', 'sid=; Max-Age=0; Path=/'); res.redirect('/'); });

app.post('/run/:repo', need, repoOk, (req, res) => {
  const { login } = req; const repo = req.params.repo;
  const user = state.users[login];
  const mine = [...bots.keys()].filter((k) => k.startsWith(login + '/')).length;
  if (!bots.has(keyOf(login, repo)) && (mine >= MAX_PER_USER || bots.size >= MAX_TOTAL))
    return res.status(429).send(page('বট চালানোর সীমা শেষ। <a href="/">Back</a>'));
  user.bots[repo] = { env: '', ...user.bots[repo], want: 'running' };
  save();
  startBot(login, repo);
  res.redirect('/');
});
app.post('/stop/:repo', need, repoOk, (req, res) => {
  const b = state.users[req.login].bots[req.params.repo];
  if (b) { b.want = 'stopped'; save(); }
  stopBot(req.login, req.params.repo);
  res.redirect('/');
});
app.post('/restart/:repo', need, repoOk, async (req, res) => {
  stopBot(req.login, req.params.repo);
  const user = state.users[req.login];
  user.bots[req.params.repo] = { env: '', ...user.bots[req.params.repo], want: 'running' };
  save();
  setTimeout(() => startBot(req.login, req.params.repo), 1500);
  res.redirect('/');
});
app.get('/logs/:repo', need, repoOk, (req, res) => {
  const b = bots.get(keyOf(req.login, req.params.repo));
  res.send(page(`<h3>Logs</h3><pre style="white-space:pre-wrap">${esc(b ? b.logs.join('\n') : 'বট চলছে না')}</pre><a href="/logs/${esc(req.params.repo)}">Refresh</a> · <a href="/">Back</a>`));
});
app.get('/env/:repo', need, repoOk, (req, res) => {
  const cur = state.users[req.login].bots[req.params.repo]?.env || '';
  res.send(page(`<h3>Env: ${esc(req.params.repo)}</h3>
    <form method="post"><textarea name="env" rows="8" style="width:100%" placeholder="KEY=VALUE">${esc(cur)}</textarea><br>
    <button class="run">Save</button></form><p>Save করার পর Restart দিন।</p><a href="/">Back</a>`));
});
app.post('/env/:repo', need, repoOk, (req, res) => {
  const user = state.users[req.login];
  user.bots[req.params.repo] = { want: 'stopped', ...user.bots[req.params.repo], env: req.body.env || '' };
  save();
  res.redirect('/');
});

app.listen(PORT, async () => {
  console.log('actions-host on ' + PORT);
  // নতুন রান শুরু হলে আগে চলা বটগুলো আবার চালু
  for (const [login, u] of Object.entries(state.users))
    for (const [repo, b] of Object.entries(u.bots || {}))
      if (b.want === 'running' && safe(repo)) { startBot(login, repo); await new Promise((r) => setTimeout(r, 3000)); }
});
