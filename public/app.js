'use strict';
const $ = id => document.getElementById(id);
let me = null;
let bots = [];
let repos = [];
let editingBotId = null;
let logsBotId = null;
let logsTimer = null;
let toastTimer = null;

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}
function toast(message, type = 'info') {
  const el = $('toast');
  el.textContent = message;
  el.className = 'toast' + (type === 'success' ? ' success' : type === 'error' ? ' error' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 4500);
}
async function api(path, options = {}) {
  const res = await fetch(path, {
    method: options.method || 'GET',
    headers: {
      'X-Requested-With': 'XMLHttpRequest',
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  let data = {};
  try { data = await res.json(); } catch { /* non-JSON */ }
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}
function authMessage(message, ok) {
  const el = $('auth-message');
  el.textContent = message;
  el.className = 'auth-message ' + (ok ? 'ok' : 'err');
  el.classList.remove('hidden');
}
function setBusy(form, busy, label) {
  const btn = form.querySelector('button[type="submit"]');
  if (!btn) return;
  if (busy) { btn.dataset.label = btn.textContent; btn.textContent = label || '⏳ অপেক্ষা করুন...'; btn.disabled = true; }
  else { btn.textContent = btn.dataset.label || btn.textContent; btn.disabled = false; }
}

// ---------- Auth ----------
document.querySelectorAll('.tab').forEach(tab => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t === tab));
    for (const name of ['login', 'register', 'token']) {
      $('form-' + name).classList.toggle('hidden', name !== tab.dataset.tab);
    }
    $('auth-message').classList.add('hidden');
  });
});
$('toggle-token').addEventListener('click', () => {
  const input = $('gh-token');
  input.type = input.type === 'password' ? 'text' : 'password';
});

$('form-login').addEventListener('submit', async e => {
  e.preventDefault();
  setBusy(e.target, true, '⏳ Login হচ্ছে...');
  try {
    const data = await api('/api/auth/login', {
      method: 'POST',
      body: { username: $('login-username').value, password: $('login-password').value },
    });
    enterDashboard(data.user);
    toast(`Welcome, ${data.user.displayName}!`, 'success');
  } catch (err) { authMessage(err.message, false); }
  finally { setBusy(e.target, false); }
});
$('form-register').addEventListener('submit', async e => {
  e.preventDefault();
  setBusy(e.target, true, '⏳ Request পাঠাচ্ছি...');
  try {
    const data = await api('/api/auth/register', {
      method: 'POST',
      body: {
        displayName: $('reg-name').value,
        username: $('reg-username').value,
        password: $('reg-password').value,
      },
    });
    authMessage(data.message, true);
    e.target.reset();
  } catch (err) { authMessage(err.message, false); }
  finally { setBusy(e.target, false); }
});
$('form-token').addEventListener('submit', async e => {
  e.preventDefault();
  setBusy(e.target, true, '⏳ GitHub যাচাই করছি...');
  try {
    const data = await api('/api/auth/github-token', {
      method: 'POST', body: { token: $('gh-token').value.trim() },
    });
    $('gh-token').value = '';
    enterDashboard(data.user);
    toast('GitHub connected!', 'success');
  } catch (err) {
    // Pending-approval message is good news, not an error.
    authMessage(err.message, err.data && err.data.status === 'pending');
  } finally { setBusy(e.target, false); }
});

