'use strict';
/*
 * MILON HOSTING v2.0.0
 * Zero-dependency Node.js server (Node >= 18).
 * - Admin approval (approve / reject / disable)
 * - Username+password, GitHub token and GitHub OAuth login
 * - Direct bot runner: GitHub repo, cookie/appstate, Telegram token
 * Secrets are encrypted at rest (AES-256-GCM) and never sent to the browser.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');
const { URL } = require('url');

// ---------- .env loader (does not override real environment) ----------
(function loadDotEnv() {
  const file = path.join(__dirname, '.env');
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m || line.trim().startsWith('#')) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (!(m[1] in process.env)) process.env[m[1]] = v;
  }
})();

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
const PUBLIC_DIR = path.join(__dirname, 'public');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const BASE_URL = (process.env.BASE_URL || '').replace(/\/$/, '');
const ADMIN_USERNAME = (process.env.ADMIN_USERNAME || 'admin').toLowerCase();
const ADMIN_GITHUB_LOGINS = (process.env.ADMIN_GITHUB_LOGINS || '')
  .split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
const GITHUB_CLIENT_ID = process.env.GITHUB_CLIENT_ID || '';
const GITHUB_CLIENT_SECRET = process.env.GITHUB_CLIENT_SECRET || '';
const ALLOW_LOCAL_REPOS = process.env.ALLOW_LOCAL_REPOS === 'true';
const SESSION_DAYS = 7;

fs.mkdirSync(path.join(DATA_DIR, 'logs'), { recursive: true });
fs.mkdirSync(path.join(DATA_DIR, 'bots'), { recursive: true });

// ---------- Encryption key ----------
function getEncryptionKey() {
  const fromEnv = process.env.ENCRYPTION_KEY || '';
  if (fromEnv) {
    if (/^[0-9a-fA-F]{64}$/.test(fromEnv)) return Buffer.from(fromEnv, 'hex');
    return crypto.createHash('sha256').update(fromEnv).digest();
  }
  const keyFile = path.join(DATA_DIR, '.encryption-key');
  if (fs.existsSync(keyFile)) {
    const hex = fs.readFileSync(keyFile, 'utf8').trim();
    if (/^[0-9a-fA-F]{64}$/.test(hex)) return Buffer.from(hex, 'hex');
  }
  const key = crypto.randomBytes(32);
  fs.writeFileSync(keyFile, key.toString('hex'), { mode: 0o600 });
  console.log('[MILON] New encryption key created at data/.encryption-key — BACK THIS UP with data/db.json');
  return key;
}
const ENC_KEY = getEncryptionKey();

function encryptSecret(plain) {
  if (plain === null || plain === undefined || plain === '') return null;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', ENC_KEY, iv);
  const data = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [iv, tag, data].map(b => b.toString('base64')).join('.');
}
function decryptSecret(enc) {
  if (!enc) return '';
  try {
    const [iv, tag, data] = enc.split('.').map(s => Buffer.from(s, 'base64'));
    const decipher = crypto.createDecipheriv('aes-256-gcm', ENC_KEY, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  } catch {
    return '';
  }
}

// ---------- Database (JSON file, atomic writes) ----------
let db = { users: [], bots: [], sessions: [], audit: [] };
function loadDb() {
  if (!fs.existsSync(DB_FILE)) return;
  try {
    const parsed = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    db = { users: [], bots: [], sessions: [], audit: [], ...parsed };
  } catch (e) {
    const backup = DB_FILE + '.corrupt-' + Date.now();
    fs.copyFileSync(DB_FILE, backup);
    console.error(`[MILON] db.json was corrupt; backed up to ${backup}. Starting with an empty database.`);
  }
}
let saveTimer = null;
function saveDb() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const tmp = DB_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(db, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, DB_FILE);
  }, 30);
}
function saveDbNow() {
  clearTimeout(saveTimer);
  const tmp = DB_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, DB_FILE);
}
loadDb();

function audit(actor, action, detail) {
  db.audit.unshift({ id: crypto.randomUUID(), at: new Date().toISOString(), actor: actor || 'system', action, detail: detail || '' });
  db.audit = db.audit.slice(0, 500);
  saveDb();
}

// ---------- Passwords / sessions ----------
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}
function verifyPassword(password, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, hash] = stored.split(':');
  const candidate = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hash, 'hex');
  return candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
}
const sha256 = s => crypto.createHash('sha256').update(s).digest('hex');

function createSession(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  db.sessions = db.sessions.filter(s => new Date(s.expiresAt) > new Date());
  db.sessions.push({
    id: crypto.randomUUID(),
    tokenHash: sha256(token),
    userId,
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + SESSION_DAYS * 864e5).toISOString(),
  });
  saveDb();
  return token;
}
function sessionCookie(req, token, clear) {
  const secure = process.env.COOKIE_SECURE === 'true' ||
    (process.env.COOKIE_SECURE !== 'false' && (req.headers['x-forwarded-proto'] === 'https' || BASE_URL.startsWith('https://')));
  const parts = [
    `mh_session=${clear ? '' : token}`,
    'Path=/', 'HttpOnly', 'SameSite=Lax',
    `Max-Age=${clear ? 0 : SESSION_DAYS * 86400}`,
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}
function getSessionUser(req) {
  const cookie = req.headers.cookie || '';
  const match = cookie.match(/(?:^|;\s*)mh_session=([a-f0-9]{64})/);
  if (!match) return null;
  const hash = sha256(match[1]);
  const session = db.sessions.find(s => s.tokenHash === hash && new Date(s.expiresAt) > new Date());
  if (!session) return null;
  return db.users.find(u => u.id === session.userId) || null;
}

// ---------- Seed admin ----------
(function ensureAdmin() {
  if (db.users.some(u => u.role === 'admin')) return;
  let password = process.env.ADMIN_PASSWORD || '';
  let generated = false;
  if (!password) {
    password = crypto.randomBytes(12).toString('base64url');
    generated = true;
  }
  const admin = {
    id: crypto.randomUUID(),
    username: ADMIN_USERNAME,
    displayName: 'Admin',
    passwordHash: hashPassword(password),
    role: 'admin',
    status: 'approved',
    github: null,
    createdAt: new Date().toISOString(),
    lastLoginAt: null,
  };
  db.users.push(admin);
  saveDbNow();
  if (generated) {
    const file = path.join(DATA_DIR, 'INITIAL_ADMIN_PASSWORD.txt');
    fs.writeFileSync(file,
      `MILON HOSTING initial admin login\nUsername: ${ADMIN_USERNAME}\nPassword: ${password}\n\nLog in and change this password immediately (Settings). Then delete this file.\n`,
      { mode: 0o600 });
    console.log(`[MILON] Admin account created: username="${ADMIN_USERNAME}". Initial password saved to data/INITIAL_ADMIN_PASSWORD.txt`);
  } else {
    console.log(`[MILON] Admin account created: username="${ADMIN_USERNAME}" (password from ADMIN_PASSWORD).`);
  }
})();

// ---------- Helpers ----------
function publicUser(u) {
  if (!u) return null;
  return {
    id: u.id, username: u.username, displayName: u.displayName,
    role: u.role, status: u.status, createdAt: u.createdAt, lastLoginAt: u.lastLoginAt,
    hasPassword: !!u.passwordHash,
    github: u.github ? { login: u.github.login, avatar: u.github.avatar, htmlUrl: u.github.htmlUrl } : null,
  };
}
const runtime = new Map(); // botId -> { child, telegramAbort, startedAt, restartTimer, stopping }
function publicBot(b) {
  const owner = db.users.find(u => u.id === b.ownerId);
  const rt = runtime.get(b.id);
  return {
    id: b.id, ownerId: b.ownerId, ownerName: owner ? owner.username : '(deleted)',
    name: b.name, type: b.type, repoUrl: b.repoUrl, branch: b.branch,
    startCommand: b.startCommand, status: b.status, desiredRunning: !!b.desiredRunning,
    pid: rt && rt.child ? rt.child.pid : null, port: b.port,
    autoRestart: !!b.autoRestart, updateOnStart: !!b.updateOnStart,
    hasCookie: !!b.cookieEnc, hasTelegramToken: !!b.telegramTokenEnc,
    hasGithubToken: !!b.githubTokenEnc, hasEnv: !!b.envEnc,
    createdAt: b.createdAt, updatedAt: b.updatedAt, lastStartedAt: b.lastStartedAt,
    lastExit: b.lastExit || null, restartCount: b.restartCount || 0,
    telegramUsername: b.telegramUsername || null,
  };
}
function redact(text, bot) {
  let out = String(text);
  out = out.replace(/\b\d{5,}:[A-Za-z0-9_-]{20,}\b/g, '***TELEGRAM_TOKEN***');
  out = out.replace(/\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{10,}\b/g, '***GITHUB_TOKEN***');
  out = out.replace(/\bgithub_pat_[A-Za-z0-9_]{10,}\b/g, '***GITHUB_TOKEN***');
  if (bot) {
    for (const enc of [bot.telegramTokenEnc, bot.githubTokenEnc]) {
      const secret = decryptSecret(enc);
      if (secret && secret.length > 6) out = out.split(secret).join('***');
    }
    try {
      const env = JSON.parse(decryptSecret(bot.envEnc) || '{}');
      for (const [k, v] of Object.entries(env)) {
        if (v && String(v).length > 6 && /secret|token|password|passwd|api[_-]?key|cookie|auth|session/i.test(k)) {
          out = out.split(String(v)).join('***');
        }
      }
    } catch { /* ignore */ }
  }
  return out;
}
function botLog(bot, message) {
  const file = path.join(DATA_DIR, 'logs', `${bot.id}.log`);
  const line = `[${new Date().toISOString()}] ${redact(message, bot)}\n`;
  try {
    fs.appendFileSync(file, line);
    const size = fs.statSync(file).size;
    if (size > 2 * 1024 * 1024) {
      const content = fs.readFileSync(file, 'utf8');
      fs.writeFileSync(file, content.slice(-512 * 1024));
    }
  } catch { /* logging must never crash the panel */ }
}
function readBotLogs(bot, tail) {
  const file = path.join(DATA_DIR, 'logs', `${bot.id}.log`);
  if (!fs.existsSync(file)) return '';
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  return lines.slice(-Math.min(Math.max(tail || 300, 10), 2000)).join('\n');
}

