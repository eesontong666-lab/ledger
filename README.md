# Ledger · 手机记账

A phone-only bookkeeping app for iPhone: double-tap the back of the phone on a payment screen and the expense is logged automatically. Your own copy, your own data, free to run.

手机专用的记账 App：在付款成功的画面轻点 iPhone 背面两下，就自动记一笔。每个人有自己独立的一套，资料只属于自己，免费。

- 🔒 只用一个 6 位密码进入 / one 6-digit passcode, no email login
- 📸 截图自动记账（金额、商家、分类），钱进来的画面会记成收入 / screenshot logging for money out and money in
- 🧠 认得常见商家（McDonald's、Petronas、Grab…），认不出时弹出选单问你，选过一次就记住 / recognises common merchants, asks when unsure, remembers your answer
- 🧾 一张截图里有好几笔交易（银行的活动列表）也能一次记下，不会重复 / one screenshot of your activity list logs every expense in it
- 🏷️ 分类可以自己加 / add your own categories
- 🏦 有好几个账户时，记账后会问你是用哪一个付的 / asks which account you paid with
- 💱 外币（USD、USDT、SGD…）自动按消费当天的汇率换成马币 / foreign currencies converted to RM
- 🧋🍜🚗🛍️ 分类：奶茶/饮料、餐饮、交通、购物、娱乐、账单、日用、转账给人、其他。自己户口之间是内部转账，不算支出
- 🏦 银行账户、投资、负债，各自的进出记录
- 🔀 收入按比例自动分进各账户 / income split across accounts
- 🎯 储蓄目标可以绑定账户，实时看进度

---

## 👉 一步一步的安装教学 · Step-by-step setup guide

**https://eesontong666-lab.github.io/ledger/**

用手机或电脑打开，照着每一步点就可以（中文 / English）。
Open it on your phone or computer and follow each step.

---

## 安装（大约 10 分钟，只做一次）· Install (about 10 minutes, once)

你需要两个免费账号 / You need two free accounts:

1. **GitHub** — <https://github.com/signup>
2. **Vercel** — <https://vercel.com/signup> → 选 **Continue with GitHub**，方案选 **Hobby**（免费）

然后点这个按钮 / Then click this button:

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Feesontong666-lab%2Fledger&project-name=my-ledger&repository-name=my-ledger&stores=%5B%7B%22type%22%3A%22integration%22%2C%22integrationSlug%22%3A%22supabase%22%2C%22productSlug%22%3A%22supabase%22%2C%22protocol%22%3A%22storage%22%7D%5D)

在打开的页面里照顺序做 / On the page that opens:

1. **Create Git Repository** — 直接点 **Create**。
2. **Add Supabase**（数据库 / the database）— 点 **Add**，接受条款，Region 选 **Singapore (Southeast Asia)**，Plan 选 **Free**，点 **Create**。
3. 点 **Deploy**，等大约 2 分钟 / wait about 2 minutes.
4. 出现恭喜画面后，点预览图打开你的网站。这个网址就是你的 App，把它记下来。
   When the congratulations screen appears, click the preview to open your site. That address is your app — keep it.

数据库的表会在部署时自动建好，不用做任何设定。
The database tables are created automatically during deployment.

## 第一次使用 · First use (on your iPhone)

1. 用 **Safari** 打开你的网址 / Open your address in **Safari**.
2. 设一个 **6 位密码**（输入两次）/ Set a **6-digit passcode** (enter it twice).
   第一个设密码的人就是这个账本的主人，所以部署好后马上设。
   Whoever sets it first owns the ledger, so do this right after deploying.
3. 点 **分享 → 添加到主屏幕** / Tap **Share → Add to Home Screen**.
4. 进 **账户**，加上你的银行账户和余额 / Go to **Accounts** and add your bank accounts.
5. 进 **设置 → 截图记账**，照页面上的 3 步做（右上角可以切换 中 / EN）：
   Go to **Settings → Screenshot Logging** and follow the 3 steps (switch 中 / EN at the top right):
   生成专属链接 → 下载快捷指令 → 设置「轻点背面两下」
   generate your personal link → download the shortcut → turn on Back Tap › Double Tap

## 要知道的事 · Good to know

- **忘记密码 / Forgot the passcode**：到 Supabase → Table Editor → `app_passcode`，把 `passcode_hash` 清空（设成 NULL），再打开 App 就会让你重新设置。
  In Supabase → Table Editor → `app_passcode`, set `passcode_hash` to NULL; the app will ask for a new one.
- **太久没用会暂停 / Pauses when idle**：Supabase 免费版大约一星期没人用就会暂停。登录 <https://supabase.com/dashboard> 点 **Restore** 即可，资料不会丢。
  The free Supabase plan pauses after about a week without use. Open the dashboard and click **Restore**; nothing is lost.
- **截图识别 / Screenshot reading**：按马来西亚的 RM 付款画面调校（Ryt Bank 的交易详情最准）。别的银行可能读不准，可以在交易里手动改分类。
  Tuned for Malaysian RM payment screens (Ryt Bank works best). Other banks may be less accurate; you can fix the category on any entry.
