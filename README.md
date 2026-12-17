mini-host setup

1. VPS-এ Docker + Node 18+ + git ইনস্টল করো।
2. GitHub > Settings > Developer settings > Personal access tokens
(classic) > repo permission দিয়ে টোকেন বানাও।
3. cp .env.example .env  (SESSION_SECRET বদলাও)
4. npm install
5. node --env-file=.env server.js   (সবসময় চালু রাখতে pm2 ব্যবহার করো)
6. Caddy/Nginx দিয়ে HTTPS দাও (টোকেন ও লগইনের জন্য জরুরি)।
7. ব্রাউজারে সাইট খুলে টোকেন দিয়ে Connect করো, রিপোর পাশে Run চাপো।

রিপোর নিয়ম

• Dockerfile থাকলে সেটা দিয়ে build হবে।
• না থাকলে Node.js ধরে npm install আর npm start চলবে।
• বটকে process.env.PORT পোর্টে শুনতে হবে।
• টোকেন/সিক্রেট রিপোতে না রেখে সাইটের Env পেজে দাও।