// ---------- Dashboard shell ----------
function showView(name) {
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('hidden', v.id !== 'view-' + name));
  document.querySelectorAll('.nav-item').forEach(n => n.classList.toggle('active', n.dataset.view === name));
  $('sidebar').classList.remove('open');
  $('sidebar-overlay').classList.add('hidden');
  if (name === 'admin') loadAdmin().catch(err => toast(err.message, 'error'));
  if (name === 'repos' && me && me.github && !repos.length) loadRepos().catch(() => {});
}
document.querySelectorAll('.nav-item').forEach(n => n.addEventListener('click', () => showView(n.dataset.view)));
document.addEventListener('click', e => {
  const goto = e.target.closest('[data-goto]');
  if (goto) showView(goto.dataset.goto);
});
$('menu-btn').addEventListener('click', () => {
  $('sidebar').classList.add('open');
  $('sidebar-overlay').classList.remove('hidden');
});
$('sidebar-overlay').addEventListener('click', () => {
  $('sidebar').classList.remove('open');
  $('sidebar-overlay').classList.add('hidden');
});
$('logout-btn').addEventListener('click', async () => {
  await api('/api/auth/logout', { method: 'POST', body: {} }).catch(() => {});
  location.reload();
});

function enterDashboard(user) {
  me = user;
  $('auth-screen').classList.add('hidden');
  $('dashboard-screen').classList.remove('hidden');
  $('welcome-name').textContent = user.displayName + '!';
  $('profile-name').textContent = user.displayName;
  $('profile-sub').textContent = '@' + user.username + (user.role === 'admin' ? ' • 👑 Admin' : '');
  $('topbar-user').textContent = '@' + user.username;
  $('stat-role').textContent = user.role === 'admin' ? 'Admin' : 'User';
  $('stat-github').textContent = user.github ? '@' + user.github.login : 'Not connected';
  if (user.github && user.github.avatar) {
    $('profile-avatar').src = user.github.avatar;
    $('profile-avatar').classList.remove('hidden');
  }
  $('nav-admin').classList.toggle('hidden', user.role !== 'admin');
  $('settings-account').textContent =
    `${user.displayName} (@${user.username}) • Role: ${user.role} • Status: ${user.status}` +
    (user.github ? ` • GitHub: @${user.github.login}` : ' • GitHub: not connected');
  $('current-password-wrap').classList.toggle('hidden', !user.hasPassword);
  showView('overview');
  refreshBots().catch(err => toast(err.message, 'error'));
  if (user.role === 'admin') loadAdmin().catch(() => {});
}

// ---------- Bots ----------
const TYPE_LABEL = { repo: '🐙 Repo Bot', telegram: '✈️ Telegram Bot', cookie: '🍪 Cookie Bot' };
function botCard(bot, showOwner) {
  const running = bot.status === 'running';
  const busy = ['starting', 'cloning', 'installing'].includes(bot.status);
  const meta = [
    TYPE_LABEL[bot.type] || bot.type,
    showOwner ? 'Owner: @' + bot.ownerName : '',
    bot.telegramUsername ? '@' + bot.telegramUsername : '',
    bot.repoUrl ? esc(bot.repoUrl) : (bot.type === 'telegram' ? 'Built-in runner (repo ছাড়া)' : ''),
    'PORT ' + bot.port,
    bot.hasCookie ? '🍪 cookie set' : '',
    bot.hasTelegramToken ? '✈️ token set' : '',
    bot.lastStartedAt ? 'Last start: ' + new Date(bot.lastStartedAt).toLocaleString() : '',
    bot.lastExit && bot.lastExit.error ? '⚠️ ' + esc(bot.lastExit.error) : '',
  ].filter(Boolean).join(' • ');
  return `<article class="bot-card">
    <div class="bot-top">
      <span class="bot-name">🤖 ${esc(bot.name)}</span>
      <span class="status ${esc(bot.status)}">${esc(bot.status)}</span>
    </div>
    <p class="bot-meta">${meta}</p>
    <div class="row">
      <button class="btn start small-btn" data-bot-action="start" data-id="${bot.id}" ${running || busy ? 'disabled' : ''}>▶ START</button>
      <button class="btn stop small-btn" data-bot-action="stop" data-id="${bot.id}" ${running || busy ? '' : 'disabled'}>⏹ STOP</button>
      <button class="btn restart small-btn" data-bot-action="restart" data-id="${bot.id}" ${busy ? 'disabled' : ''}>🔄 RESTART</button>
      <button class="btn ghost small-btn" data-bot-action="logs" data-id="${bot.id}">📜 Logs</button>
      <button class="btn ghost small-btn" data-bot-action="edit" data-id="${bot.id}">✏️ Edit</button>
      <button class="btn danger-outline small-btn" data-bot-action="delete" data-id="${bot.id}">🗑 Delete</button>
    </div>
  </article>`;
}
function renderBots() {
  const html = bots.length ? bots.map(b => botCard(b, false)).join('')
    : '<div class="empty">এখনো কোনো bot নেই।<br><br><button class="btn primary" data-goto="create">➕ প্রথম Bot তৈরি করুন</button></div>';
  $('bots-list').innerHTML = html;
  $('overview-bots').innerHTML = html;
  $('stat-bots').textContent = bots.length;
  $('stat-running').textContent = bots.filter(b => b.status === 'running').length;
}
async function refreshBots() {
  const data = await api('/api/bots');
  bots = data.bots;
  renderBots();
}
$('refresh-bots').addEventListener('click', () => refreshBots().then(() => toast('Refreshed', 'success')).catch(e => toast(e.message, 'error')));

