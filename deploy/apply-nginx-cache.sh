#!/usr/bin/env bash
# 把 deploy/nginx-mind-cache.conf 插进站点 nginx 配置的 server{} 里（幂等）。
# 只在 deploy.sh 里被调用；找不到配置或 nginx -t 不通过时会自动回滚，不影响站点。
#
# 可用环境变量：
#   NGINX_CONF   指定站点配置路径（不填就按域名自动找）
#   NGINX_RELOAD 0 表示只改文件不 reload
set -euo pipefail

SNIPPET_FILE="$(cd "$(dirname "$0")" && pwd)/nginx-mind-cache.conf"
[ -f "$SNIPPET_FILE" ] || { echo "  ! 缺少 $SNIPPET_FILE，跳过"; exit 0; }

CONF="${NGINX_CONF:-}"
if [ -z "$CONF" ]; then
  for f in /www/server/panel/vhost/nginx/*.conf /etc/nginx/sites-enabled/*.conf /etc/nginx/conf.d/*.conf; do
    [ -f "$f" ] || continue
    if grep -q 'mind\.lonemonk\.xyz' "$f" 2>/dev/null; then CONF="$f"; break; fi
  done
fi
if [ -z "$CONF" ] || [ ! -f "$CONF" ]; then
  echo "  - 没找到站点 nginx 配置，跳过缓存规则（需要的话设 NGINX_CONF=/path/to/site.conf）"
  exit 0
fi

command -v python3 >/dev/null 2>&1 || { echo "  ! 没有 python3，跳过缓存规则"; exit 0; }

BACKUP="${CONF}.mindcache.bak"
cp -f "$CONF" "$BACKUP"

python3 - "$CONF" "$SNIPPET_FILE" <<'PY'
import sys, re
conf_path, snippet_path = sys.argv[1], sys.argv[2]
src = open(conf_path, encoding='utf-8').read()
snip = open(snippet_path, encoding='utf-8').read()

BEGIN = '# >>> mind-static-cache (deploy.sh 自动生成，勿手改) >>>'
END = '# <<< mind-static-cache <<<'
block = BEGIN + '\n' + snip.rstrip() + '\n' + END + '\n'

# 先删掉旧块（幂等）
src = re.sub(re.escape(BEGIN) + r'.*?' + re.escape(END) + r'\n?', '', src, flags=re.S)

# 找第一个 server { ... } 的配对右括号，把块插到它前面
m = re.search(r'(^|\n)(\s*)server\s*\{', src)
if not m:
    print('  ! 配置里没有 server{} 块，跳过'); sys.exit(2)
start = m.end() - 1          # 指向 '{'
depth = 0
i = start
while i < len(src):
    if src[i] == '{': depth += 1
    elif src[i] == '}':
        depth -= 1
        if depth == 0:
            break
    i += 1
else:
    print('  ! server{} 括号不配对，跳过'); sys.exit(2)

indent = m.group(2) + '    '
insert_at = src.rfind('\n', 0, i) + 1      # 右括号那一行的行首
indented = '\n'.join((indent + ln) if ln.strip() else ln for ln in block.rstrip().splitlines()) + '\n'
src = src[:insert_at] + indented + src[insert_at:]
open(conf_path, 'w', encoding='utf-8').write(src)
print('  - 已写入缓存规则: ' + conf_path)
PY
RC=$?
if [ "$RC" = "2" ]; then cp -f "$BACKUP" "$CONF"; exit 0; fi

if command -v nginx >/dev/null 2>&1; then
  if ! nginx -t >/tmp/mind-nginx-test.log 2>&1; then
    echo "  ! nginx -t 不通过，已回滚配置："
    tail -n 4 /tmp/mind-nginx-test.log | sed 's/^/    /'
    cp -f "$BACKUP" "$CONF"
    exit 0
  fi
  if [ "${NGINX_RELOAD:-1}" != "0" ]; then
    nginx -s reload && echo "  - nginx 已 reload"
  fi
else
  echo "  - 本机没有 nginx 命令（可能由面板托管），配置已写入，需在面板里重载"
fi