// ---------- GitHub API ----------
async function githubApi(token, apiPath, options = {}) {
  let res;
  try {
    res = await fetch(`https://api.github.com${apiPath}`, {
      ...options,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'MILON-HOSTING',
        ...(options.headers || {}),
      },
      signal: AbortSignal.timeout(20000),
    });
  } catch {
    const err = new Error('GitHub-এ connect করা যায়নি (network/timeout)। একটু পরে আবার চেষ্টা করুন।');
    err.status = 400;
    throw err;
  }
  let data = null;
  try { data = await res.json(); } catch { /* empty body */ }
  if (!res.ok) {
    const msg = (data && data.message) || `GitHub API error (${res.status})`;
    const err = new Error(res.status === 401 ? 'GitHub token invalid or expired.' :
      res.status === 403 ? `GitHub refused the request: ${msg} (rate limit or missing permission)` : msg);
    err.status = res.status;
    throw err;
  }
  return data;
}

// Upsert a user from a verified GitHub profile. Returns { user, isNew }.
function upsertGithubUser(ghUser, token, linkToUser) {
  let user = linkToUser ||
    db.users.find(u => u.github && u.github.id === ghUser.id) ||
    null;
  let isNew = false;
  if (!user) {
    isNew = true;
    const login = String(ghUser.login).toLowerCase();
    let username = login;
    if (db.users.some(u => u.username === username)) username = `gh_${login}`;
    const isAdmin = ADMIN_GITHUB_LOGINS.includes(login);
    user = {
      id: crypto.randomUUID(),
      username,
      displayName: ghUser.name || ghUser.login,
      passwordHash: null,
      role: isAdmin ? 'admin' : 'user',
      status: isAdmin ? 'approved' : 'pending',
      github: null,
      createdAt: new Date().toISOString(),
      lastLoginAt: null,
    };
    db.users.push(user);
    audit(user.username, 'register_github', `GitHub @${ghUser.login} requested access (status: ${user.status})`);
  }
  user.github = {
    id: ghUser.id, login: ghUser.login,
    avatar: ghUser.avatar_url, htmlUrl: ghUser.html_url,
    tokenEnc: encryptSecret(token),
  };
  if (ADMIN_GITHUB_LOGINS.includes(String(ghUser.login).toLowerCase())) {
    user.role = 'admin';
    if (user.status === 'pending') user.status = 'approved';
  }
  saveDb();
  return { user, isNew };
}
function statusBlockMessage(user) {
  if (user.status === 'pending') return 'আপনার অ্যাকাউন্ট admin approval-এর অপেক্ষায় আছে। Admin approve করলে login করতে পারবেন।';
  if (user.status === 'rejected') return 'আপনার request admin reject করেছেন।';
  if (user.status === 'disabled') return 'আপনার অ্যাকাউন্ট disabled করা হয়েছে। Admin-এর সাথে যোগাযোগ করুন।';
  return 'Access denied.';
}

// ---------- Bot runner ----------
function botDir(bot) { return path.join(DATA_DIR, 'bots', bot.id); }
function repoDir(bot) { return path.join(botDir(bot), 'repo'); }

