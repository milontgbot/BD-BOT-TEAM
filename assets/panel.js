'use strict';
/* MILON HOSTING — GitHub Run Website (GitHub Pages edition)
 * Website: GitHub Pages (always on). Bots: GitHub Actions in the user's
 * own fork, with handover (a new run starts before the old one times out).
 * Admin control: approved.json in milontgbot/BD-BOT-TEAM — only admins can
 * change it (their token writes it), everyone else can only read it. */
const ADMIN_REPO = 'milontgbot/BD-BOT-TEAM';
const WORKFLOW_PATH = '.github/workflows/milon-bot.yml';
const WORKFLOW_FILE = 'milon-bot.yml';

const WORKFLOW_YAML = `# milon-hosting-v3
name: Milon Bot

on:
  workflow_dispatch:

permissions:
  actions: write
  contents: read

concurrency:
  group: milon-bot
  cancel-in-progress: false

jobs:
  run:
    runs-on: ubuntu-latest
    timeout-minutes: 355
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-python@v5
        with:
          python-version: '3.11'
      - uses: actions/setup-node@v4
        with:
          node-version: '20'

      - name: Install dependencies
        run: |
          [ -f requirements.txt ] && pip install -r requirements.txt || true
          [ -f package.json ] && npm install --legacy-peer-deps || true

      - name: Cookie / appstate file
        env:
          APPSTATE: \${{ secrets.APPSTATE }}
        run: |
          if [ -n "$APPSTATE" ]; then
            printf '%s' "$APPSTATE" > appstate.json
            cp appstate.json cookies.txt
            echo "appstate.json তৈরি হয়েছে"
          fi

      - name: Run bot (crash হলে আবার চালু, সময় শেষে handover)
        env:
          BOT_TOKEN: \${{ secrets.BOT_TOKEN }}
          TELEGRAM_BOT_TOKEN: \${{ secrets.BOT_TOKEN }}
          APPSTATE: \${{ secrets.APPSTATE }}
          COOKIE: \${{ secrets.APPSTATE }}
        run: |
          if [ -f main.py ]; then CMD="python main.py"
          elif [ -f bot.py ]; then CMD="python bot.py"
          elif [ -f app.py ]; then CMD="python app.py"
          elif [ -f index.js ]; then CMD="node index.js"
          elif [ -f main.js ]; then CMD="node main.js"
          elif [ -f app.js ]; then CMD="node app.js"
          elif [ -f bot.js ]; then CMD="node bot.js"
          elif [ -f server.js ]; then CMD="node server.js"
          elif [ -f package.json ]; then CMD="npm start"
          else echo "Bot চালানোর file পাওয়া যায়নি (main.py / index.js ইত্যাদি)"; exit 1; fi
          echo "চালাচ্ছি: $CMD"
          END=$((SECONDS + 20400))
          while [ $SECONDS -lt $END ]; do
            REMAIN=$((END - SECONDS))
            timeout "$REMAIN"s bash -c "$CMD"
            CODE=$?
            if [ $CODE -eq 124 ]; then break; fi
            echo "Bot বন্ধ হয়েছে (code $CODE) — ১৫ সেকেন্ড পর আবার চালু হচ্ছে..."
            sleep 15
          done
          echo "সময় শেষ — নতুন run শুরু হচ্ছে (handover)"

      - name: Handover (নিজেই আবার run)
        env:
          GH_TOKEN: \${{ github.token }}
        run: gh workflow run milon-bot.yml --ref "\${{ github.ref_name }}"
`;

const $ = id => document.getElementById(id);
let token = sessionStorage.getItem('mh_gh_token') || '';
let me = null;
let approval = { admins: [], approved: [] };
let repos = [];
let selectedRepo = null;
let pollTimer = null;
let toastTimer = null;

