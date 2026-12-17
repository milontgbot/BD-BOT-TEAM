actions-host

GitHub Actions-এ চলা বট হোস্টিং সাইট। Actions সাইট চালায়, cloudflared tunnel পাবলিক লিংক দেয়,
আর লিংকটা GitHub Pages-এর স্থায়ী ঠিকানায় redirect হিসেবে প্রকাশ হয়।

সেটআপ

1. এই ফোল্ডারের সব ফাইল একটা নতুন GitHub রিপোতে push করো (public রাখলে Actions মিনিট আনলিমিটেড)।
2. রিপো > Settings > Secrets and variables > Actions > নতুন secret:
   ◦ SECRET            : লম্বা random লেখা (cookie সই করতে)
   ◦ ENCRYPTION_KEY    : আলাদা লম্বা random লেখা (state এনক্রিপ্ট করতে), কখনো বদলাবে না
   ◦ ALLOWED_USERS     : (প্রস্তাবিত) অনুমতি পাওয়া GitHub username, কমা দিয়ে। যেমন: user1,user2
3. রিপো > Settings > Actions > General > Workflow permissions = Read and write
4. Actions ট্যাব > Host > Run workflow
5. প্রথম রান শেষে gh-pages branch তৈরি হবে। Settings > Pages > Source: gh-pages / root
6. সাইটের স্থায়ী ঠিকানা: https://.github.io//

ইউজারের জন্য

• সাইটে খুলে GitHub token (repo permission) দিয়ে Connect
• বটের রিপো বেছে Run / Stop / Restart
• SECRET জাতীয় জিনিস রিপোতে না রেখে Env পেজে দাও
• রিপোতে npm start দিয়ে বট চালু হতে হবে
