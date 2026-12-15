#!/bin/bash
# LibreTV 构建部署脚本（macOS 分支）
# 作用：把当前仓库（GitHub 上的 mac 分支）编译成 standalone 产物，部署到 ~/LibreTV 并启动
# 用法：./deploy.sh            完整流程（npm ci + 编译 + 部署 + 启动）
#       ./deploy.sh -s         跳过 npm ci（依赖没变时快些）
#       ./deploy.sh --no-start 只部署不启动
# 更新流程：git pull  →  ./deploy.sh
set -euo pipefail

REPO="$(cd "$(dirname "$0")" && pwd)"
APP="${LIBRETV_APP:-$HOME/LibreTV}"
PORT="${PORT:-18888}"
SKIP_INSTALL=0
NO_START=0

for arg in "$@"; do
  case "$arg" in
    -s|--skip-install) SKIP_INSTALL=1 ;;
    --no-start) NO_START=1 ;;
    *) echo "未知参数：$arg"; exit 1 ;;
  esac
done

cd "$REPO"
[ -f package.json ] || { echo "不是仓库根目录：$REPO"; exit 1; }

command -v node >/dev/null 2>&1 || { echo "需要 Node 22：brew install node@22"; exit 1; }
command -v npm  >/dev/null 2>&1 || { echo "需要 npm"; exit 1; }
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$NODE_MAJOR" -lt 18 ]; then
  echo "Node 版本过低：$(node -v)，Next 15 需要 >= 18.18"
  exit 1
fi
echo "Node $(node -v)   安装目录 $APP"
echo "分支 $(git rev-parse --abbrev-ref HEAD) @ $(git log -1 --format='%h %s')"

if [ "$SKIP_INSTALL" -eq 0 ]; then
  echo ""
  echo "== 安装依赖（首次约 1-3 分钟）"
  npm ci --no-audit --no-fund --loglevel=error --registry=https://registry.npmmirror.com
fi

echo ""
echo "== 编译（约 1-3 分钟）"
DOCKER_BUILD=1 NEXT_TELEMETRY_DISABLED=1 npm run build
[ -f .next/standalone/server.js ] || { echo "没有生成 .next/standalone/server.js，检查 DOCKER_BUILD=1"; exit 1; }

echo ""
echo "== 组装 standalone 产物"
rm -rf .stage
mkdir -p .stage/.next
cp -R .next/standalone/. .stage/
cp -R .next/static .stage/.next/static
rm -rf .stage/public
cp -R public .stage/public

echo ""
echo "== 停止正在运行的服务"
bash deploy/macos/stop.sh || true
sleep 1

STAMP="$(date +%Y%m%d-%H%M%S)"
mkdir -p "$APP" "$APP/data" "$APP/.backup/$STAMP"
echo ""
echo "== 备份旧版本到 $APP/.backup/$STAMP"
for item in server.js .next node_modules public package.json; do
  if [ -e "$APP/$item" ]; then mv "$APP/$item" "$APP/.backup/$STAMP/"; fi
done

echo ""
echo "== 部署新产物"
for item in server.js .next node_modules; do cp -R ".stage/$item" "$APP/"; done
cp package.json "$APP/"

KEEP_LIVE=0
if [ -f "$APP/.backup/$STAMP/public/live-cn.m3u" ]; then KEEP_LIVE=1; fi
mkdir -p "$APP/public"
cp -R .stage/public/. "$APP/public/"
if [ "$KEEP_LIVE" -eq 1 ]; then
  cp "$APP/.backup/$STAMP/public/live-cn.m3u" "$APP/public/live-cn.m3u"
  echo "  保留了已刷新的 public/live-cn.m3u"
fi

echo ""
echo "== 部署启动脚本、补丁包与文档"
cp deploy/macos/start.command deploy/macos/stop.sh deploy/macos/refresh-live.sh "$APP/"
chmod +x "$APP/start.command" "$APP/stop.sh" "$APP/refresh-live.sh"
rm -rf "$APP/patch"
cp -R patch "$APP/patch"
cp docs/* "$APP/"

VERSION="$(node -p 'require("./package.json").version')"
printf 'LibreTV %s / %s @ %s / 部署于 %s\n' \
  "$VERSION" "$(git rev-parse --abbrev-ref HEAD)" "$(git log -1 --format=%h)" "$(date '+%Y-%m-%d %H:%M')" \
  > "$APP/version.txt"

if [ "$NO_START" -eq 0 ]; then
  echo ""
  echo "== 启动服务（会新开一个终端窗口）"
  open -a Terminal "$APP/start.command" || "$APP/start.command" &
  CODE=""
  for _ in $(seq 1 40); do
    sleep 1
    CODE="$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "http://127.0.0.1:$PORT/api/status" || true)"
    if [ "$CODE" = "200" ]; then break; fi
  done
  echo "  /api/status -> ${CODE:-无响应}"
  if [ "$CODE" = "200" ]; then
    curl -sS --max-time 5 "http://127.0.0.1:$PORT/api/status" | head -c 200
    echo ""
  else
    echo "  服务没起来：手动双击 $APP/start.command 看报错"
  fi
fi

echo ""
echo "== 完成：$APP"
echo "旧版本在 $APP/.backup，确认没问题后可手动删除。"
