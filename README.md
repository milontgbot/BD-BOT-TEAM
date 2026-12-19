# 🚀 MILON HOSTING v2.0.0 — Fixed Bot Panel

আগের এক-ফাইলের HTML panel-এর সব সমস্যা ঠিক করে নতুন করে বানানো হয়েছে। এখন এটি একটি **আসল server panel**: control আপনার (admin-এর) হাতে, user request approve/reject করা যায়, GitHub token/OAuth login আছে, আর cookie ও Telegram bot token দিয়ে সরাসরি bot run করা যায়।

> ⚠️ **গুরুত্বপূর্ণ:** আগেরটা শুধু HTML ছিল বলে admin control সম্ভব ছিল না (browser-এ যা আছে সবাই দেখতে পারে)। এই version চালাতে একটি server/VPS/PC লাগবে যেখানে Node.js চলবে। Bot গুলো সেই server-এই চলবে — GitHub Actions-এর ৬ ঘণ্টার limit আর থাকবে না, কিন্তু server বন্ধ হলে bot-ও বন্ধ হবে।

## ✨ Features

### 👑 Admin control (আপনার চাওয়া #১)
- কেউ register করলে বা GitHub দিয়ে প্রথমবার login করলে **pending request** আসবে।
- Admin Panel থেকে **Approve / Reject / Disable / Enable / Delete** করা যাবে।
- Approve না করা পর্যন্ত কেউ login-ই করতে পারবে না।
- Reject/Disable করলে সেই user-এর session বন্ধ হয়ে যাবে এবং চলমান bot auto-stop হবে।
- Admin সব user-এর bot দেখতে, start/stop/delete করতে পারবে। Recent activity log-ও আছে।

### 🔐 Login (আপনার চাওয়া #২)
- **Username + Password** (register → admin approval)
- **GitHub Token** দিয়ে login (প্রথমবার admin approval লাগবে)
- **GitHub OAuth** ("GitHub দিয়ে Login" button) — `.env`-তে Client ID/Secret বসালে চালু হবে
- Token browser-এর localStorage-এ থাকে না; server-এ **AES-256-GCM encrypted** থাকে। Session cookie HttpOnly।

### 🤖 Bot run (আপনার চাওয়া #৩)
| Type | যা লাগবে | কীভাবে চলে |
|---|---|---|
| ✈️ **Telegram Bot** | শুধু BotFather-এর token | Repo না দিলে **built-in bot** সরাসরি চলবে (`/start`, `/help`, `/ping` + echo)। Repo দিলে আপনার code চলবে, token `TELEGRAM_BOT_TOKEN` + `BOT_TOKEN` env-তে যাবে। |
| 🍪 **Cookie/AppState Bot** | Repo URL + cookie/appstate JSON | Cookie bot folder-এ `appstate.json` + `cookies.txt` হিসেবে বসে, env-তেও `APPSTATE`/`COOKIE` যায়। শুধু cookie দিয়ে code ছাড়া bot চলা সম্ভব নয় — তাই repo লাগবে। |
| 🐙 **GitHub Repo Bot** | Repo URL বা repo list থেকে select | Clone → dependency install → start। Private repo-র জন্য GitHub connect করা থাকলেই হবে। |

- Node bot: `package.json` থাকলে `npm install` auto, start command auto-detect (`npm start` / `index.js` ইত্যাদি)।
- Python bot: `requirements.txt` থাকলে আলাদা venv-তে `pip install`, `main.py` auto-detect।
- **Live logs** (আসল bot output), start/stop/restart, crash হলে auto-restart (সর্বোচ্চ ৫ বার), server restart হলে চলমান bot আবার চালু হয়।
- প্রতিটা bot আলাদা `PORT` (10000+) ও আলাদা folder পায়। Environment variable দেওয়া যায়।
- Log-এ token/secret auto-hide (redact) হয়।

## ▶️ চালানোর উপায়