function normalizeRepoUrl(input) {
  const raw = String(input || '').trim();
  if (!raw) return '';
  if (/^[\w.-]+\/[\w.-]+$/.test(raw)) return `https://github.com/${raw}.git`;
  if (ALLOW_LOCAL_REPOS && (raw.startsWith('/') || raw.startsWith('file://'))) return raw;
  if (/^git@github\.com:[\w.-]+\/[\w.-]+(\.git)?$/.test(raw)) {
    return 'https://github.com/' + raw.slice('git@github.com:'.length).replace(/\.git$/, '') + '.git';
  }
  let u;
  try { u = new URL(raw); } catch { throw new Error('Repo URL ঠিক নয়। Example: owner/repo অথবা https://github.com/owner/repo'); }
  if (u.protocol !== 'https:') throw new Error('শুধু https:// repo URL allowed।');
  if (u.username || u.password) throw new Error('Repo URL-এর ভিতরে token/password দেবেন না — আলাদা GitHub Token field ব্যবহার করুন।');
  const host = u.hostname.toLowerCase();
  if (host === 'localhost' || host === '::1' || /^127\./.test(host) || /^10\./.test(host) ||
      /^192\.168\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host) || host.endsWith('.local')) {
    throw new Error('Local/private network-এর repo URL allowed নয়।');
  }
  return raw.endsWith('.git') ? raw : raw + '.git';
}
function parseEnvText(text) {
  const env = {};
  for (const line of String(text || '').split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const idx = t.indexOf('=');
    if (idx < 1) throw new Error(`Env line ঠিক নয়: "${t.slice(0, 40)}" — KEY=VALUE format ব্যবহার করুন।`);
    const key = t.slice(0, idx).trim();
    let value = t.slice(idx + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw new Error(`Env key ঠিক নয়: ${key}`);
    if (['ENCRYPTION_KEY', 'ADMIN_PASSWORD', 'GITHUB_CLIENT_SECRET'].includes(key)) {
      throw new Error(`${key} panel-এর secret, bot env-তে দেওয়া যাবে না।`);
    }
    env[key] = value;
  }
  return env;
}
function runCommand(bot, command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd || repoDir(bot),
      env: options.env || process.env,
      shell: !!options.shell,
    });
    let out = '';
    const onData = chunk => {
      const text = chunk.toString();
      out += text;
      if (out.length > 200000) out = out.slice(-100000);
      if (options.log !== false) {
        for (const line of text.split(/\r?\n/)) if (line.trim()) botLog(bot, line);
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`Command timeout: ${command} ${args.join(' ')}`));
    }, options.timeout || 10 * 60 * 1000);
    child.on('error', err => { clearTimeout(timer); reject(err); });
    child.on('close', code => {
      clearTimeout(timer);
      if (code === 0) resolve(out);
      else reject(new Error(`${command} failed (exit ${code}). শেষ লাইন: ${redact(out.trim().split('\n').slice(-3).join(' | '), bot)}`));
    });
  });
}
// Git credentials via askpass so the token never lands in argv, logs or .git/config.
function gitEnv(bot, token) {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
  if (!token) return env;
  const askpass = path.join(botDir(bot), 'askpass.sh');
  fs.mkdirSync(botDir(bot), { recursive: true });
  fs.writeFileSync(askpass,
    '#!/bin/sh\ncase "$1" in *Username*) echo "x-access-token";; *) echo "$MH_GIT_TOKEN";; esac\n',
    { mode: 0o700 });
  env.GIT_ASKPASS = askpass;
  env.MH_GIT_TOKEN = token;
  return env;
}
async function prepareRepo(bot) {
  const dir = repoDir(bot);
  const owner = db.users.find(u => u.id === bot.ownerId);
  const token = decryptSecret(bot.githubTokenEnc) ||
    (owner && owner.github ? decryptSecret(owner.github.tokenEnc) : '');
  const env = gitEnv(bot, token);
  const branch = bot.branch || 'main';
  fs.mkdirSync(botDir(bot), { recursive: true });

  if (!fs.existsSync(path.join(dir, '.git'))) {
    if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
    bot.status = 'cloning'; saveDb();
    botLog(bot, `Cloning ${bot.repoUrl} (branch: ${branch}) ...`);
    try {
      await runCommand(bot, 'git', ['clone', '--depth', '1', '--branch', branch, bot.repoUrl, dir],
        { cwd: botDir(bot), env, timeout: 5 * 60 * 1000 });
    } catch (e) {
      // Branch may not exist (default could be master) — retry with repo default branch.
      botLog(bot, `Branch "${branch}" দিয়ে clone হয়নি, default branch দিয়ে আবার চেষ্টা করছি...`);
      if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
      await runCommand(bot, 'git', ['clone', '--depth', '1', bot.repoUrl, dir],
        { cwd: botDir(bot), env, timeout: 5 * 60 * 1000 });
    }
  } else if (bot.updateOnStart) {
    botLog(bot, 'Pulling latest code...');
    try {
      await runCommand(bot, 'git', ['-C', dir, 'fetch', '--depth', '1', 'origin', branch], { env, timeout: 3 * 60 * 1000 });
      await runCommand(bot, 'git', ['-C', dir, 'reset', '--hard', 'FETCH_HEAD'], { env, timeout: 60 * 1000 });
    } catch (e) {
      botLog(bot, `Pull failed (পুরোনো code দিয়েই চালাচ্ছি): ${e.message}`);
    }
  }
  // Cookie / appstate file injection (600 permissions, inside the bot folder only)
  const cookie = decryptSecret(bot.cookieEnc);
  if (cookie) {
    fs.writeFileSync(path.join(dir, 'appstate.json'), cookie, { mode: 0o600 });
    fs.writeFileSync(path.join(dir, 'cookies.txt'), cookie, { mode: 0o600 });
    botLog(bot, 'Cookie/appstate injected as appstate.json + cookies.txt');
  }
  await installDependencies(bot);
}
async function installDependencies(bot) {
  const dir = repoDir(bot);
  const hashFile = path.join(botDir(bot), 'install.hash');
  const hashOf = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  const pkg = path.join(dir, 'package.json');
  const req = path.join(dir, 'requirements.txt');
  let wanted = '';
  if (fs.existsSync(pkg)) wanted += 'node:' + hashOf(pkg) + ';';
  if (fs.existsSync(req)) wanted += 'py:' + hashOf(req) + ';';
  if (!wanted) return;
  const previous = fs.existsSync(hashFile) ? fs.readFileSync(hashFile, 'utf8') : '';
  const nodeModulesMissing = fs.existsSync(pkg) && !fs.existsSync(path.join(dir, 'node_modules'));
  if (previous === wanted && !nodeModulesMissing) return;

  bot.status = 'installing'; saveDb();
  if (fs.existsSync(pkg)) {
    botLog(bot, 'Installing Node dependencies (npm install)...');
    await runCommand(bot, 'npm', ['install', '--legacy-peer-deps', '--no-audit', '--no-fund'],
      { timeout: 10 * 60 * 1000, env: { ...process.env, CI: 'true' } });
  }
  if (fs.existsSync(req)) {
    const venv = path.join(botDir(bot), 'venv');
    if (!fs.existsSync(path.join(venv, 'bin', 'python'))) {
      botLog(bot, 'Creating Python venv...');
      await runCommand(bot, 'python3', ['-m', 'venv', venv], { cwd: botDir(bot), timeout: 3 * 60 * 1000 });
    }
    botLog(bot, 'Installing Python dependencies (pip install)...');
    await runCommand(bot, path.join(venv, 'bin', 'pip'),
      ['install', '--disable-pip-version-check', '-r', 'requirements.txt'], { timeout: 10 * 60 * 1000 });
  }
  fs.writeFileSync(hashFile, wanted);
}
function detectStartCommand(bot) {
  const dir = repoDir(bot);
  const pkgFile = path.join(dir, 'package.json');
  if (fs.existsSync(pkgFile)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8'));
      if (pkg.scripts && pkg.scripts.start) return 'npm start';
      if (pkg.main && fs.existsSync(path.join(dir, pkg.main))) return `node ${pkg.main}`;
    } catch { botLog(bot, 'WARN: package.json parse করা যায়নি।'); }
  }
  for (const f of ['index.js', 'main.js', 'app.js', 'bot.js', 'server.js']) {
    if (fs.existsSync(path.join(dir, f))) return `node ${f}`;
  }
  const venvPy = path.join(botDir(bot), 'venv', 'bin', 'python');
  const py = fs.existsSync(venvPy) ? venvPy : 'python3';
  for (const f of ['main.py', 'app.py', 'bot.py', 'index.py']) {
    if (fs.existsSync(path.join(dir, f))) return `${py} ${f}`;
  }
  return '';
}
function botProcessEnv(bot) {
  // Clean environment: panel secrets (ENCRYPTION_KEY, ADMIN_PASSWORD, OAuth
  // secret, GitHub tokens) are deliberately NOT passed to bot code.
  const env = {
    PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin',
    HOME: botDir(bot),
    LANG: process.env.LANG || 'C.UTF-8',
    NODE_ENV: 'production',
    PORT: String(bot.port || 10000),
    BOT_NAME: bot.name,
  };
  try { Object.assign(env, JSON.parse(decryptSecret(bot.envEnc) || '{}')); } catch { /* ignore */ }
  const tg = decryptSecret(bot.telegramTokenEnc);
  if (tg) { env.TELEGRAM_BOT_TOKEN = tg; env.BOT_TOKEN = tg; }
  const cookie = decryptSecret(bot.cookieEnc);
  if (cookie) {
    env.APPSTATE = cookie;
    env.COOKIE = cookie;
    env.APPSTATE_PATH = path.join(repoDir(bot), 'appstate.json');
    env.COOKIE_PATH = path.join(repoDir(bot), 'cookies.txt');
  }
  return env;
}

