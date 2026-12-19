# 🚀 MILON HOSTING — GitHub Run Website

Website চলে **GitHub Pages**-এ (কখনো অফ হয় না), bot চলে user-এর
নিজের fork repo-র **GitHub Actions**-এ। Bot প্রায় ৫ ঘণ্টা ৪০ মিনিট
চলার পর নিজেই নতুন run শুরু করে (handover), তাই বারবার run করতে হয় না।
মাঝে কয়েক সেকেন্ডের বিরতি হতে পারে — এটা GitHub-এর সীমা।

## User-এর জন্য (সহজ ধাপ)

1. Website খুলে GitHub token দিয়ে login করুন
   (token-এ `repo` ও `workflow` permission থাকতে হবে)।
2. Approved না হলে **Request পাঠান** button চাপুন, admin approve
   করলে আবার login করুন।
3. নিজের fork করা bot repo বেছে নিন।
4. **Workflow Setup করুন** button চাপুন (একবারই লাগবে)।
5. Bot-এর secret GitHub-এ বসান (একবারই লাগবে):
   repo → Settings → Secrets and variables → Actions →
   Telegram bot হলে `BOT_TOKEN`, Messenger/cookie bot হলে `APPSTATE`।
6. বড় **▶ RUN** button চাপুন। ব্যস!

## Admin-এর জন্য

- Website-এ নিজের token দিয়ে login করলেই **Admin Panel** দেখাবে।
- নতুন request এলে **Approve** চাপলেই সেই user `approved.json`-এ
  যোগ হয়ে যাবে, **Reject** চাপলে request বন্ধ হয়ে যাবে।
- কে admin/user তা থাকে repo-র `approved.json` ফাইলে। শুধু admin-এর
  token দিয়েই এটা বদলানো যায়, তাই control পুরোপুরি admin-এর হাতে।

## জানা দরকার

- প্রতিটা user-এর bot তার নিজের GitHub account-এর Actions-এ চলে,
  তাই খরচ/সীমা যার যার নিজের। Public repo-তে Actions সাধারণত free।
- GitHub Actions 24/7 server হিসেবে বানানো নয়; handover-এ ছোট
  বিরতি বা মাঝে মাঝে run fail হতে পারে। Bot একদম বন্ধ হয়ে গেলে
  website থেকে আবার RUN চাপলেই হবে।
- Token কারো সাথে share করবেন না। Website token শুধু browser
  tab-এ রাখে, কোথাও পাঠায় না (শুধু GitHub API-তে যায়)।
