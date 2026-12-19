# 🚂 Railway-তে MILON HOSTING চালানো (ঝামেলা ছাড়া)

আপনি যেটা চান — Railway-র মতো hosting, যেখানে website থেকে bot run
করা যাবে — সেটাই এই panel। একবার Railway-তে তুলে দিলে তারপর সব
কাজ website থেকেই: user approve, bot create, start/stop, logs।
GitHub শুধু code রাখার জায়গা; GitHub-এ push করলে Railway নিজে
নতুন version deploy করে দেবে।

## ধাপে ধাপে

1. **railway.app**-এ GitHub account দিয়ে login করুন।
2. **New Project → Deploy from GitHub repo → `BD-BOT-TEAM`** বেছে নিন।
   (Railway-র GitHub app-কে এই repo-র access দিতে হবে।)
3. Service তৈরি হলে **Variables** tab-এ এগুলো বসান:
   - `ADMIN_USERNAME` = `admin`
   - `ADMIN_PASSWORD` = আপনার শক্তিশালী password
   - `ENCRYPTION_KEY` = লম্বা random লেখা (কমপক্ষে ৩২ character;
     একবার বসালে আর বদলাবেন না, বদলালে saved token/cookie পড়া যাবে না)
   - `DATA_DIR` = `/app/data`
   - `PORT` বসাবেন না — Railway নিজে দেয়, panel নিজে পড়ে নেয়।
4. **Volume যোগ করুন (সবচেয়ে জরুরি):** service-এর settings থেকে
   volume তৈরি করে mount path দিন **`/app/data`**।
   এটা না দিলে প্রতিবার deploy/restart-এ সব user আর bot মুছে যাবে।
5. **Settings → Networking → Generate Domain** চাপুন। পাওয়া URL-টা
   Variables-এ `BASE_URL` হিসেবে বসান (যেমন
   `https://milon-hosting-production.up.railway.app`), তারপর redeploy করুন।
6. Domain খুলে admin username/password দিয়ে login করুন। ব্যস —
   এবার user-রা register করবে, আপনি approve করবেন, তারা bot চালাবে।

## জানা দরকার

- Railway-র Hobby plan সাধারণত মাসে **$5** থেকে শুরু; bot বেশি
  চললে usage অনুযায়ী খরচ বাড়তে পারে। Free trial দিয়ে আগে test
  করে দেখতে পারেন।
- সব bot একই container-এ চলে, তাই অনেক ভারী bot একসাথে চালালে
  RAM/CPU বেশি লাগবে। শুধু বিশ্বস্ত user approve করুন — তাদের code
  আপনার server-এই চলে।
- GitHub-এ নতুন push দিলে Railway auto-redeploy করে; তখন চলমান
  bot গুলো panel নিজে আবার চালু করে দেয় (কয়েক সেকেন্ডের বিরতি হবে)।
- `data/`-ই সবকিছু (user, bot, encrypted token)। Volume থাকলে
  সেটা সুরক্ষিত, তবু মাঝে মাঝে backup রাখা ভালো।

## Render দিয়ে test করতে চাইলে

Repo-তে `render.yaml` দেওয়া আছে — Render-এ **New → Blueprint**
দিয়ে repo connect করলেই deploy হবে। কিন্তু free plan-এ disk নেই
বলে restart-এ data মুছে যাবে আর ১৫ মিনিট idle হলে server ঘুমিয়ে
bot বন্ধ হয়ে যাবে। তাই Render শুধু দেখে নেওয়ার জন্য, আসল
ব্যবহারের জন্য Railway বা VPS।