// Built-in Telegram bot: token দিলেই সরাসরি চলে (echo + /start /help /ping).
async function runBuiltinTelegram(bot, rt) {
  const token = decryptSecret(bot.telegramTokenEnc);
  const api = async (method, params) => {
    const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params || {}),
      signal: rt.telegramAbort ? rt.telegramAbort.signal : AbortSignal.timeout(35000),
    });
    const data = await res.json().catch(() => null);
    if (!data || !data.ok) throw new Error((data && data.description) || `Telegram API error (${res.status})`);
    return data.result;
  };
  const me = await api('getMe');
  bot.telegramUsername = me.username;
  bot.status = 'running'; bot.lastStartedAt = new Date().toISOString(); saveDb();
  botLog(bot, `Telegram bot @${me.username} online (built-in runner). /start /help /ping + echo mode.`);
  let offset = 0;
  while (!rt.stopping) {
    try {
      rt.telegramAbort = new AbortController();
      const updates = await api('getUpdates', { offset, timeout: 25, allowed_updates: ['message'] });
      for (const update of updates) {
        offset = update.update_id + 1;
        const msg = update.message;
        if (!msg || !msg.text) continue;
        const text = msg.text.trim();
        botLog(bot, `TG @${(msg.from && msg.from.username) || msg.from.id}: ${text.slice(0, 200)}`);
        let reply;
        if (text === '/start') reply = `👋 হ্যালো! আমি ${bot.name}। MILON HOSTING থেকে চলছি।\n/help লিখলে command list পাবেন।`;
        else if (text === '/help') reply = 'Commands:\n/start — শুরু\n/ping — bot online আছে কিনা\n/help — এই list\nঅন্য যেকোনো message পাঠালে আমি echo করব।';
        else if (text === '/ping') reply = '🏓 Pong! Bot online আছে।';
        else reply = text;
        rt.telegramAbort = new AbortController();
        await api('sendMessage', { chat_id: msg.chat.id, text: reply.slice(0, 4000) });
      }
    } catch (e) {
      if (rt.stopping) break;
      botLog(bot, `Telegram polling error: ${e.message} — 5s পরে আবার চেষ্টা...`);
      await new Promise(r => setTimeout(r, 5000));
    }
  }
}

