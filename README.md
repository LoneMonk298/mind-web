# mind-web（思维导图笔记应用）

从 `vitepress-` 博客仓库里抽出来的思维导图笔记应用（含自带后端）：前端**纯静态无构建**，`notes/` + `shared/` 拷过去就能跑；后端是 Fastify + MySQL，源码在 `server/`。

> 仓库：`https://github.com/LoneMonk298/mind-web`（当前是**私有**仓库）。原来的草稿纸工程已停做，归档在 `..\ai-scratch-paper-archive-20261226`，确认不要了可以直接删。

## 目录

| 路径 | 内容 |
| --- | --- |
| `notes/index.html` | 整个导图应用（单文件，CSS/JS 内联，约 489 KB） |
| `notes/admin.html` | 同域账号管理页（`/notes/admin.html`） |
| `notes/vendor/` | MindElixir / KaTeX / fflate（相对路径引用，跟着 `notes/` 一起走） |
| `notes/cards/` | 卡片复习题库 JSON |
| `shared/ink.js` | 侧边草稿手写（笔迹）模块，`notes/index.html` 用 `../shared/ink.js` 引用 |
| `server/src/` | Fastify 后端：账号 / 会话 / 文档同步 / 笔迹页 / 图片 / 全量导出 / 管理员接口 |
| `server/sql/` | 建库与迁移：`schema.sql` → `phase1.sql` → `phase3.sql`（按顺序，可重复执行） |
| `server/scripts/` | 工具：`init-db.mjs`、`seed.mjs`、`img-shrink.mjs`、`img-report.mjs` |
| `deploy.sh` | 服务器侧同步脚本：`git pull` + `rsync` 到站点；**server/ 有改动时自动连后端一起部署并重启** |
| `webhook.py` | 服务器上的 GitHub Webhook 接收器：校验签名 → 只认 `refs/heads/main` → 后台跑 `deploy.sh` |

## 和站点目录的对应关系

```
仓库               宝塔站点（nginx root）
notes/     --->    /www/wwwroot/mind.lonemonk.xyz/notes/
shared/    --->    /www/wwwroot/mind.lonemonk.xyz/shared/
```

`../shared/ink.js` 这个引用决定了 **两个目录必须同级**，只传 `notes/` 会丢掉手写抽屉。

## 部署（两种，任选其一）

### A. 服务器侧拉取（推荐，零构建）

```bash
# 一次性（私有仓库：要么用只读 Deploy Key 走 SSH，要么把仓库改成 Public）
cd /www/wwwroot && git clone git@github.com:LoneMonk298/mind-web.git mind-web

# 之后每次（push 后由 webhook 自动跑，也可以手动执行）
cd /www/wwwroot/mind-web && bash deploy.sh

# 改了 server/ 会自动连后端一起部署；要强制重跑后端：
DEPLOY_API=1 bash deploy.sh
```

私有仓库直接 `https://` clone 会要账号密码（PAT），服务器上不推荐存 PAT；最省事的是给仓库加一个 **Deploy Key（只读）**（服务器上放在 `~/.ssh/mind_web_deploy`，`deploy.sh` 里已经写好 `GIT_SSH_COMMAND`）。代码本身没有密钥（只有密码输入框，不涉及硬编码凭据），改成 Public 也没有安全风险。

服务器上跑着 `webhook.py`（`WEBHOOK_PORT`，默认 18181，只监听 `127.0.0.1`，由 nginx 反代 `/hook`）：校验 `X-Hub-Signature-256`、只认 `refs/heads/main`、先回 200 再 `nohup DEPLOY_CMD`。因为 `deploy.sh` 会自己判断 `server/` 是否变化，**改后端也能 push 即上线**，不用手动重启。

### B. GitHub Actions 推送到服务器

在 Actions 里用 `ssh` + `rsync` 把 `notes/`、`shared/` 推到站点，需要仓库 Secrets：`SSH_HOST` / `SSH_USER` / `SSH_KEY`。好处是服务器不用装 git；坏处是密钥要托管在 GitHub。

## 后端（server/）

和前端同一个仓库、同一台机器、同一个 pull。唯一的额外依赖是 Node 20+ 和 MySQL 8。

```bash
cd server
cp .env.example .env      # 服务器上已有一份，别覆盖；只在新机器上复制
npm ci --omit=dev
npm start                 # node src/index.js，默认 8787
```

`.env` 里有数据库口令，**不进 git**（`.gitignore` 已排除）。`deploy.sh` 的 `--delete` 也排除了 `.env` 和 `node_modules`，同步不会把它们冲掉。

数据库按顺序执行一次（幂等，可重复跑）：

```bash
mysql -u<user> -p lonemonk < server/sql/schema.sql
mysql -u<user> -p lonemonk < server/sql/phase1.sql
mysql -u<user> -p lonemonk < server/sql/phase3.sql
```

## 缓存

改完文件后 Cloudflare 仍可能返回旧版（`notes/index.html` 在同一 URL 上内容变了），必须 Purge：
- 手动：Cloudflare → Caching → Purge Everything
- 自动：给 `deploy.sh` 传 `CF_TOKEN`（Zone.Cache Purge 权限）和 `CF_ZONE`（zone id）

## 本地预览

```bash
cd ..
node preview-proxy.mjs      # 或任意静态服务器，直接开 notes/index.html 也行
```

接口按域名自动判断：`mind.lonemonk.xyz` / `localhost` 走同源 `/api`，`blog.lonemonk.xyz` 走 `https://api.lonemonk.xyz`。
