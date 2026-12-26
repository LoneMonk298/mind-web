# mind-web（思维导图笔记应用）

从 `vitepress-` 博客仓库里抽出来的**纯静态**思维导图应用：没有构建步骤，没有框架依赖，`notes/` + `shared/` 拷过去就能跑。

> 目录名沿用原来的 `ai-scratch-paper`（草稿纸项目已停做，原工程归档在 `..\ai-scratch-paper-archive-20261226`）；建议 GitHub 仓库名用 `mind-web`。

## 目录

| 路径 | 内容 |
| --- | --- |
| `notes/index.html` | 整个导图应用（单文件，CSS/JS 内联，约 489 KB） |
| `notes/admin.html` | 同域账号管理页（`/notes/admin.html`） |
| `notes/vendor/` | MindElixir / KaTeX / fflate（相对路径引用，跟着 `notes/` 一起走） |
| `notes/cards/` | 卡片复习题库 JSON |
| `shared/ink.js` | 侧边草稿手写（笔迹）模块，`notes/index.html` 用 `../shared/ink.js` 引用 |
| `deploy.sh` | 服务器侧同步脚本：`git pull` + `rsync` 到站点（可选刷 Cloudflare） |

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
# 一次性
cd /www/wwwroot && git clone <本仓库地址> mind-web

# 之后每次
cd /www/wwwroot/mind-web && bash deploy.sh
```

配合 GitHub 仓库 Settings → Webhooks 指向服务器上的接收脚本，就能 `git push` 即上线。Webhook 里请：
- 校验 `X-Hub-Signature-256`（secret 填 GitHub 上那个）
- 先返回 200，再 `nohup bash deploy.sh &` 后台跑，避免 GitHub 20 秒超时
- 只允许 `refs/heads/main`

### B. GitHub Actions 推送到服务器

在 Actions 里用 `ssh` + `rsync` 把 `notes/`、`shared/` 推到站点，需要仓库 Secrets：`SSH_HOST` / `SSH_USER` / `SSH_KEY`。好处是服务器不用装 git；坏处是密钥要托管在 GitHub。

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