async function startBot(bot) {
  const existing = runtime.get(bot.id);
  if (existing && (existing.child || existing.telegramRunning)) throw new Error('Bot already running.');
  if (bot.status === 'cloning' || bot.status === 'installing' || bot.status === 'starting') {
    throw new Error('Bot is already starting, একটু অপেক্ষা করুন।');
  }
  bot.desiredRunning = true;
  bot.status = 'starting';
  bot.updatedAt = new Date().toISOString();
  saveDb();
  const rt = { child: null, stopping: false, startedAt: Date.now(), telegramAbort: null, telegramRunning: false, restartTimer: null };
  runtime.set(bot.id, rt);
  try {
    // Telegram token only (no repo) => built-in runner.
    if (bot.type === 'telegram' && !bot.repoUrl) {
      rt.telegramRunning = true;
      runBuiltinTelegram(bot, rt)
        .catch(e => { botLog(bot, `Telegram bot error: ${e.message}`); })
        .finally(() => {
          rt.telegramRunning = false;
          if (!rt.stopping && bot.desiredRunning) scheduleAutoRestart(bot);
          else if (bot.status === 'running') { bot.status = 'stopped'; saveDb(); }
        });
      return;
    }
    if (!bot.repoUrl) throw new Error('Repo URL নেই। Cookie bot-এর জন্য repo লাগবে — শুধু cookie দিয়ে code ছাড়া bot চলবে না।');
    await prepareRepo(bot);
    if (rt.stopping) { bot.status = 'stopped'; saveDb(); return; }
    const command = (bot.startCommand || '').trim() || detectStartCommand(bot);
    if (!command) {
      throw new Error('Start command খুঁজে পাইনি। package.json-এ "start" script, অথবা index.js / main.py থাকতে হবে — নয়তো Start Command field-এ নিজে লিখুন।');
    }
    botLog(bot, `Starting: ${command} (PORT=${bot.port})`);
    const child = spawn(command, {
      cwd: repoDir(bot),
      env: botProcessEnv(bot),
      shell: true,
      detached: true,
    });
    rt.child = child;
    bot.status = 'running';
    bot.lastStartedAt = new Date().toISOString();
    bot.updatedAt = bot.lastStartedAt;
    saveDb();
    const onData = chunk => {
      for (const line of chunk.toString().split(/\r?\n/)) if (line.trim()) botLog(bot, line);
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('error', err => botLog(bot, `Process error: ${err.message}`));
    child.on('close', (code, signal) => {
      const ranMs = Date.now() - rt.startedAt;
      bot.lastExit = { code, signal: signal || null, at: new Date().toISOString() };
      botLog(bot, `Bot stopped (exit code: ${code}${signal ? ', signal: ' + signal : ''}, ran ${Math.round(ranMs / 1000)}s)`);
      rt.child = null;
      if (ranMs > 60000) bot.restartCount = 0;
      if (!rt.stopping && bot.desiredRunning && bot.autoRestart) {
        bot.status = 'error';
        saveDb();
        scheduleAutoRestart(bot);
      } else {
        bot.status = rt.stopping ? 'stopped' : (code === 0 ? 'stopped' : 'error');
        if (!rt.stopping) bot.desiredRunning = false;
        saveDb();
      }
    });
  } catch (e) {
    bot.status = 'error';
    bot.desiredRunning = false;
    bot.lastExit = { error: e.message, at: new Date().toISOString() };
    saveDb();
    botLog(bot, `START FAILED: ${e.message}`);
    runtime.delete(bot.id);
    throw e;
  }
}
function scheduleAutoRestart(bot) {
  const rt = runtime.get(bot.id) || { stopping: false };
  bot.restartCount = (bot.restartCount || 0) + 1;
  if (bot.restartCount > 5) {
    bot.status = 'error';
    bot.desiredRunning = false;
    saveDb();
    botLog(bot, 'Auto-restart বন্ধ: পরপর 5 বার crash করেছে। Logs দেখে fix করে manually start করুন।');
    return;
  }
  const delay = Math.min(3000 * Math.pow(2, bot.restartCount - 1), 60000);
  botLog(bot, `Auto-restart ${bot.restartCount}/5 in ${Math.round(delay / 1000)}s...`);
  saveDb();
  rt.restartTimer = setTimeout(() => {
    runtime.delete(bot.id);
    if (bot.desiredRunning) startBot(bot).catch(() => {});
  }, delay);
  runtime.set(bot.id, rt);
}
async function stopBot(bot) {
  const rt = runtime.get(bot.id);
  bot.desiredRunning = false;
  bot.restartCount = 0;
  if (rt) {
    rt.stopping = true;
    if (rt.restartTimer) clearTimeout(rt.restartTimer);
    if (rt.telegramAbort) { try { rt.telegramAbort.abort(); } catch { /* ignore */ } }
    if (rt.child) {
      const child = rt.child;
      botLog(bot, 'Stopping bot (SIGTERM)...');
      try { process.kill(-child.pid, 'SIGTERM'); } catch { try { child.kill('SIGTERM'); } catch { /* ignore */ } }
      await new Promise(resolve => {
        const killer = setTimeout(() => {
          try { process.kill(-child.pid, 'SIGKILL'); } catch { /* ignore */ }
          resolve();
        }, 5000);
        child.once('close', () => { clearTimeout(killer); resolve(); });
        if (child.exitCode !== null) { clearTimeout(killer); resolve(); }
      });
    }
  }
  bot.status = 'stopped';
  bot.updatedAt = new Date().toISOString();
  saveDb();
  runtime.delete(bot.id);
  botLog(bot, 'Bot stopped by user/admin.');
}
function assignPort() {
  const used = new Set(db.bots.map(b => b.port));
  for (let p = 10000; p < 20000; p++) if (!used.has(p)) return p;
  return 10000 + Math.floor(Math.random() * 9000);
}

// ---------- HTTP layer ----------
const rateBuckets = new Map();
function rateLimit(req, key, max, windowMs) {
  const ip = req.socket.remoteAddress || 'unknown';
  const id = `${key}:${ip}`;
  const now = Date.now();
  const bucket = (rateBuckets.get(id) || []).filter(t => now - t < windowMs);
  bucket.push(now);
  rateBuckets.set(id, bucket);
  return bucket.length <= max;
}
function sendJson(res, status, obj, extraHeaders) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    ...(extraHeaders || {}),
  });
  res.end(body);
}
function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', chunk => {
      size += chunk.length;
      if (size > 2 * 1024 * 1024) { reject(new Error('Request too large (max 2MB).')); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(new Error('Invalid JSON body.')); }
    });
    req.on('error', reject);
  });
}
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };
function serveStatic(req, res, pathname) {
  const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const file = path.resolve(PUBLIC_DIR, rel);
  if (!file.startsWith(PUBLIC_DIR) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    return sendJson(res, 404, { error: 'Not found' });
  }
  const body = fs.readFileSync(file);
  res.writeHead(200, {
    'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
    'Content-Length': body.length,
    'Cache-Control': 'no-cache',
  });
  res.end(body);
}
function baseUrl(req) {
  if (BASE_URL) return BASE_URL;
  const proto = req.headers['x-forwarded-proto'] || 'http';
  return `${proto}://${req.headers.host}`;
}
const oauthStates = new Map();

function validateBotInput(body, existing) {
  const name = String(body.name || (existing && existing.name) || '').trim();
  if (name.length < 2 || name.length > 60) throw new Error('Bot name 2–60 character হতে হবে।');
  const type = ['repo', 'telegram', 'cookie'].includes(body.type) ? body.type : (existing ? existing.type : 'repo');
  const repoUrl = body.repoUrl !== undefined ? normalizeRepoUrl(body.repoUrl) : (existing ? existing.repoUrl : '');
  const branch = String(body.branch || (existing && existing.branch) || 'main').trim();
  if (!/^[A-Za-z0-9._/-]+$/.test(branch) || branch.includes('..')) throw new Error('Branch name ঠিক নয়।');
  const startCommand = String(body.startCommand !== undefined ? body.startCommand : (existing ? existing.startCommand : '')).trim();
  if (startCommand.length > 300) throw new Error('Start command too long.');
  const telegramToken = String(body.telegramToken || '').trim();
  if (telegramToken && !/^\d{5,}:[A-Za-z0-9_-]{20,}$/.test(telegramToken)) {
    throw new Error('Telegram bot token format ঠিক নয়। BotFather থেকে পাওয়া token দিন (123456:ABC-...).');
  }
  const cookie = String(body.cookie || '');
  if (cookie.length > 500000) throw new Error('Cookie/appstate too large (max 500KB).');
  if (cookie.trim().startsWith('[') || cookie.trim().startsWith('{')) {
    try { JSON.parse(cookie); } catch { throw new Error('Cookie/appstate JSON parse হচ্ছে না — পুরো valid JSON paste করুন।'); }
  }
  const hasTelegram = telegramToken || (existing && existing.telegramTokenEnc);
  const hasCookie = cookie || (existing && existing.cookieEnc);
  if (type === 'telegram' && !hasTelegram) throw new Error('Telegram bot-এর জন্য bot token লাগবে।');
  if (type === 'cookie' && !hasCookie) throw new Error('Cookie bot-এর জন্য cookie/appstate লাগবে।');
  if (type === 'cookie' && !repoUrl) throw new Error('Cookie bot-এর জন্য repo লাগবে — শুধু cookie দিয়ে code ছাড়া bot চলবে না।');
  if (type === 'repo' && !repoUrl) throw new Error('Repo bot-এর জন্য repo URL লাগবে।');
  let envEnc = existing ? existing.envEnc : null;
  if (body.env !== undefined && String(body.env).trim() !== '') {
    envEnc = encryptSecret(JSON.stringify(parseEnvText(body.env)));
  } else if (body.env !== undefined && existing && body.clearEnv) {
    envEnc = null;
  }
  return {
    name, type, repoUrl, branch, startCommand,
    autoRestart: body.autoRestart !== undefined ? !!body.autoRestart : (existing ? existing.autoRestart : true),
    updateOnStart: body.updateOnStart !== undefined ? !!body.updateOnStart : (existing ? existing.updateOnStart : true),
    telegramTokenEnc: telegramToken ? encryptSecret(telegramToken) : (existing ? existing.telegramTokenEnc : null),
    cookieEnc: cookie ? encryptSecret(cookie) : (existing ? existing.cookieEnc : null),
    githubTokenEnc: String(body.githubToken || '').trim()
      ? encryptSecret(String(body.githubToken).trim())
      : (existing ? existing.githubTokenEnc : null),
    envEnc,
  };
}

