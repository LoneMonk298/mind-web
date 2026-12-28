#!/usr/bin/env bash
# 部署脚本：前端 +（自动/可选）后端。这个仓库同时装纯静态前端和 Fastify 后端。
#
# 用法：
#   bash deploy.sh                 # 前端必同步；server/ 有改动时自动连后端一起部署
#   DEPLOY_API=1 bash deploy.sh    # 强制同步 server/ 并重启后端
#
# 可选环境变量：
#   SITE_DIR          站点根目录，默认 /www/wwwroot/mind.lonemonk.xyz
#   REPO_DIR          本仓库目录，默认脚本所在目录
#   API_DIR           后端运行目录，默认 $REPO_DIR/server（就地跑就不用拷）
#   API_RESTART_CMD   重启后端的命令，不填就自动探测 pm2 / systemd
#   CF_TOKEN / CF_ZONE  填了才会顺带刷 Cloudflare 缓存
set -euo pipefail

REPO_DIR="${REPO_DIR:-$(cd "$(dirname "$0")" && pwd)}"
SITE_DIR="${SITE_DIR:-/www/wwwroot/mind.lonemonk.xyz}"
API_DIR="${API_DIR:-$REPO_DIR/server}"

# 用只读 Deploy Key 拉取（服务器上 ~/.ssh/mind_web_deploy）
export GIT_SSH_COMMAND="${GIT_SSH_COMMAND:-ssh -i ~/.ssh/mind_web_deploy -o StrictHostKeyChecking=no -o IdentitiesOnly=yes}"

echo "[1/4] 拉取最新代码…"
cd "$REPO_DIR"
git config core.sshCommand "$GIT_SSH_COMMAND"
PRE_SHA="$(git rev-parse HEAD)"
git pull --ff-only
POST_SHA="$(git rev-parse HEAD)"

echo "[2/4] 同步前端到 $SITE_DIR …"
mkdir -p "$SITE_DIR/notes" "$SITE_DIR/shared"
# --delete 让站点和仓库完全一致（改名的旧文件不会残留），但保留 *.bak 备份；kejian 不进站点
rsync -a --delete --exclude '*.bak*' --exclude '*.tmp' --exclude 'kejian' notes/  "$SITE_DIR/notes/"
rsync -a --delete --exclude '*.bak*' --exclude '*.tmp' --exclude 'kejian' shared/ "$SITE_DIR/shared/"
echo -n "  app.js 里 btnSyncState 出现次数: "
grep -c 'btnSyncState' "$SITE_DIR/notes/app.js" || true

# 静态缓存规则：index.html 回源校验，带 ?v= 的 js/css/vendor 给一年 immutable。
# 幂等、带备份，nginx -t 不通过自动回滚；找不到配置就跳过，不影响部署。
echo "[2.5/4] 应用静态缓存规则…"
bash "$REPO_DIR/deploy/apply-nginx-cache.sh" || echo "  ! 缓存规则未应用（不影响站点）"

# server/ 有改动就自动部署后端，省得改一次后端还得手动重启
API_CHANGED=0
if [ "$PRE_SHA" != "$POST_SHA" ] && [ -d "$REPO_DIR/server" ]; then
  if git diff --name-only "$PRE_SHA" "$POST_SHA" -- server/ | grep -q .; then API_CHANGED=1; fi
fi

if [ "${DEPLOY_API:-0}" = "1" ] || [ "$API_CHANGED" = "1" ]; then
  echo "[3/4] 同步后端到 $API_DIR …（server/ 有改动）"
  mkdir -p "$API_DIR"
  # --delete，但排除 .env 与 node_modules：服务器上的密钥和依赖原地保留
  rsync -a --delete --exclude '.env' --exclude 'node_modules' server/ "$API_DIR/"
  if [ -f "$API_DIR/package.json" ]; then
    ( cd "$API_DIR" && npm ci --omit=dev --silent )
  fi

  echo "[4/4] 重启后端…"
  if [ -n "${API_RESTART_CMD:-}" ]; then
    bash -c "$API_RESTART_CMD"
  elif command -v pm2 >/dev/null 2>&1 && pm2 describe lonemonk-api >/dev/null 2>&1; then
    pm2 restart lonemonk-api --update-env
  elif systemctl list-units --type=service --all 2>/dev/null | grep -q 'lonemonk-api'; then
    systemctl restart lonemonk-api
  else
    echo "  ! 没探测到 pm2/systemd 里的 lonemonk-api，请手动重启（或设 API_RESTART_CMD）"
  fi

  echo -n "  健康检查: "
  curl -s -m 5 http://127.0.0.1:8787/api/health || echo "(取不到，检查端口)"
  echo
else
  echo "[3/4] 跳过后端（server/ 无改动；要强制部署用 DEPLOY_API=1）"
fi

if [ -n "${CF_TOKEN:-}" ] && [ -n "${CF_ZONE:-}" ]; then
  echo "刷 Cloudflare 缓存…"
  curl -s -X POST "https://api.cloudflare.com/client/v4/zones/${CF_ZONE}/purge_cache" \
    -H "Authorization: Bearer ${CF_TOKEN}" \
    -H "Content-Type: application/json" \
    --data '{"files":["https://mind.lonemonk.xyz/notes/","https://mind.lonemonk.xyz/notes/index.html","https://mind.lonemonk.xyz/shared/ink.js"]}' \
    | head -c 200
  echo
else
  echo "（没设 CF_TOKEN / CF_ZONE，跳过缓存刷新）"
fi
