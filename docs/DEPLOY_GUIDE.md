# GrowBot MVP 部署手册（小白版）

> 这份手册假设你：
> - 用的是 Mac
> - 装过 Node.js 但没用过 Vercel
> - 没怎么用过 git push 到 GitHub
> - 想在 1-2 小时内把产品发给第一批用户
>
> **每一步都写清楚了"在哪儿做、点什么、输入什么"**。看完整个流程心里有底了再开始动手。

---

## 📋 总览

整个流程分两大块：

| 块 | 你要做什么 | 工作量 |
|---|---|---|
| **A. 让产品支持多用户**（不做这步，多人用会互相覆盖数据） | 让 Claude 帮你改代码 + 你做几次本地验证 | 30 分钟 |
| **B. 部署到 Vercel**（让用户用浏览器就能访问） | GitHub 推代码 + Vercel 配置 + 配 KV 数据库 | 1 小时 |

**做之前先准备好这三样**（缺一不可）：

- [ ] **GitHub 账号**（github.com 注册，免费）
- [ ] **Vercel 账号**（vercel.com，用 GitHub 一键登录即可，免费）
- [ ] **DeepSeek API Key**（你已经有了，在 `.env.local` 里）

---

## A. 让产品支持多用户（30 分钟）

### A1. 让 Claude 帮你改代码

直接对 Claude 说：

> 请帮我做"方案 4：多用户隔离"。具体做这三件事：
> 1. 在项目根目录新建 `middleware.ts`，给每个访客发 `uid` cookie
> 2. 重写 `lib/store.ts`：内部用 `next/headers` 的 `cookies()` 自动取 uid；后端双模式——生产环境用 `@vercel/kv`（`@vercel/kv` 依赖也请帮我加到 `package.json`），开发环境用本地 `data/store_<uid>.json`
> 3. 把所有调用 `store.xxx()` 的 26 处都改成 `await store.xxx()`，必要时把外层函数改 async
>
> 改完后请告诉我哪些文件改了，再帮我跑一次 `npx tsc --noEmit` 确认类型没问题。

等 Claude 改完会列出文件清单，**这一步你不需要看代码**。

---

### A2. 安装新依赖

打开终端，**确保当前目录是项目根**（命令行最前面应该有 `ai投顾`）：

```bash
cd ~/Desktop/ai投顾_restored/ai投顾
```

然后装 KV 客户端：

```bash
npm install @vercel/kv
```

如果看到 `added X packages` 就成功了。如果报错，告诉 Claude 让它帮你排查。

---

### A3. 本地验证：多用户数据真的隔离了吗？

#### A3.1 重启 dev server

先杀掉旧的 dev server：

```bash
lsof -ti:3000,3001 | xargs kill -9 2>/dev/null
```

启动新的：

```bash
npm run dev
```

看到 `✓ Ready in X.Xs` 就 OK，记住它给的端口（通常是 3000 或 3001）。

#### A3.2 用浏览器测两个独立账号

1. 打开 **Chrome 普通窗口** → 访问 `http://localhost:3001` （端口换成你的）
2. 走完 onboarding 问卷，假装是用户 A，姓名填"张三"
3. 在持仓页加 1-2 只基金
4. 现在打开 **Chrome 隐身窗口**（⌘+Shift+N）→ 访问同样地址
5. 应该看到一个**全新的 onboarding**（不是已登录状态）
6. 把这个当作用户 B，姓名填"李四"，加不同的基金
7. **关键验证**：回到普通窗口刷新——张三的数据应该还在，**没被李四覆盖**

✅ 如果两边数据独立 = 改造成功
❌ 如果数据互相覆盖 = 告诉 Claude，说"两个浏览器看到的是同一份数据，store 隔离没生效"

#### A3.3 检查 data 文件夹

终端跑：

```bash
ls data/
```

应该看到类似：

```
store_<一串UUID>.json
store_<另一串UUID>.json
```

每个 UUID 是一个浏览器（一个用户）。看到两个文件就对了。

---

## B. 部署到 Vercel（1 小时）

