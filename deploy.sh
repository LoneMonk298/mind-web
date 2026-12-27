#!/usr/bin/env bash
# 部署脚本：把本仓库的静态文件同步到宝塔站点目录（不需要 node / pnpm，因为这里全是成品静态文件）
# 用法：在服务器上执行  bash deploy.sh
# 可选环境变量：CF_TOKEN / CF_ZONE（填了才会顺带刷 Cloudflare 缓存）
set -euo pipefail

REPO_DIR="${REPO_DIR:-$(cd "$(dirname "$0")" && pwd)}"
SITE_DIR="${SITE_DIR:-/www/wwwroot/mind.lonemonk.xyz}"

# 用只读 Deploy Key 拉取（服务器上 ~/.ssh/mind_web_deploy）
export GIT_SSH_COMMAND="${GIT_SSH_COMMAND:-ssh -i ~/.ssh/mind_web_deploy -o StrictHostKeyChecking=no -o IdentitiesOnly=yes}"

echo "[1/3] 拉取最新代码…"
cd "$REPO_DIR"
git config core.sshCommand "$GIT_SSH_COMMAND"
git pull --ff-only

echo "[2/3] 同步静态文件到 $SITE_DIR …"
mkdir -p "$SITE_DIR/notes" "$SITE_DIR/shared"
# --delete 让站点和仓库完全一致（旧文件、改名的文件不会残留），但保留 *.bak 备份
rsync -a --delete --exclude '*.bak*' --exclude '*.tmp' --exclude 'kejian' notes/  "$SITE_DIR/notes/"
rsync -a --delete --exclude '*.bak*' --exclude '*.tmp' --exclude 'kejian' shared/ "$SITE_DIR/shared/"

echo "[3/3] 校验"
grep -c 'btnSyncState' "$SITE_DIR/notes/index.html" | sed 's/^/  index.html 里 btnSyncState 出现次数: /'

if [ -n "${CF_TOKEN:-}" ] && [ -n "${CF_ZONE:-}" ]; then
  echo "  刷 Cloudflare 缓存…"
  curl -s -X POST "https://api.cloudflare.com/client/v4/zones/${CF_ZONE}/purge_cache" \
    -H "Authorization: Bearer $CF_TOKEN" \
    -H "Content-Type: application/json" \
    --data '{"files":["https://mind.lonemonk.xyz/notes/","https://mind.lonemonk.xyz/notes/index.html","https://mind.lonemonk.xyz/shared/ink.js"]}' \
    | head -c 200
  echo
else
  echo "  （没设 CF_TOKEN / CF_ZONE，跳过缓存刷新；改完记得去 Cloudflare 手动 Purge）"
fi