function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function toast(message, type) {
  const el = $('toast');
  el.textContent = message;
  el.className = 'toast' + (type ? ' ' + type : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 5000);
}
async function gh(path, options = {}) {
  const res = await fetch('https://api.github.com' + path, {
    method: options.method || 'GET',
    headers: {
      Authorization: 'Bearer ' + token,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  let data = null;
  try { data = await res.json(); } catch { /* empty */ }
  if (!res.ok) {
    const err = new Error(
      res.status === 401 ? 'Token ভুল বা মেয়াদ শেষ। নতুন token বানান।' :
      res.status === 403 ? 'Permission নেই — token-এ repo ও workflow permission আছে কিনা দেখুন।' :
      (data && data.message) || `GitHub error (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}
function b64encodeUtf8(text) {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  bytes.forEach(b => { bin += String.fromCharCode(b); });
  return btoa(bin);
}
function b64decodeUtf8(b64) {
  const bin = atob(String(b64).replace(/\n/g, ''));
  const bytes = Uint8Array.from(bin, c => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}
const isAdmin = () => me && approval.admins.map(s => s.toLowerCase()).includes(me.login.toLowerCase());
const isApproved = () => me && (isAdmin() ||
  approval.approved.map(s => s.toLowerCase()).includes(me.login.toLowerCase()));

async function loadApproval() {
  const data = await gh(`/repos/${ADMIN_REPO}/contents/approved.json`);
  approval = JSON.parse(b64decodeUtf8(data.content));
  approval.admins = approval.admins || [];
  approval.approved = approval.approved || [];
  return data.sha;
}

async function login() {
  token = $('token').value.trim() || token;
  if (!token) return toast('আগে GitHub token দিন।', 'error');
  const btn = $('login-btn');
  btn.disabled = true;
  btn.textContent = '⏳ যাচাই করছি...';
  try {
    me = await gh('/user');
    await loadApproval();
    sessionStorage.setItem('mh_gh_token', token);
    $('token').value = '';
    $('login-card').classList.add('hidden');
    const chip = $('user-chip');
    chip.innerHTML = `<img src="${esc(me.avatar_url)}" alt=""> @${esc(me.login)}${isAdmin() ? ' 👑' : ''}`;
    chip.classList.remove('hidden');
    if (!isApproved()) {
      $('pending-text').textContent =
        `@${me.login}, আপনি এখনো approved নন। নিচের button-এ request পাঠান, admin approve করলেই bot run করতে পারবেন।`;
      const title = encodeURIComponent(`Access request: ${me.login}`);
      const body = encodeURIComponent(`আমি @${me.login} — MILON HOSTING-এ bot run করার অনুমতি চাই।`);
      $('request-link').href = `https://github.com/${ADMIN_REPO}/issues/new?title=${title}&body=${body}`;
      $('pending-card').classList.remove('hidden');
      return;
    }
    $('panel').classList.remove('hidden');
    toast(`Welcome, @${me.login}!`, 'success');
    await loadRepos();
    if (isAdmin()) {
      $('admin-card').classList.remove('hidden');
      loadAdmin().catch(e => toast(e.message, 'error'));
    }
  } catch (e) {
    const msg = $('login-msg');
    msg.textContent = e.message;
    msg.className = 'msg err';
    msg.classList.remove('hidden');
    sessionStorage.removeItem('mh_gh_token');
  } finally {
    btn.disabled = false;
    btn.textContent = '🐙 GitHub দিয়ে Login';
  }
}
$('login-btn').addEventListener('click', login);
$('toggle-token').addEventListener('click', () => {
  const input = $('token');
  input.type = input.type === 'password' ? 'text' : 'password';
});
document.querySelectorAll('.logout-btn').forEach(b => b.addEventListener('click', () => {
  sessionStorage.removeItem('mh_gh_token');
  location.reload();
}));

// ---------- Repos ----------
async function loadRepos() {
  repos = [];
  for (let page = 1; page <= 3; page++) {
    const batch = await gh(`/user/repos?sort=updated&per_page=100&page=${page}`);
    if (!Array.isArray(batch)) break;
    repos.push(...batch);
    if (batch.length < 100) break;
  }
  renderRepos();
}
function renderRepos() {
  const q = $('repo-search').value.trim().toLowerCase();
  const list = repos.filter(r => !q || r.full_name.toLowerCase().includes(q));
  const select = $('repo-select');
  const previous = select.value;
  select.innerHTML = '<option value="">— Repo বেছে নিন —</option>' + list.map(r =>
    `<option value="${esc(r.full_name)}">${esc(r.full_name)}${r.fork ? ' (fork)' : ''}${r.private ? ' 🔒' : ''}</option>`).join('');
  if (previous && list.some(r => r.full_name === previous)) select.value = previous;
}
$('repo-search').addEventListener('input', renderRepos);
$('repo-select').addEventListener('change', async e => {
  selectedRepo = repos.find(r => r.full_name === e.target.value) || null;
  clearInterval(pollTimer);
  if (!selectedRepo) {
    $('setup-list').innerHTML = '<li>আগে repo বেছে নিন</li>';
    setRunButtons(null);
    return;
  }
  await refreshAll();
  pollTimer = setInterval(() => refreshStatus().catch(() => {}), 10000);
});

// ---------- Setup check ----------
async function checkSetup() {
  const items = [];
  let workflowOk = false;
  try {
    const data = await gh(`/repos/${selectedRepo.full_name}/contents/${WORKFLOW_PATH}`);
    const content = b64decodeUtf8(data.content);
    workflowOk = content.includes('milon-hosting-v3');
    items.push(workflowOk
      ? '✅ Workflow setup করা আছে (handover সহ)'
      : '⚠️ Workflow আছে কিন্তু পুরোনো — "Workflow Setup করুন" চাপলে নতুনটা বসবে');
  } catch (e) {
    if (e.status !== 404) throw e;
    items.push('❌ Workflow নেই — নিচের "Workflow Setup করুন" button চাপুন');
  }
  let secretNames = [];
  try {
    const data = await gh(`/repos/${selectedRepo.full_name}/actions/secrets`);
    secretNames = (data.secrets || []).map(s => s.name);
  } catch { /* secrets list দেখার permission না থাকলে skip */ }
  const hasBotToken = secretNames.includes('BOT_TOKEN');
  const hasAppstate = secretNames.includes('APPSTATE');
  items.push(hasBotToken ? '✅ BOT_TOKEN secret আছে (Telegram bot চলবে)'
    : 'ℹ️ BOT_TOKEN secret নেই (Telegram bot হলে GitHub Secrets-এ বসান)');
  items.push(hasAppstate ? '✅ APPSTATE secret আছে (Messenger/cookie bot চলবে)'
    : 'ℹ️ APPSTATE secret নেই (Messenger/cookie bot হলে GitHub Secrets-এ বসান)');
  $('setup-list').innerHTML = items.map(i => `<li>${esc(i)}</li>`).join('');
  $('setup-btn').disabled = workflowOk;
  const link = $('secrets-link');
  link.href = `https://github.com/${selectedRepo.full_name}/settings/secrets/actions`;
  link.classList.remove('hidden');
  return workflowOk;
}
$('setup-btn').addEventListener('click', async () => {
  if (!selectedRepo) return;
  const btn = $('setup-btn');
  btn.disabled = true;
  btn.textContent = '⏳ Setup হচ্ছে...';
  try {
    let sha;
    try {
      const existing = await gh(`/repos/${selectedRepo.full_name}/contents/${WORKFLOW_PATH}`);
      sha = existing.sha;
    } catch (e) { if (e.status !== 404) throw e; }
    await gh(`/repos/${selectedRepo.full_name}/contents/${WORKFLOW_PATH}`, {
      method: 'PUT',
      body: {
        message: 'Add MILON HOSTING bot workflow (handover)',
        content: b64encodeUtf8(WORKFLOW_YAML),
        branch: selectedRepo.default_branch,
        ...(sha ? { sha } : {}),
      },
    });
    toast('Workflow setup হয়ে গেছে ✅ এখন RUN চাপুন।', 'success');
    await refreshAll();
  } catch (e) {
    toast(e.message + ' (token-এ workflow permission লাগবে)', 'error');
  } finally {
    btn.textContent = '🛠️ Workflow Setup করুন';
  }
});

// ---------- Run / Stop / Status ----------
function setRunButtons(run) {
  const running = run && (run.status === 'in_progress' || run.status === 'queued');
  $('run-btn').disabled = !selectedRepo || running;
  $('stop-btn').disabled = !running;
  $('restart-btn').disabled = !selectedRepo;
  const logs = $('logs-link');
  if (run) { logs.href = run.html_url; logs.classList.remove('hidden'); }
  else logs.classList.add('hidden');
}
async function latestRuns() {
  try {
    const data = await gh(`/repos/${selectedRepo.full_name}/actions/workflows/${WORKFLOW_FILE}/runs?per_page=5`);
    return data.workflow_runs || [];
  } catch (e) {
    if (e.status === 404) return null; // workflow নেই
    throw e;
  }
}
async function refreshStatus() {
  if (!selectedRepo) return;
  const runs = await latestRuns();
  const statusEl = $('bot-status');
  if (runs === null) {
    statusEl.textContent = '⚠️ আগে Workflow Setup করুন';
    setRunButtons(null);
    $('run-btn').disabled = true;
    return;
  }
  const active = runs.find(r => r.status === 'in_progress' || r.status === 'queued');
  const latest = runs[0];
  if (active) {
    statusEl.textContent = active.status === 'queued'
      ? '⏳ Bot শুরু হচ্ছে (queue-তে আছে)...'
      : '🟢 Bot চলছে';
    setRunButtons(active);
  } else if (latest) {
    statusEl.textContent = latest.conclusion === 'success'
      ? '⚪ Bot বন্ধ (শেষ run শেষ হয়েছে)'
      : `🔴 Bot বন্ধ (${latest.conclusion || latest.status}) — Logs দেখুন`;
    setRunButtons(latest);
    $('stop-btn').disabled = true;
  } else {
    statusEl.textContent = '⚪ Bot এখনো চালু হয়নি — RUN চাপুন';
    setRunButtons(null);
  }
}
async function refreshAll() {
  try {
    await checkSetup();
    await refreshStatus();
  } catch (e) { toast(e.message, 'error'); }
}
async function dispatchRun() {
  await gh(`/repos/${selectedRepo.full_name}/actions/workflows/${WORKFLOW_FILE}/dispatches`, {
    method: 'POST',
    body: { ref: selectedRepo.default_branch },
  });
}
async function cancelActiveRuns() {
  const runs = await latestRuns();
  if (!runs) return;
  for (const run of runs.filter(r => r.status === 'in_progress' || r.status === 'queued')) {
    await gh(`/repos/${selectedRepo.full_name}/actions/runs/${run.id}/cancel`, { method: 'POST', body: {} })
      .catch(() => {});
  }
}
$('run-btn').addEventListener('click', async () => {
  $('run-btn').disabled = true;
  try {
    await dispatchRun();
    toast('Bot run শুরু হচ্ছে 🚀', 'success');
    setTimeout(() => refreshStatus().catch(() => {}), 3000);
  } catch (e) {
    toast(e.message, 'error');
    refreshStatus().catch(() => {});
  }
});
$('stop-btn').addEventListener('click', async () => {
  if (!confirm('Bot বন্ধ করবেন?')) return;
  $('stop-btn').disabled = true;
  try {
    await cancelActiveRuns();
    toast('Bot বন্ধের command পাঠানো হয়েছে।', 'success');
    setTimeout(() => refreshStatus().catch(() => {}), 3000);
  } catch (e) { toast(e.message, 'error'); }
});
$('restart-btn').addEventListener('click', async () => {
  $('restart-btn').disabled = true;
  try {
    await cancelActiveRuns();
    await new Promise(r => setTimeout(r, 4000));
    await dispatchRun();
    toast('Bot restart হচ্ছে 🔄', 'success');
    setTimeout(() => refreshStatus().catch(() => {}), 3000);
  } catch (e) { toast(e.message, 'error'); }
  finally { $('restart-btn').disabled = false; }
});
$('refresh-btn').addEventListener('click', refreshAll);

// ---------- Admin ----------
async function loadAdmin() {
  const issues = await gh(`/repos/${ADMIN_REPO}/issues?state=open&per_page=100`);
  const requests = (Array.isArray(issues) ? issues : [])
    .filter(i => !i.pull_request && /^Access request:\s*/i.test(i.title))
    .map(i => ({
      number: i.number,
      username: i.title.replace(/^Access request:\s*/i, '').trim(),
      url: i.html_url,
    }))
    .filter(r => r.username);
  $('admin-requests').innerHTML = requests.length ? requests.map(r => `
    <div class="request-row">
      <div><strong>@${esc(r.username)}</strong>
        <div class="muted small"><a href="${esc(r.url)}" target="_blank" rel="noopener">Request #${r.number}</a></div></div>
      <div class="row">
        <button class="btn start" data-approve="${esc(r.username)}" data-issue="${r.number}">✅ Approve</button>
        <button class="btn stop" data-reject="${r.number}">❌ Reject</button>
      </div>
    </div>`).join('')
    : '<p class="muted">নতুন কোনো request নেই।</p>';
  $('admin-approved').textContent =
    'Admin: ' + approval.admins.join(', ') + ' • Approved: ' + (approval.approved.join(', ') || '—');
}
$('admin-refresh').addEventListener('click', () => loadAdmin().catch(e => toast(e.message, 'error')));
document.addEventListener('click', async e => {
  const approveBtn = e.target.closest('[data-approve]');
  const rejectBtn = e.target.closest('[data-reject]');
  try {
    if (approveBtn) {
      const username = approveBtn.dataset.approve;
      const sha = await loadApproval();
      if (!approval.approved.map(s => s.toLowerCase()).includes(username.toLowerCase())) {
        approval.approved.push(username);
      }
      await gh(`/repos/${ADMIN_REPO}/contents/approved.json`, {
        method: 'PUT',
        body: {
          message: `Approve @${username}`,
          content: b64encodeUtf8(JSON.stringify(approval, null, 2) + '\n'),
          sha,
        },
      });
      await gh(`/repos/${ADMIN_REPO}/issues/${approveBtn.dataset.issue}`, {
        method: 'PATCH', body: { state: 'closed' },
      }).catch(() => {});
      toast(`@${username} approved ✅`, 'success');
      await loadAdmin();
    } else if (rejectBtn) {
      await gh(`/repos/${ADMIN_REPO}/issues/${rejectBtn.dataset.reject}`, {
        method: 'PATCH', body: { state: 'closed' },
      });
      toast('Request reject করা হয়েছে।', 'success');
      await loadAdmin();
    }
  } catch (err) { toast(err.message, 'error'); }
});

// আগের tab-এ login করা থাকলে সরাসরি ঢুকুন
if (token) login();