document.addEventListener('click', async e => {
  const btn = e.target.closest('[data-bot-action]');
  if (!btn || btn.disabled) return;
  const id = btn.dataset.id;
  const action = btn.dataset.botAction;
  const bot = bots.find(b => b.id === id) || adminBots.find(b => b.id === id);
  try {
    if (action === 'logs') return openLogs(id, bot ? bot.name : 'Bot');
    if (action === 'edit') return startEdit(bot);
    if (action === 'delete') {
      if (!confirm(`"${bot ? bot.name : 'Bot'}" delete করবেন? Bot-এর files-ও মুছে যাবে।`)) return;
      await api(`/api/bots/${id}`, { method: 'DELETE' });
      toast('Bot deleted', 'success');
    } else {
      btn.disabled = true;
      const data = await api(`/api/bots/${id}/${action}`, { method: 'POST', body: {} });
      toast(data.message || `Bot ${action} command পাঠানো হয়েছে।`, 'success');
      if (action !== 'stop') openLogs(id, bot ? bot.name : 'Bot');
    }
    await refreshBots();
    if (me.role === 'admin' && !$('view-admin').classList.contains('hidden')) await loadAdmin();
  } catch (err) {
    toast(err.message, 'error');
    refreshBots().catch(() => {});
  }
});

// ---------- Create / edit ----------
function syncBotTypeFields() {
  const type = $('bot-type').value;
  $('telegram-field').classList.toggle('hidden', type === 'cookie');
  $('cookie-field').classList.toggle('hidden', type === 'telegram');
  $('repo-required').textContent =
    type === 'telegram' ? '(optional — repo দিলে আপনার code চলবে, না দিলে built-in echo bot)'
    : type === 'cookie' ? '(required — cookie bot-এর code repo থেকে আসবে)'
    : '(owner/repo অথবা পুরো URL)';
}
$('bot-type').addEventListener('change', syncBotTypeFields);
syncBotTypeFields();

function resetBotForm() {
  editingBotId = null;
  $('bot-form').reset();
  $('bot-branch').value = 'main';
  $('bot-autorestart').checked = true;
  $('bot-update').checked = true;
  $('bot-start-now').checked = true;
  $('create-title').textContent = '➕ Create Bot';
  $('bot-submit').textContent = '🚀 Bot তৈরি করুন';
  $('bot-cancel-edit').classList.add('hidden');
  $('start-now-wrap').classList.remove('hidden');
  syncBotTypeFields();
}
function startEdit(bot) {
  if (!bot) return;
  if (bot.status === 'running') return toast('আগে bot stop করুন, তারপর edit করুন।', 'error');
  editingBotId = bot.id;
  $('bot-type').value = bot.type;
  $('bot-name').value = bot.name;
  $('bot-repo').value = bot.repoUrl || '';
  $('bot-branch').value = bot.branch || 'main';
  $('bot-start').value = bot.startCommand || '';
  $('bot-telegram').value = '';
  $('bot-cookie').value = '';
  $('bot-github-token').value = '';
  $('bot-env').value = '';
  $('bot-autorestart').checked = !!bot.autoRestart;
  $('bot-update').checked = !!bot.updateOnStart;
  $('create-title').textContent = '✏️ Edit Bot — ' + bot.name;
  $('bot-submit').textContent = '💾 Save করুন';
  $('bot-cancel-edit').classList.remove('hidden');
  $('start-now-wrap').classList.add('hidden');
  syncBotTypeFields();
  showView('create');
  toast('Secret field খালি রাখলে আগের token/cookie-ই থাকবে।');
}
$('bot-cancel-edit').addEventListener('click', () => { resetBotForm(); showView('bots'); });