- **更新 / Updates**：会自动更新。你的这一份每天会去原始代码库看一次，有新版本就更新并重新部署，账本资料不受影响。在 App 的 设置 → 版本与更新 可以看状态，也可以马上更新。
  Your copy checks the original repository once a day, updates itself and redeploys; your data is untouched. See Settings → 版本与更新 in the app.
- 这是个人工具，不提供任何理财或投资建议。/ A personal tool; it gives no financial or investment advice.

## 开发 · Development

Next.js + Supabase。数据库结构在 `supabase/setup.sql`（可重复执行）。本机运行：

```bash
npm install
npm run dev
```

需要 `.env.local`：`NEXT_PUBLIC_SUPABASE_URL`、`NEXT_PUBLIC_SUPABASE_ANON_KEY`、`SUPABASE_SERVICE_ROLE_KEY`。

## 导入历史流水 · Import a statement

流水和账户余额不要提交到这个公开仓库，也不要放进会被网站公开访问的目录。文件留在自己电脑上，用脚本写进数据库。可以重复跑，同一笔 id 不会记两次。

Keep the CSV and the accounts file off git and off any public folder. The script writes them into the database. Running it again updates the same ids and does not add duplicates.

```bash
POSTGRES_URL="postgres://..." node scripts/import-ledger.mjs \
  --ledger /path/to/ledger.csv \
  --accounts /path/to/accounts.json
```

先加 `--dry-run` 只检查、不写入。连接串用 Vercel 里 Supabase 的 `POSTGRES_URL`（或 `DATABASE_URL`）。不填 `LEDGER_USER_ID` 时，用已经设过密码的那个人。

余额按 JSON 里的 `balance_as_of`（默认 2026-11-30）写成当天结束时的数字。如果这个户口已经有更晚的交易，脚本不会改它的余额。

捷径不用改。截图还是 POST `{ "text": "...", "v": "2" }` 到原来的 `/api/capture/<token>`。认不出户口时通知里会让你选一次，选过就记住。自己户口之间的转账如果只认出一边，另一边打开 App 选。

## 券商余额 · Broker balances

BingX、IBKR 和 Tiger 的总额、入金、出金会每天自己写进原来的三个投资户口（BINGX 储备金、IBKR、Tiger Broker）。页面不用改。IBKR WINZ 不动。

公开仓库用 GitHub Actions，不花钱，也不用把仓库改成私有。每天马来西亚时间 06:30 跑一次（美国股市收盘之后），也可以到 Actions → Sync broker balances → Run workflow 马上跑。Vercel 的定时任务要重新部署才生效，而这个项目没有跟 Git 连着，所以不用它。

钥匙只放在 GitHub → Settings → Secrets and variables → Actions。不要写进代码，也不要贴进聊天。

| Secret | 做什么 |
| --- | --- |
| `SUPABASE_SERVICE_ROLE_KEY` | 写入数据库。网站上现在没有这把钥匙 |
| `BINGX_API_KEY` / `BINGX_API_SECRET` | BingX。新钥匙默认只读，保持只读 |
| `IBKR_FLEX_TOKEN` / `IBKR_FLEX_QUERY_ID` | IBKR Flex。Token 只能读报表 |
| `TIGER_ID` / `TIGER_PRIVATE_KEY` / `TIGER_ACCOUNT` | Tiger。私钥也能下单，同步只会查询资产和出入金 |
| `TIGER_LICENSE` | 例如 `TBSG`、`TBNZ`、`TBHK`、`TBUS` |

可选：`LEDGER_USER_ID`（不填就按 `eesontong666@gmail.com` 找）、`IBKR_ACCOUNT`（报表里有多于一个账户时必填，避免碰到 IBKR WINZ）、`BROKER_HISTORY_DAYS`（默认 365）、`BINGX_ACCOUNT_TYPE`、`TIGER_SERVER_URL`。

缺哪一家的钥匙，就跳过那一家，不会把余额清成 0，另外两家照常。还没放 `SUPABASE_SERVICE_ROLE_KEY` 时，一次券商请求都不会发。

余额写成平台报的总额换成马币（稳定币按美元，用账本原来的免费汇率），不是在旧数字上再加减。所以原来手填的整数会被换成当天的马币金额。买卖、分红和手续费不单独记一行，它们已经在这个总额里。入金和出金记成内部转账，id 固定（`bingx:dep:…`、`ibkr:…`、`tiger:fund:…`），重复跑不会多出一行，也不会改掉已经记好的流水。

BingX 默认把所有钱包的 USDT 估值加在一起。如果「BINGX 储备金」只该是其中一个钱包，设置 `BINGX_ACCOUNT_TYPE`（例如 `sopt`）。

IBKR 的 Flex Query 要包含 Account Information、Equity Summary in Base，以及 Cash Transactions，日期范围用最近一年。只把 IBKR 那个账户放进去，不要放 IBKR WINZ。

本机看示例、不写数据库：

```bash
node scripts/sync-brokers.mjs --dry-run
```

有钥匙但只想看、不写入：`node scripts/sync-brokers.mjs --preview`。