### Option A: নিজের PC / VPS-এ সরাসরি (সবচেয়ে সহজ)
শর্ত: [Node.js 18+](https://nodejs.org) ও `git` install থাকতে হবে। কোনো `npm install` লাগবে না (zero dependency)।

```bash
cp .env.example .env     # .env খুলে ADMIN_PASSWORD বদলে দিন
node server.js
```
Browser-এ খুলুন: `http://localhost:3000` — `.env`-এর admin username/password দিয়ে login করুন।

> `.env`-তে `ADMIN_PASSWORD` না দিলে প্রথম run-এ random password তৈরি হয়ে `data/INITIAL_ADMIN_PASSWORD.txt` ফাইলে থাকবে। Login করে Settings থেকে password বদলে ফেলুন (ফাইলটি auto-delete হবে)।

VPS-এ 24/7 চালাতে [pm2](https://pm2.keymetrics.io) ব্যবহার করুন:
```bash
npm install -g pm2
pm2 start server.js --name milon-hosting
pm2 save && pm2 startup
```

### Option B: Docker
```bash
cp .env.example .env     # ADMIN_PASSWORD বদলে দিন
docker compose up -d --build
```
তারপর `http://আপনার-server-IP:3000`। Data `./data` folder-এ থাকবে।

### 🌐 Domain + HTTPS (সুপারিশ করা হয়)
Panel internet-এ খুললে অবশ্যই HTTPS ব্যবহার করুন (token/password যাবে)। Nginx/Caddy দিয়ে reverse proxy করে `.env`-তে `BASE_URL=https://আপনার-domain` বসান। Caddy দিয়ে সবচেয়ে সহজ:
```
panel.example.com {
    reverse_proxy localhost:3000
}
```

## 🐙 GitHub OAuth setup (optional)
1. https://github.com/settings/developers → **New OAuth App**
2. Homepage URL: আপনার panel URL, Authorization callback URL: `https://আপনার-domain/auth/github/callback`
3. পাওয়া Client ID/Secret `.env`-তে বসান:
   ```
   BASE_URL=https://আপনার-domain
   GITHUB_CLIENT_ID=xxxx
   GITHUB_CLIENT_SECRET=xxxx
   ```
4. Server restart করুন। OAuth দিয়ে আসা নতুন user-ও admin approval-এর অপেক্ষায় থাকবে।
5. নিজের GitHub username-কে auto-admin করতে: `ADMIN_GITHUB_LOGINS=আপনার-github-username`

## ⚙️ .env settings
| Variable | কাজ |
|---|---|
| `PORT` / `HOST` | Panel কোন port-এ চলবে (default 3000) |
| `ADMIN_USERNAME` / `ADMIN_PASSWORD` | প্রথম run-এ admin account |
| `BASE_URL` | Public URL (OAuth + secure cookie-র জন্য) |
| `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` | GitHub OAuth login |
| `ADMIN_GITHUB_LOGINS` | এই GitHub user-রা auto-admin |
| `ENCRYPTION_KEY` | Secret encryption key (না দিলে auto তৈরি হয় `data/.encryption-key`-তে) |
| `DATA_DIR` | Data folder-এর জায়গা (default `./data`) |

## 🔒 Security — অবশ্যই পড়ুন
- **শুধু বিশ্বস্ত user approve করুন।** Approved user-এর bot code আপনার server-এ চলে — খারাপ code server-এর ক্ষতি করতে পারে। অপরিচিতদের জন্য চালালে আলাদা VPS/Docker-এ রাখুন।
- `data/` folder-এ সব user, encrypted token/cookie আর bot files থাকে। **Backup নিন** (`data/db.json` + `data/.encryption-key` একসাথে; key হারালে saved token/cookie আর পড়া যাবে না)। `data/` কখনো GitHub-এ push করবেন না (`.gitignore`-এ দেওয়া আছে)।
- GitHub token-এ শুধু দরকারি permission দিন (`repo`, দরকার হলে `workflow`)। Panel bot code-এর কাছে GitHub token পাঠায় না।
- Cookie/appstate মানে পুরো অ্যাকাউন্টের access — কারো cookie অন্য কাউকে দেবেন না, নিজেরটাও সাবধানে রাখুন।
- Admin password শক্তিশালী রাখুন, HTTPS ছাড়া internet-এ খুলবেন না।

## 🛠️ Troubleshooting
| সমস্যা | সমাধান |
|---|---|
| "Admin approval-এর অপেক্ষায়" | Admin দিয়ে login করে Admin Panel → Approve করুন। |
| Bot start হয়ে সাথে সাথে বন্ধ | Logs দেখুন — বেশিরভাগ সময় start command, missing env/cookie, বা code error। |
| Private repo clone fail | Settings থেকে GitHub token connect করুন, অথবা bot form-এ token দিন। Token-এ `repo` permission থাকতে হবে। |
| "Start command খুঁজে পাইনি" | Bot form-এ Start Command নিজে লিখুন (যেমন `node index.js`)। |
| Telegram "Conflict: terminated by other getUpdates" | একই token দিয়ে অন্য কোথাও bot চলছে — আগেরটা বন্ধ করুন। |
| Port 3000 ব্যস্ত | `.env`-তে `PORT=3001` ইত্যাদি বদলে দিন। |
| OAuth button দেখাচ্ছে না | `.env`-তে Client ID/Secret বসিয়ে server restart করুন। |

## 📁 Project structure
```
server.js          # পুরো backend (auth, admin, bot runner) — zero dependency
public/
  index.html       # Panel UI
  app.js           # Frontend logic
  style.css        # Design (কোনো CDN লাগে না)
docs/BUGFIXES.md   # আগের version-এর সব সমস্যা ও সমাধান
.env.example       # Settings-এর নমুনা
Dockerfile / docker-compose.yml
data/              # runtime data (auto তৈরি হয়, backup নিন)
```