async function handleApi(req, res, url) {
  const pathname = url.pathname;
  const method = req.method;
  const user = getSessionUser(req);
  const requireUser = () => {
    if (!user) { sendJson(res, 401, { error: 'Login required.' }); return false; }
    if (user.status !== 'approved') { sendJson(res, 403, { error: statusBlockMessage(user), status: user.status }); return false; }
    return true;
  };
  const requireAdmin = () => {
    if (!requireUser()) return false;
    if (user.role !== 'admin') { sendJson(res, 403, { error: 'Admin only.' }); return false; }
    return true;
  };
  let body = {};
  if (method === 'POST' || method === 'PATCH' || method === 'PUT') {
    // CSRF guard: cookie-authenticated mutations must come from our own JS.
    if (req.headers['x-requested-with'] !== 'XMLHttpRequest') {
      return sendJson(res, 403, { error: 'Bad request origin.' });
    }
    body = await readJsonBody(req);
  }

  // ---- public ----
  if (pathname === '/api/health') return sendJson(res, 200, { ok: true, name: 'MILON HOSTING', version: '2.0.0' });
  if (pathname === '/api/config') {
    return sendJson(res, 200, { githubOAuthEnabled: !!(GITHUB_CLIENT_ID && GITHUB_CLIENT_SECRET), version: '2.0.0' });
  }
  if (pathname === '/api/me') {
    if (!user) return sendJson(res, 401, { user: null });
    return sendJson(res, 200, { user: publicUser(user) });
  }

  // ---- auth ----
  if (pathname === '/api/auth/register' && method === 'POST') {
    if (!rateLimit(req, 'register', 10, 15 * 60 * 1000)) return sendJson(res, 429, { error: 'Too many attempts. পরে আবার চেষ্টা করুন।' });
    const username = String(body.username || '').trim().toLowerCase();
    const password = String(body.password || '');
    const displayName = String(body.displayName || username).trim().slice(0, 60);
    if (!/^[a-z0-9_.-]{3,32}$/.test(username)) return sendJson(res, 400, { error: 'Username 3–32 character, শুধু a-z 0-9 _ . - allowed।' });
    if (password.length < 8) return sendJson(res, 400, { error: 'Password কমপক্ষে 8 character হতে হবে।' });
    if (db.users.some(u => u.username === username)) return sendJson(res, 409, { error: 'এই username আগেই নেওয়া হয়েছে।' });
    const newUser = {
      id: crypto.randomUUID(), username, displayName,
      passwordHash: hashPassword(password),
      role: 'user', status: 'pending', github: null,
      createdAt: new Date().toISOString(), lastLoginAt: null,
    };
    db.users.push(newUser);
    audit(username, 'register', 'Account request created (pending approval)');
    saveDb();
    return sendJson(res, 201, {
      ok: true, status: 'pending',
      message: '✅ Request পাঠানো হয়েছে! Admin approve করলেই এই username/password দিয়ে login করতে পারবেন।',
    });
  }
  if (pathname === '/api/auth/login' && method === 'POST') {
    if (!rateLimit(req, 'login', 20, 15 * 60 * 1000)) return sendJson(res, 429, { error: 'Too many attempts. পরে আবার চেষ্টা করুন।' });
    const username = String(body.username || '').trim().toLowerCase();
    const found = db.users.find(u => u.username === username);
    if (!found || !verifyPassword(String(body.password || ''), found.passwordHash)) {
      return sendJson(res, 401, { error: 'Username বা password ভুল।' });
    }
    if (found.status !== 'approved') return sendJson(res, 403, { error: statusBlockMessage(found), status: found.status });
    found.lastLoginAt = new Date().toISOString();
    const token = createSession(found.id);
    audit(found.username, 'login', 'Password login');
    return sendJson(res, 200, { user: publicUser(found) }, { 'Set-Cookie': sessionCookie(req, token) });
  }
  if (pathname === '/api/auth/github-token' && method === 'POST') {
    if (!rateLimit(req, 'ghtoken', 20, 15 * 60 * 1000)) return sendJson(res, 429, { error: 'Too many attempts. পরে আবার চেষ্টা করুন।' });
    const token = String(body.token || '').trim();
    if (!token) return sendJson(res, 400, { error: 'GitHub token দিন।' });
    const ghUser = await githubApi(token, '/user');
    const { user: ghAccount, isNew } = upsertGithubUser(ghUser, token, null);
    if (ghAccount.status !== 'approved') {
      return sendJson(res, 403, {
        error: isNew
          ? `✅ GitHub @${ghUser.login} দিয়ে request পাঠানো হয়েছে! Admin approve করলে আবার token দিয়ে login করুন।`
          : statusBlockMessage(ghAccount),
        status: ghAccount.status,
      });
    }
    ghAccount.lastLoginAt = new Date().toISOString();
    const session = createSession(ghAccount.id);
    audit(ghAccount.username, 'login_github_token', `GitHub @${ghUser.login}`);
    return sendJson(res, 200, { user: publicUser(ghAccount) }, { 'Set-Cookie': sessionCookie(req, session) });
  }
  if (pathname === '/api/auth/connect-github-token' && method === 'POST') {
    if (!requireUser()) return;
    const token = String(body.token || '').trim();
    if (!token) return sendJson(res, 400, { error: 'GitHub token দিন।' });
    const ghUser = await githubApi(token, '/user');
    const clash = db.users.find(u => u.id !== user.id && u.github && u.github.id === ghUser.id);
    if (clash) return sendJson(res, 409, { error: `GitHub @${ghUser.login} অন্য অ্যাকাউন্টের সাথে connected।` });
    upsertGithubUser(ghUser, token, user);
    audit(user.username, 'connect_github', `GitHub @${ghUser.login}`);
    return sendJson(res, 200, { user: publicUser(user) });
  }
  if (pathname === '/api/auth/logout' && method === 'POST') {
    const cookie = req.headers.cookie || '';
    const match = cookie.match(/(?:^|;\s*)mh_session=([a-f0-9]{64})/);
    if (match) {
      db.sessions = db.sessions.filter(s => s.tokenHash !== sha256(match[1]));
      saveDb();
    }
    return sendJson(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(req, '', true) });
  }
  if (pathname === '/api/auth/change-password' && method === 'POST') {
    if (!requireUser()) return;
    const next = String(body.newPassword || '');
    if (next.length < 8) return sendJson(res, 400, { error: 'নতুন password কমপক্ষে 8 character হতে হবে।' });
    if (user.passwordHash && !verifyPassword(String(body.currentPassword || ''), user.passwordHash)) {
      return sendJson(res, 401, { error: 'Current password ভুল।' });
    }
    user.passwordHash = hashPassword(next);
    db.sessions = db.sessions.filter(s => s.userId !== user.id);
    const token = createSession(user.id);
    const initialFile = path.join(DATA_DIR, 'INITIAL_ADMIN_PASSWORD.txt');
    if (fs.existsSync(initialFile)) fs.rmSync(initialFile);
    audit(user.username, 'change_password', '');
    saveDb();
    return sendJson(res, 200, { ok: true, message: 'Password changed.' }, { 'Set-Cookie': sessionCookie(req, token) });
  }

  // ---- GitHub repos ----
  if (pathname === '/api/github/repos' && method === 'GET') {
    if (!requireUser()) return;
    if (!user.github) return sendJson(res, 400, { error: 'আগে GitHub connect করুন (Settings → GitHub Token), অথবা repo URL manually লিখুন।' });
    const token = decryptSecret(user.github.tokenEnc);
    const repos = [];
    for (let page = 1; page <= 3; page++) {
      const batch = await githubApi(token, `/user/repos?sort=updated&per_page=100&page=${page}`);
      if (!Array.isArray(batch)) break;
      repos.push(...batch);
      if (batch.length < 100) break;
    }
    return sendJson(res, 200, {
      repos: repos.map(r => ({
        name: r.name, fullName: r.full_name, private: r.private,
        htmlUrl: r.html_url, cloneUrl: r.clone_url,
        defaultBranch: r.default_branch, language: r.language, updatedAt: r.updated_at,
      })),
    });
  }

  // ---- bots ----
  const botMatch = pathname.match(/^\/api\/bots\/([0-9a-f-]{36})(\/(start|stop|restart|logs))?$/);
  const findAccessibleBot = id => {
    const bot = db.bots.find(b => b.id === id);
    if (!bot) return null;
    if (user.role !== 'admin' && bot.ownerId !== user.id) return null;
    return bot;
  };
  if (pathname === '/api/bots' && method === 'GET') {
    if (!requireUser()) return;
    const mine = user.role === 'admin' && url.searchParams.get('all') === '1'
      ? db.bots
      : db.bots.filter(b => b.ownerId === user.id);
    return sendJson(res, 200, { bots: mine.map(publicBot) });
  }
  if (pathname === '/api/bots' && method === 'POST') {
    if (!requireUser()) return;
    let fields;
    try { fields = validateBotInput(body, null); }
    catch (e) { return sendJson(res, 400, { error: e.message }); }
    // Verify Telegram token early so users get instant feedback.
    let telegramUsername = null;
    if (fields.telegramTokenEnc) {
      const token = decryptSecret(fields.telegramTokenEnc);
      let data = null;
      try {
        const res2 = await fetch(`https://api.telegram.org/bot${token}/getMe`, { signal: AbortSignal.timeout(15000) });
        data = await res2.json().catch(() => null);
      } catch {
        return sendJson(res, 400, { error: 'Telegram-এ connect করা যায়নি (network/timeout)। একটু পরে আবার চেষ্টা করুন।' });
      }
      if (!data || !data.ok) return sendJson(res, 400, { error: 'Telegram token invalid — BotFather থেকে সঠিক token কপি করুন।' });
      telegramUsername = data.result.username;
    }
    const bot = {
      id: crypto.randomUUID(), ownerId: user.id, ...fields,
      status: 'stopped', desiredRunning: false, port: assignPort(),
      restartCount: 0, lastStartedAt: null, lastExit: null, telegramUsername,
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    };
    db.bots.push(bot);
    audit(user.username, 'create_bot', `${bot.name} (${bot.type})`);
    saveDb();
    if (body.startNow) {
      startBot(bot).catch(e => botLog(bot, `Auto start failed: ${e.message}`));
    }
    return sendJson(res, 201, { bot: publicBot(bot) });
  }
  if (botMatch) {
    if (!requireUser()) return;
    const bot = findAccessibleBot(botMatch[1]);
    if (!bot) return sendJson(res, 404, { error: 'Bot not found.' });
    const action = botMatch[3];
    if (!action && method === 'GET') return sendJson(res, 200, { bot: publicBot(bot) });
    if (!action && method === 'PATCH') {
      const rt = runtime.get(bot.id);
      if (rt && (rt.child || rt.telegramRunning)) return sendJson(res, 409, { error: 'আগে bot stop করুন, তারপর edit করুন।' });
      try { Object.assign(bot, validateBotInput(body, bot)); }
      catch (e) { return sendJson(res, 400, { error: e.message }); }
      bot.updatedAt = new Date().toISOString();
      audit(user.username, 'edit_bot', bot.name);
      saveDb();
      return sendJson(res, 200, { bot: publicBot(bot) });
    }
    if (!action && method === 'DELETE') {
      await stopBot(bot).catch(() => {});
      db.bots = db.bots.filter(b => b.id !== bot.id);
      fs.rmSync(botDir(bot), { recursive: true, force: true });
      fs.rmSync(path.join(DATA_DIR, 'logs', `${bot.id}.log`), { force: true });
      audit(user.username, 'delete_bot', bot.name);
      saveDb();
      return sendJson(res, 200, { ok: true });
    }
    if (action === 'logs' && method === 'GET') {
      return sendJson(res, 200, { logs: readBotLogs(bot, Number(url.searchParams.get('tail') || 300)), bot: publicBot(bot) });
    }
    if (action === 'start' && method === 'POST') {
      bot.restartCount = 0;
      // Clone/install can take minutes: run in background, progress in Logs.
      startBot(bot).catch(e => botLog(bot, `Start failed: ${e.message}`));
      audit(user.username, 'start_bot', bot.name);
      return sendJson(res, 202, { bot: publicBot(bot), message: 'Bot start হচ্ছে — Logs-এ progress দেখুন।' });
    }
    if (action === 'stop' && method === 'POST') {
      await stopBot(bot);
      audit(user.username, 'stop_bot', bot.name);
      return sendJson(res, 200, { bot: publicBot(bot) });
    }
    if (action === 'restart' && method === 'POST') {
      await stopBot(bot);
      bot.restartCount = 0;
      startBot(bot).catch(e => botLog(bot, `Restart failed: ${e.message}`));
      audit(user.username, 'restart_bot', bot.name);
      return sendJson(res, 202, { bot: publicBot(bot), message: 'Bot restart হচ্ছে — Logs দেখুন।' });
    }
  }

  // ---- admin ----
  if (pathname === '/api/admin/stats' && method === 'GET') {
    if (!requireAdmin()) return;
    return sendJson(res, 200, {
      totalUsers: db.users.length,
      pendingUsers: db.users.filter(u => u.status === 'pending').length,
      approvedUsers: db.users.filter(u => u.status === 'approved').length,
      totalBots: db.bots.length,
      runningBots: db.bots.filter(b => b.status === 'running').length,
      audit: db.audit.slice(0, 30),
    });
  }
  if (pathname === '/api/admin/users' && method === 'GET') {
    if (!requireAdmin()) return;
    const order = { pending: 0, approved: 1, rejected: 2, disabled: 3 };
    const users = [...db.users].sort((a, b) => (order[a.status] - order[b.status]) || String(b.createdAt).localeCompare(String(a.createdAt)));
    return sendJson(res, 200, { users: users.map(publicUser) });
  }
  const adminUserMatch = pathname.match(/^\/api\/admin\/users\/([0-9a-f-]{36})\/(approve|reject|disable|enable)$/);
  if (adminUserMatch && method === 'POST') {
    if (!requireAdmin()) return;
    const target = db.users.find(u => u.id === adminUserMatch[1]);
    if (!target) return sendJson(res, 404, { error: 'User not found.' });
    if (target.id === user.id) return sendJson(res, 400, { error: 'নিজের অ্যাকাউন্টের status বদলানো যাবে না।' });
    const action = adminUserMatch[2];
    if (action === 'approve' || action === 'enable') {
      target.status = 'approved';
      if (body.role === 'admin' || body.role === 'user') target.role = body.role;
    } else if (action === 'reject') {
      target.status = 'rejected';
    } else if (action === 'disable') {
      target.status = 'disabled';
    }
    if (target.status !== 'approved') {
      db.sessions = db.sessions.filter(s => s.userId !== target.id);
      for (const bot of db.bots.filter(b => b.ownerId === target.id)) {
        await stopBot(bot).catch(() => {});
      }
    }
    target.reviewedBy = user.username;
    target.reviewedAt = new Date().toISOString();
    audit(user.username, `admin_${action}`, target.username);
    saveDb();
    return sendJson(res, 200, { user: publicUser(target) });
  }
  const adminDeleteMatch = pathname.match(/^\/api\/admin\/users\/([0-9a-f-]{36})$/);
  if (adminDeleteMatch && method === 'DELETE') {
    if (!requireAdmin()) return;
    const target = db.users.find(u => u.id === adminDeleteMatch[1]);
    if (!target) return sendJson(res, 404, { error: 'User not found.' });
    if (target.id === user.id) return sendJson(res, 400, { error: 'নিজেকে delete করা যাবে না।' });
    for (const bot of db.bots.filter(b => b.ownerId === target.id)) {
      await stopBot(bot).catch(() => {});
      fs.rmSync(botDir(bot), { recursive: true, force: true });
    }
    db.bots = db.bots.filter(b => b.ownerId !== target.id);
    db.sessions = db.sessions.filter(s => s.userId !== target.id);
    db.users = db.users.filter(u => u.id !== target.id);
    audit(user.username, 'admin_delete_user', target.username);
    saveDb();
    return sendJson(res, 200, { ok: true });
  }

  return sendJson(res, 404, { error: 'API route not found.' });
}