$('bot-form').addEventListener('submit', async e => {
  e.preventDefault();
  const payload = {
    type: $('bot-type').value,
    name: $('bot-name').value,
    repoUrl: $('bot-repo').value,
    branch: $('bot-branch').value,
    startCommand: $('bot-start').value,
    telegramToken: $('bot-telegram').value.trim(),
    cookie: $('bot-cookie').value,
    githubToken: $('bot-github-token').value.trim(),
    env: $('bot-env').value,
    autoRestart: $('bot-autorestart').checked,
    updateOnStart: $('bot-update').checked,
    startNow: $('bot-start-now').checked,
  };
  setBusy(e.target, true, '⏳ Saving...');
  try {
    if (editingBotId) {
      await api(`/api/bots/${editingBotId}`, { method: 'PATCH', body: payload });
      toast('Bot updated ✅', 'success');
    } else {
      const data = await api('/api/bots', { method: 'POST', body: payload });
      toast(`Bot "${data.bot.name}" তৈরি হয়েছে ✅`, 'success');
      if (payload.startNow) setTimeout(() => openLogs(data.bot.id, data.bot.name), 600);
    }
    resetBotForm();
    await refreshBots();
    showView('bots');
  } catch (err) { toast(err.message, 'error'); }
  finally { setBusy(e.target, false); }
});

// ---------- Logs ----------
async function loadLogs() {
  if (!logsBotId) return;
  try {
    const data = await api(`/api/bots/${logsBotId}/logs?tail=400`);
    const body = $('logs-body');
    const nearBottom = body.scrollTop + body.clientHeight >= body.scrollHeight - 60;
    body.textContent = data.logs || '(এখনো কোনো log নেই — bot start করুন)';
    if (nearBottom) body.scrollTop = body.scrollHeight;
    $('logs-status').textContent = `Status: ${data.bot.status}` +
      (data.bot.pid ? ` • PID ${data.bot.pid}` : '') + ` • PORT ${data.bot.port} • auto-refresh 3s`;
  } catch (err) { $('logs-status').textContent = err.message; }
}
function openLogs(id, name) {
  logsBotId = id;
  $('logs-title').textContent = '📜 Logs — ' + name;
  $('logs-modal').classList.remove('hidden');
  loadLogs();
  clearInterval(logsTimer);
  logsTimer = setInterval(loadLogs, 3000);
}
function closeLogs() {
  $('logs-modal').classList.add('hidden');
  clearInterval(logsTimer);
  logsBotId = null;
  refreshBots().catch(() => {});
}
$('logs-close').addEventListener('click', closeLogs);
$('logs-refresh').addEventListener('click', loadLogs);
$('logs-modal').addEventListener('click', e => { if (e.target === $('logs-modal')) closeLogs(); });