### B1. 把代码推到 GitHub

#### B1.1 检查 .gitignore 防止泄密

```bash
cat .gitignore | grep -E "(.env|data|.next|node_modules)"
```

应该看到 4 行输出。如果**少了任何一行**，跑这个补上：

```bash
cat >> .gitignore << 'EOF'
.env.local
.env*.local
data/
.next/
node_modules/
EOF
```

#### B1.2 初始化 git（如果还没初始化）

```bash
git status
```

- 如果说 `fatal: not a git repository` → 跑下面这一段
- 如果显示文件状态 → 跳到 B1.3

```bash
git init
git add .
git commit -m "feat: GrowBot MVP initial commit"
```

#### B1.3 在 GitHub 网页上建仓库

1. 浏览器打开 https://github.com/new
2. **Repository name**：填 `growbot-mvp`
3. **Description**（可留空）
4. **Privacy**：选 **Private**（重要！不要选 Public，会把所有代码公开）
5. **不要勾** "Add a README"、"Add .gitignore"、"Add a license"（你已经有这些了）
6. 点最下面绿色按钮 **"Create repository"**

#### B1.4 把本地代码推上去

GitHub 创建完会给你一段命令。**忽略它给的命令**，用下面这段（更可靠）：

```bash
# 把 YOURNAME 替换成你的 GitHub 用户名
git remote add origin https://github.com/YOURNAME/growbot-mvp.git
git branch -M main
git push -u origin main
```

第一次推会要你登录：
- **Username**：你的 GitHub 用户名
- **Password**：**这里不是 GitHub 密码**！需要"Personal Access Token"

#### B1.5 如果让你输 Token 但你没有

1. 打开 https://github.com/settings/tokens/new
2. **Note**：填 `growbot-deploy`
3. **Expiration**：选 30 days（够用就行）
4. **Select scopes**：只勾 **`repo`** 这一个就行
5. 拉到最下面点 **"Generate token"**
6. 页面会显示一串 `ghp_xxxxxxxxxx...`——**立即复制**（关了就再也看不到）
7. 回到终端，把刚才让你输密码的地方粘贴这个 token

推送成功后会看到 `Branch 'main' set up to track 'origin/main'`。

刷新 GitHub 仓库页面应该能看到所有文件。

---

### B2. 在 Vercel 上创建项目

#### B2.1 登录 Vercel

1. 浏览器打开 https://vercel.com
2. 右上角点 **"Sign Up"** 或 **"Login"**
3. 选 **"Continue with GitHub"**
4. 授权 Vercel 访问你的 GitHub

#### B2.2 导入项目

1. Vercel 首页右上角点 **"Add New..."** → **"Project"**
2. 第一次用会让你装"Vercel for GitHub"：
   - 点 **"Install"** 或 **"Adjust GitHub App Permissions"**
   - 选 **"Only select repositories"**
   - 勾上 **`growbot-mvp`**
   - 点 **"Install"** 或 **"Save"**
3. 回到 Vercel 导入页面，你应该看到 `growbot-mvp` 仓库 → 点右边的 **"Import"**

#### B2.3 配置部署参数

进入 **"Configure Project"** 页面：

- **Project Name**：保持默认或改成 `growbot`
- **Framework Preset**：自动识别为 **Next.js**，不要改
- **Root Directory**：保持默认（应该是 `./`）
- **Build and Output Settings**：不要展开，全用默认

**重要**：往下找到 **"Environment Variables"** 区域 → 一条一条添加：

| Name（左边输入框） | Value（右边输入框） |
|---|---|
| `DEEPSEEK_API_KEY` | 你的 DeepSeek key（`sk-` 开头那串） |
| `OPENAI_API_KEY` | 你的 OpenAI key（**如果有**，没有就不加） |
| `TTFUND_APIKEY` | 你的天天基金 key（**如果有**，没有就不加） |

⚠️ **不要加** `ANTHROPIC_API_KEY` 和 `ANTHROPIC_BASE_URL`——你那个度小满网关 key 在 Vercel 上也调不通。