const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' https: data:; connect-src 'self'; base-uri 'self'; frame-ancestors 'none'; form-action 'self' https://github.com");
  try {
    const url = new URL(req.url, 'http://localhost');
    // GitHub OAuth (optional — needs GITHUB_CLIENT_ID/SECRET)
    if (url.pathname === '/auth/github') {
      if (!GITHUB_CLIENT_ID || !GITHUB_CLIENT_SECRET) {
        res.writeHead(501, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('GitHub OAuth setup করা হয়নি। Admin .env-তে GITHUB_CLIENT_ID ও GITHUB_CLIENT_SECRET বসালে এই login চালু হবে। ততক্ষণ GitHub Token দিয়ে login করুন।');
      }
      const state = crypto.randomBytes(24).toString('hex');
      oauthStates.set(state, Date.now());
      const redirectUri = `${baseUrl(req)}/auth/github/callback`;
      const params = new URLSearchParams({
        client_id: GITHUB_CLIENT_ID, redirect_uri: redirectUri,
        scope: 'read:user repo workflow', state,
      });
      res.writeHead(302, { Location: `https://github.com/login/oauth/authorize?${params}` });
      return res.end();
    }
    if (url.pathname === '/auth/github/callback') {
      const state = url.searchParams.get('state') || '';
      const code = url.searchParams.get('code') || '';
      if (!oauthStates.has(state) || Date.now() - oauthStates.get(state) > 10 * 60 * 1000) {
        res.writeHead(302, { Location: '/#error=' + encodeURIComponent('GitHub login session expired. আবার চেষ্টা করুন।') });
        return res.end();
      }
      oauthStates.delete(state);
      const tokenRes = await fetch('https://github.com/login/oauth/access_token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          client_id: GITHUB_CLIENT_ID, client_secret: GITHUB_CLIENT_SECRET, code,
          redirect_uri: `${baseUrl(req)}/auth/github/callback`,
        }),
        signal: AbortSignal.timeout(20000),
      });
      const tokenData = await tokenRes.json().catch(() => null);
      if (!tokenData || !tokenData.access_token) {
        res.writeHead(302, { Location: '/#error=' + encodeURIComponent('GitHub login failed. আবার চেষ্টা করুন।') });
        return res.end();
      }
      const ghUser = await githubApi(tokenData.access_token, '/user');
      const { user: account, isNew } = upsertGithubUser(ghUser, tokenData.access_token, null);
      if (account.status !== 'approved') {
        const msg = isNew
          ? `✅ GitHub @${ghUser.login} দিয়ে request পাঠানো হয়েছে! Admin approve করলে আবার GitHub দিয়ে login করুন।`
          : statusBlockMessage(account);
        res.writeHead(302, { Location: '/#notice=' + encodeURIComponent(msg) });
        return res.end();
      }
      account.lastLoginAt = new Date().toISOString();
      const session = createSession(account.id);
      audit(account.username, 'login_github_oauth', `GitHub @${ghUser.login}`);
      res.writeHead(302, { Location: '/', 'Set-Cookie': sessionCookie(req, session) });
      return res.end();
    }
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    return serveStatic(req, res, url.pathname);
  } catch (e) {
    console.error('[MILON]', e);
    if (!res.headersSent) sendJson(res, e.status && e.status < 500 ? 400 : 500, { error: e.message || 'Server error' });
    else res.end();
  }
});

server.listen(PORT, HOST, () => {
  console.log(`[MILON HOSTING v2] http://${HOST}:${PORT}  (data: ${DATA_DIR})`);
  console.log(`[MILON] GitHub OAuth: ${GITHUB_CLIENT_ID && GITHUB_CLIENT_SECRET ? 'enabled' : 'not configured (token login still works)'}`);
  // Resume bots that were running before a restart.
  const toResume = db.bots.filter(b => b.desiredRunning);
  if (toResume.length) {
    console.log(`[MILON] Resuming ${toResume.length} bot(s)...`);
    (async () => {
      for (const bot of toResume) {
        bot.status = 'stopped';
        await startBot(bot).catch(e => botLog(bot, `Resume failed: ${e.message}`));
      }
    })();
  }
});
process.on('SIGTERM', () => { saveDbNow(); process.exit(0); });
process.on('SIGINT', () => { saveDbNow(); process.exit(0); });