// ---------- Repos ----------
async function loadRepos() {
  $('repos-list').innerHTML = '<div class="empty">⏳ Repo load হচ্ছে...</div>';
  try {
    const data = await api('/api/github/repos');
    repos = data.repos;
    $('repo-datalist').innerHTML = repos.map(r => `<option value="${esc(r.fullName)}">`).join('');
    renderRepos();
    toast(`${repos.length}টি repo পাওয়া গেছে`, 'success');
  } catch (err) {
    $('repos-list').innerHTML = `<div class="empty">⚠️ ${esc(err.message)}</div>`;
    throw err;
  }
}
function renderRepos() {
  const q = $('repo-search').value.trim().toLowerCase();
  const list = repos.filter(r => !q || r.fullName.toLowerCase().includes(q));
  $('repos-list').innerHTML = list.length ? list.map(r => `
    <div class="repo-item">
      <div>
        <strong>🐙 ${esc(r.fullName)}</strong>
        <span class="pill">${r.private ? 'Private' : 'Public'}</span>
        ${r.language ? `<span class="pill">${esc(r.language)}</span>` : ''}
        <div class="muted small">Branch: ${esc(r.defaultBranch || 'main')} • Updated: ${new Date(r.updatedAt).toLocaleDateString()}</div>
      </div>
      <div class="row">
        <a class="btn ghost small-btn" href="${esc(r.htmlUrl)}" target="_blank" rel="noopener">GitHub ↗</a>
        <button class="btn primary small-btn" data-use-repo="${esc(r.fullName)}" data-branch="${esc(r.defaultBranch || 'main')}">Use করুন</button>
      </div>
    </div>`).join('')
    : '<div class="empty">কোনো repo পাওয়া যায়নি।</div>';
}
$('load-repos').addEventListener('click', () => loadRepos().catch(() => {}));
$('repo-search').addEventListener('input', renderRepos);
document.addEventListener('click', e => {
  const btn = e.target.closest('[data-use-repo]');
  if (!btn) return;
  resetBotForm();
  $('bot-repo').value = btn.dataset.useRepo;
  $('bot-branch').value = btn.dataset.branch;
  $('bot-name').value = btn.dataset.useRepo.split('/')[1] || '';
  showView('create');
  toast('Repo form-এ বসানো হয়েছে — type বেছে Start করুন।', 'success');
});

// ---------- Settings ----------
$('connect-github-form').addEventListener('submit', async e => {
  e.preventDefault();
  setBusy(e.target, true, '⏳ Connecting...');
  try {
    const data = await api('/api/auth/connect-github-token', {
      method: 'POST', body: { token: $('connect-token').value.trim() },
    });
    $('connect-token').value = '';
    enterDashboard(data.user);
    toast('GitHub connected ✅', 'success');
  } catch (err) { toast(err.message, 'error'); }
  finally { setBusy(e.target, false); }
});
$('change-password-form').addEventListener('submit', async e => {
  e.preventDefault();
  setBusy(e.target, true, '⏳ Saving...');
  try {
    await api('/api/auth/change-password', {
      method: 'POST',
      body: { currentPassword: $('current-password').value, newPassword: $('new-password').value },
    });
    e.target.reset();
    toast('Password changed ✅', 'success');
    const data = await api('/api/me');
    enterDashboard(data.user);
    showView('settings');
  } catch (err) { toast(err.message, 'error'); }
  finally { setBusy(e.target, false); }
});