每填一行点右边 **"Add"** 按钮添加到列表。

#### B2.4 点击 Deploy

填完 env 后，往下拉到底，点 **"Deploy"** 按钮。

接下来你会看到一个进度页面，大概 2-3 分钟：
- 一开始是 `Building`
- 中间会刷一堆日志（这是 Next.js 在打包）
- 最后会显示 **"Congratulations!"** 和一个域名

✅ 成功的话页面顶部会有个绿色 checkmark，旁边显示域名（类似 `growbot-mvp-abc123.vercel.app`）

❌ 如果失败了，点 **"View Build Logs"** 看红色错误。复制最关键的几行发给 Claude 帮你排查。

#### B2.5 先别急着访问，还差一步——数据库

现在项目部署了，但 **KV 还没配，进去会报错**。继续 B3。

---

### B3. 创建 Vercel KV 数据库

#### B3.1 进入 Storage tab

部署完成的页面点 **"Continue to Dashboard"** → 进入项目主页 → 顶部菜单点 **"Storage"**

#### B3.2 创建 KV

1. 点 **"Create Database"**
2. 选 **"Marketplace Database Providers"** 或 直接选 **"KV"**（不同 Vercel 版本位置略不同；如果只看到 "Marketplace"，进去后选 **"Upstash"** → 里面有 **Redis (KV)**）
3. **Database Name**：填 `growbot-kv`
4. **Region**：⚠️**选 "Singapore (sin1)"** —— 这是离中国大陆访客最近的免费区域
5. **Plan**：选 **Free**（免费 30K 命令/月）
6. 点 **"Create"** 或 **"Continue"**

#### B3.3 把 KV 连接到项目

创建完成后会进入 KV 详情页：

1. 点 **"Connect Project"** 或 **"Link to a Project"**
2. **Project**：选 `growbot-mvp`
3. **Environments**：**Production、Preview、Development 全部勾上**
4. 点 **"Connect"**

这一步会自动给你的项目注入这几个 env：

```
KV_URL
KV_REST_API_URL
KV_REST_API_TOKEN
KV_REST_API_READ_ONLY_TOKEN
```

#### B3.4 触发重新部署（让 KV env 生效）

⚠️ 注意：新加的 env 对**已经部署的版本不生效**，必须重新部署一次。

最简单的方法：

1. 在项目主页顶部点 **"Deployments"**
2. 看到最顶上那条部署记录
3. 点最右边的 **"⋯"** 三个点
4. 点 **"Redeploy"**
5. 弹窗里点 **"Redeploy"** 确认（不要勾"Use existing Build Cache"）

等 2 分钟，新版部署完成。

---

### B4. 验证线上版本能用

#### B4.1 访问域名

打开 Vercel 项目主页顶上那个域名（类似 `https://growbot-mvp-abc123.vercel.app`），应该看到 onboarding 问卷。

#### B4.2 走完一遍流程

1. 填问卷
2. 加 1 只基金（搜代码 `110022` 易方达消费）
3. 切到"持仓"页 → 应该能看到这只基金的实时净值
4. 切到"热点资讯"页 → 点"一键抓取" → 应该出现新闻列表

#### B4.3 验证多用户隔离

1. 复制域名到 **隐身窗口** 打开
2. 应该看到一个**全新的 onboarding**（不是已登录状态）
3. 填问卷，加一只**不同的**基金
4. 回到普通窗口刷新 → 你之前加的基金还在

✅ 两个浏览器互不干扰 = 部署成功

#### B4.4 检查 KV 里真的存数据了

回到 Vercel 项目 → **Storage** → 点你的 KV → **"Data Browser"** tab → 应该能看到至少 2 个 key：

```
store:<uuid-1>     ← 普通窗口的数据
store:<uuid-2>     ← 隐身窗口的数据
```

点任一 key 能看到具体 JSON 内容。

---

### B5. （可选）绑定自定义域名

如果你想用更短的域名（比如 `growbot.你的域名.com`）：

