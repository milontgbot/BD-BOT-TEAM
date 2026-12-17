// mini-host: connect GitHub token -> pick repo -> Run / Stop / Restart
const express = require('express');
const session = require('express-session');
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

const { SESSION_SECRET = 'change-me', PORT = 4000 } = process.env;
const APPS_DIR = path.join(__dirname, 'apps');
fs.mkdirSync(APPS_DIR, { recursive: true });

const app = express();
app.use(express.urlencoded({ extended: true }));
app.use(session({ secret: SESSION_SECRET, resave: false, saveUninitialized: false }));

const run = (cmd, args, opts = {}) =>
  new Promise((resolve, reject) =>
    execFile(cmd, args, { maxBuffer: 20 * 1024 * 1024, ...opts }, (e, out, err) =>
      e ? reject(new Error(err || e.message)) : resolve(out + err)));

const safe = (s) => /^[A-Za-z0-9._-]+$/.test(s || '');
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const needLogin = (req, res, next) => (req.session.user ? next() : res.redirect('/'));
const gh = (url, token) =>
  fetch(url, { headers: { Authorization: `Bearer ${token}`, 'User-Agent': 'mini-host' } }).then((r) => r.json());
const cname = (user, repo) => `bot-${user}-${repo}`.toLowerCase();

const page = (body) => `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
<style>body{font-family:sans-serif;max-width:640px;margin:20px auto;padding:0 12px}
.card{border:1px solid #ccc;border-radius:8px;padding:10px;margin:8px 0}
button{padding:6px 12px;margin-right:4px}.run{background:#2da44e;color:#fff;border:0}
.stop{background:#cf222e;color:#fff;border:0}.rs{background:#bf8700;color:#fff;border:0}
.on{color:#2da44e}.off{color:#888}</style>${body}`;

// ---------- Connect with GitHub token ----------
app.get('/', async (req, res) => {
  if (!req.session.user)
    return res.send(page(`<h2>My Bot Hosting</h2>
      <form method="post" action="/connect">
        <p>GitHub Personal Access Token (repo permission):</p>
        <input name="token" type="password" size="40" required>
        <button class="run">Connect</button>
      </form>`));

  const repos = await gh('https://api.github.com/user/repos?per_page=100&sort=updated&affiliation=owner', req.session.token);
  const ps = await run('docker', ['ps', '--format', '{{.Names}}']).catch(() => '');
  const running = new Set(ps.split('\n'));
  const cards = (Array.isArray(repos) ? repos : []).map((r) => {
    const on = running.has(cname(req.session.user, r.name));
    return `<div class="card"><b>${esc(r.name)}</b>
      <span class="${on ? 'on' : 'off'}">${on ? '● running' : '○ stopped'}</span><br><br>
      <form method="post" action="/run/${esc(r.name)}" style="display:inline"><button class="run">Run</button></form>
      <form method="post" action="/restart/${esc(r.name)}" style="display:inline"><button class="rs">Restart</button></form>
      <form method="post" action="/stop/${esc(r.name)}" style="display:inline"><button class="stop">Stop</button></form>
      <a href="/logs/${esc(r.name)}">Logs</a> · <a href="/env/${esc(r.name)}">Env</a></div>`;
  });
  res.send(page(`<h2>Hi ${esc(req.session.user)}</h2>${cards.join('') || 'No repos found'}
    <p><a href="/logout">Disconnect</a></p>`));
});

app.post('/connect', async (req, res) => {
  const u = await gh('https://api.github.com/user', req.body.token).catch(() => ({}));
  if (!u.login) return res.status(401).send(page('Invalid token. <a href="/">Back</a>'));
  req.session.user = u.login;
  req.session.token = req.body.token;
  res.redirect('/');
});
app.get('/logout', (req, res) => req.session.destroy(() => res.redirect('/')));

// ---------- Run: clone/pull, build, start ----------
app.post('/run/:repo', needLogin, async (req, res) => {
  const { user, token } = req.session;
  const repo = req.params.repo;
  if (!safe(repo)) return res.sendStatus(400);
  const name = cname(user, repo);
  const dir = path.join(APPS_DIR, name);
  const envFile = path.join(APPS_DIR, `${name}.env`);
  if (!fs.existsSync(envFile)) fs.writeFileSync(envFile, '', { mode: 0o600 });
  try {
    fs.rmSync(dir, { recursive: true, force: true });
    await run('git', ['clone', '--depth', '1', `https://x-access-token:${token}@github.com/${user}/${repo}.git`, dir]);
    await run('docker', ['rm', '-f', name]).catch(() => {});
    const limits = ['--restart', 'unless-stopped', '--memory', '256m', '--cpus', '0.5', '--pids-limit', '200',
      '--env-file', envFile, '-e', 'PORT=3000'];
    if (fs.existsSync(path.join(dir, 'Dockerfile'))) {
      // repo ships its own Dockerfile
      await run('docker', ['build', '-t', name, dir]);
      await run('docker', ['run', '-d', '--name', name, ...limits, name]);
    } else {
      // plain Node.js repo
      await run('docker', ['run', '-d', '--name', name, ...limits, '-v', `${dir}:/app`, '-w', '/app',
        'node:20-alpine', 'sh', '-c', 'npm install --omit=dev && npm start']);
    }
    res.redirect('/');
  } catch (e) {
    res.status(500).send(page('<pre>' + esc(e.message.split(token).join('***')) + '</pre><a href="/">Back</a>'));
  }
});

// ---------- Stop / Restart / Logs / Env ----------
const own = (req, res, next) => {
  if (!safe(req.params.repo)) return res.sendStatus(400);
  req.cname = cname(req.session.user, req.params.repo);
  next();
};
app.post('/stop/:repo', needLogin, own, async (req, res) => {
  await run('docker', ['stop', req.cname]).catch(() => {});
  res.redirect('/');
});
app.post('/restart/:repo', needLogin, own, async (req, res) => {
  await run('docker', ['restart', req.cname]).catch(() => {});
  res.redirect('/');
});
app.get('/logs/:repo', needLogin, own, async (req, res) => {
  const out = await run('docker', ['logs', '--tail', '200', req.cname]).catch((e) => e.message);
  res.send(page('<pre style="white-space:pre-wrap">' + esc(out) + '</pre><a href="/">Back</a>'));
});
app.get('/env/:repo', needLogin, own, (req, res) => {
  const f = path.join(APPS_DIR, `${req.cname}.env`);
  const cur = fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '';
  res.send(page(`<h3>Env: ${esc(req.params.repo)}</h3>
    <form method="post"><textarea name="env" rows="8" style="width:100%" placeholder="PAGE_ACCESS_TOKEN=...&#10;VERIFY_TOKEN=...">${esc(cur)}</textarea>
    <br><button class="run">Save</button></form><p>Save করার পর Restart দিন।</p><a href="/">Back</a>`));
});
app.post('/env/:repo', needLogin, own, (req, res) => {
  fs.writeFileSync(path.join(APPS_DIR, `${req.cname}.env`), req.body.env || '', { mode: 0o600 });
  res.redirect('/');
});

app.listen(PORT, () => console.log('mini-host on ' + PORT));