// ---------- Admin ----------
let adminBots = [];
async function loadAdmin() {
  if (!me || me.role !== 'admin') return;
  const [stats, usersData, botsData] = await Promise.all([
    api('/api/admin/stats'), api('/api/admin/users'), api('/api/bots?all=1'),
  ]);
  adminBots = botsData.bots;
  const badge = $('pending-badge');
  badge.textContent = stats.pendingUsers;
  badge.classList.toggle('hidden', stats.pendingUsers === 0);
  $('admin-stats').innerHTML = `
    <div class="stat orange"><span>⏳</span><div><small>Pending Requests</small><strong>${stats.pendingUsers}</strong></div></div>
    <div class="stat blue"><span>👥</span><div><small>Total Users</small><strong>${stats.totalUsers}</strong></div></div>
    <div class="stat purple"><span>🤖</span><div><small>Total Bots</small><strong>${stats.totalBots}</strong></div></div>
    <div class="stat green"><span>✅</span><div><small>Running Bots</small><strong>${stats.runningBots}</strong></div></div>`;
  $('admin-users').innerHTML = usersData.users.map(u => `
    <div class="user-row ${esc(u.status)}">
      <div>
        <strong>${esc(u.displayName)}</strong> <span class="muted">@${esc(u.username)}</span>
        <span class="pill">${esc(u.role)}</span>
        <span class="pill">${esc(u.status)}</span>
        ${u.github ? `<span class="pill">🐙 @${esc(u.github.login)}</span>` : ''}
        <div class="muted small">Joined: ${new Date(u.createdAt).toLocaleString()}${u.lastLoginAt ? ' • Last login: ' + new Date(u.lastLoginAt).toLocaleString() : ''}</div>
      </div>
      <div class="row">
        ${u.id === me.id ? '<span class="muted small">(আপনি)</span>' : `
          ${u.status !== 'approved' ? `<button class="btn start small-btn" data-admin-action="approve" data-id="${u.id}">✅ Approve</button>` : ''}
          ${u.status === 'pending' ? `<button class="btn stop small-btn" data-admin-action="reject" data-id="${u.id}">❌ Reject</button>` : ''}
          ${u.status === 'approved' ? `<button class="btn restart small-btn" data-admin-action="disable" data-id="${u.id}">🚫 Disable</button>` : ''}
          ${u.status === 'disabled' || u.status === 'rejected' ? `<button class="btn ghost small-btn" data-admin-action="enable" data-id="${u.id}">↩ Enable</button>` : ''}
          <button class="btn danger-outline small-btn" data-admin-action="delete" data-id="${u.id}">🗑</button>`}
      </div>
    </div>`).join('') || '<div class="empty">কোনো user নেই।</div>';
  $('admin-bots').innerHTML = adminBots.length
    ? adminBots.map(b => botCard(b, true)).join('')
    : '<div class="empty">কোনো bot নেই।</div>';
  $('admin-audit').innerHTML = stats.audit.map(a =>
    `<div>[${new Date(a.at).toLocaleString()}] <strong>${esc(a.actor)}</strong> — ${esc(a.action)} ${esc(a.detail)}</div>`
  ).join('') || '—';
}
$('refresh-admin').addEventListener('click', () => loadAdmin().then(() => toast('Refreshed', 'success')).catch(e => toast(e.message, 'error')));
document.addEventListener('click', async e => {
  const btn = e.target.closest('[data-admin-action]');
  if (!btn) return;
  const id = btn.dataset.id;
  const action = btn.dataset.adminAction;
  try {
    if (action === 'delete') {
      if (!confirm('এই user ও তার সব bot delete করবেন?')) return;
      await api(`/api/admin/users/${id}`, { method: 'DELETE' });
      toast('User deleted', 'success');
    } else {
      await api(`/api/admin/users/${id}/${action}`, { method: 'POST', body: {} });
      toast(`User ${action} করা হয়েছে ✅`, 'success');
    }
    await loadAdmin();
    await refreshBots();
  } catch (err) { toast(err.message, 'error'); }
});

// ---------- Boot ----------
(async function boot() {
  const hash = new URLSearchParams(location.hash.replace(/^#/, ''));
  if (hash.get('notice')) authMessage(hash.get('notice'), true);
  if (hash.get('error')) authMessage(hash.get('error'), false);
  if (location.hash) history.replaceState(null, '', location.pathname);
  try {
    const config = await api('/api/config');
    if (!config.githubOAuthEnabled) {
      $('oauth-btn').classList.add('hidden');
      $('oauth-note').classList.remove('hidden');
    }
  } catch { /* config is optional */ }
  try {
    const data = await api('/api/me');
    if (data.user && data.user.status === 'approved') enterDashboard(data.user);
  } catch { /* not logged in — auth screen stays */ }
  setInterval(() => {
    if (me && !document.hidden) refreshBots().catch(() => {});
  }, 8000);
})();