1. Vercel 项目 → **Settings** → **Domains**
2. **Add** → 输入你的域名（比如 `growbot.example.com`）
3. Vercel 会告诉你要在你域名服务商那边加一条 **CNAME 记录** 指向 `cname.vercel-dns.com`
4. 加完 DNS 记录后 5-10 分钟生效

---

## 📨 发给用户的内容模板

部署完后，发给第一批用户的消息可以这么写：

```
hi！邀请你试用我做的 AI 投顾产品 GrowBot 🌱

链接：https://growbot-mvp-abc123.vercel.app

第一次进入会让你填一个 4 步问卷（约 2 分钟），之后会根据你的偏好给出个性化分析。

如果你不想真录入持仓，可以用截图功能上传支付宝/天天基金的持仓截图（不会上传到服务器，只是用 AI 识别字段）。

任何 bug 或意见欢迎告诉我，特别想知道：
1. 哪个功能你最常用？
2. 哪个分析最不准？
3. 你希望加什么功能？

数据是隔离的，每个浏览器一份，不会跟其他人混。
```

---

## 🆘 常见问题速查

| 现象 | 排查方向 |
|---|---|
| 部署后页面是空白 | Vercel 项目主页 → Deployments → 最新一条 → View Function Logs，看红色报错 |
| AI 分析全部显示"AI 不可用" | Vercel → Settings → Environment Variables，确认 `DEEPSEEK_API_KEY` 有值且 redeploy 过 |
| 用户的持仓数据丢失 | Vercel → Storage → KV → Data Browser，看对应 uid 的数据是否还在 |
| 多用户数据混在一起 | A3.3 那步本地没验证通过就部署了。在本地 `data/` 看看是不是只有一个 store_xxx.json |
| 热点资讯抓不到 | 财联社/东财接口偶尔限频，等 2 分钟再点"一键抓取"。Vercel Logs 会有具体报错 |
| Vercel 显示"Free Plan Limit Exceeded" | 免费档每月有 100 GB 流量、6000 分钟构建时间，正常用 30 人用不完。超了再升级 |

---

## 💰 成本预估（30 人内测 1 个月）

| 项目 | 用量 | 月成本 |
|---|---|---|
| Vercel Hobby 套餐 | 免费 | ¥0 |
| Vercel KV 免费档（30K 命令/月） | 大约用 8000 命令 | ¥0 |
| DeepSeek API | 每用户每天 ~2 万 token | ¥30-80 |
| OpenAI Vision（OCR 用） | 每用户每月 ~5 次 | ¥10-20 |
| **合计** | | **¥40-100/月** |

如果用户超过 100 人，Vercel KV 可能需要升级到 Pro 套餐（$10/月 = ¥70）。

---

## ✅ 全程 checklist

打印或者直接在文档里勾：

**A. 多用户改造**
- [ ] A1. Claude 改完代码
- [ ] A2. `npm install @vercel/kv` 成功
- [ ] A3.1 dev server 重启成功
- [ ] A3.2 普通窗口 + 隐身窗口数据互不干扰
- [ ] A3.3 `data/` 下有多个 store_xxx.json

**B. 部署**
- [ ] B1.1 .gitignore 包含 .env / data / .next / node_modules
- [ ] B1.2 git init + 首次 commit
- [ ] B1.3 GitHub 上建好 `growbot-mvp` 私有仓库
- [ ] B1.4 推送成功（github.com 上能看到文件）
- [ ] B2.1 Vercel 用 GitHub 登录
- [ ] B2.2 导入 growbot-mvp
- [ ] B2.3 环境变量填好 DEEPSEEK_API_KEY
- [ ] B2.4 第一次部署成功（看到绿色 checkmark）
- [ ] B3.2 创建 KV 数据库（Singapore 区）
- [ ] B3.3 KV 连接到项目（Prod/Preview/Dev 都勾）
- [ ] B3.4 触发 Redeploy
- [ ] B4.2 域名能访问，能加基金
- [ ] B4.3 隐身窗口数据隔离
- [ ] B4.4 KV Data Browser 能看到 store:xxx
- [ ] B5. （可选）绑定自定义域名
