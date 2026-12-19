'use strict';
/* Smoke test: boots the panel on a throwaway data dir and checks the core
 * flows — register -> pending -> admin approve -> login -> cookie bot run.
 * Run: node scripts/smoke-test.js   (also runs in GitHub Actions CI) */
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = 3457;
const BASE = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'milon-smoke-'));
const dataDir = path.join(tmp, 'data');
const repoDir = path.join(tmp, 'test-bot');
fs.mkdirSync(repoDir, { recursive: true });
fs.writeFileSync(path.join(repoDir, 'index.js'),
  "const fs=require('fs');console.log('BOT_READY cookie='+fs.existsSync('appstate.json'));setInterval(()=>{},5000);\n");
fs.writeFileSync(path.join(repoDir, 'package.json'),
  JSON.stringify({ name: 'test-bot', scripts: { start: 'node index.js' } }));
execFileSync('git', ['init', '-q', '-b', 'main', repoDir]);
execFileSync('git', ['-C', repoDir, 'add', '-A']);
execFileSync('git', ['-C', repoDir, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init']);

const server = spawn('node', ['server.js'], {
  cwd: path.join(__dirname, '..'),
  env: {
    ...process.env, PORT: String(PORT), HOST: '127.0.0.1', DATA_DIR: dataDir,
    ADMIN_USERNAME: 'admin', ADMIN_PASSWORD: 'adminpass123', ALLOW_LOCAL_REPOS: 'true',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
server.stdout.on('data', d => { serverLog += d; });
server.stderr.on('data', d => { serverLog += d; });

async function req(method, urlPath, body, cookie) {
  const res = await fetch(BASE + urlPath, {
    method,
    headers: {
      'X-Requested-With': 'XMLHttpRequest',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = {};
  try { data = await res.json(); } catch { /* ignore */ }
  return { status: res.status, data, cookie: (res.headers.get('set-cookie') || '').split(';')[0] };
}
function check(name, cond, extra) {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}`);
  if (!cond) throw new Error(`${name} failed: ${JSON.stringify(extra)}`);
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  try {
    let health = null;
    for (let i = 0; i < 50; i++) {
      try { health = await req('GET', '/api/health'); if (health.status === 200) break; } catch { /* retry */ }
      await sleep(200);
    }
    check('health', health && health.status === 200 && health.data.ok, health);

    let r = await req('POST', '/api/auth/register', { username: 'rahim', password: 'rahimpass123', displayName: 'Rahim' });
    check('register -> pending', r.status === 201 && r.data.status === 'pending', r);
    r = await req('POST', '/api/auth/login', { username: 'rahim', password: 'rahimpass123' });
    check('pending login blocked', r.status === 403, r);

    r = await req('POST', '/api/auth/login', { username: 'admin', password: 'adminpass123' });
    check('admin login', r.status === 200 && r.data.user.role === 'admin', r);
    const adminCookie = r.cookie;

    r = await req('GET', '/api/admin/users', null, adminCookie);
    const rahim = r.data.users.find(u => u.username === 'rahim');
    check('admin sees request', !!rahim && rahim.status === 'pending', r.data);
    r = await req('POST', `/api/admin/users/${rahim.id}/approve`, {}, adminCookie);
    check('approve', r.status === 200 && r.data.user.status === 'approved', r);

    r = await req('POST', '/api/auth/login', { username: 'rahim', password: 'rahimpass123' });
    check('approved login', r.status === 200, r);
    const userCookie = r.cookie;

    r = await req('POST', '/api/bots', {
      type: 'cookie', name: 'Smoke Bot', repoUrl: repoDir, branch: 'main',
      cookie: JSON.stringify([{ key: 'c_user', value: '12345' }]), startNow: false,
    }, userCookie);
    check('create cookie bot', r.status === 201, r);
    const botId = r.data.bot.id;

    r = await req('POST', `/api/bots/${botId}/start`, {}, userCookie);
    check('start bot', r.status === 202, r);
    let status = '';
    for (let i = 0; i < 60; i++) {
      r = await req('GET', '/api/bots', null, userCookie);
      status = r.data.bots[0] && r.data.bots[0].status;
      if (status === 'running') break;
      await sleep(500);
    }
    check('bot running', status === 'running', r.data);
    await sleep(800);
    r = await req('GET', `/api/bots/${botId}/logs`, null, userCookie);
    check('bot logs + cookie injected', r.data.logs.includes('BOT_READY cookie=true'), r.data.logs);
    r = await req('POST', `/api/bots/${botId}/stop`, {}, userCookie);
    check('stop bot', r.status === 200 && r.data.bot.status === 'stopped', r);

    console.log('\nALL SMOKE TESTS PASSED');
  } catch (e) {
    console.error('\nSMOKE TEST FAILED:', e.message);
    console.error('--- server log ---\n' + serverLog);
    process.exitCode = 1;
  } finally {
    server.kill('SIGTERM');
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})();
