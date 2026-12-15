#!/bin/bash
# 重新生成 public/live-cn.m3u（央视+卫视精选，按频道名去重）
# 用法：./refresh-live.sh   生成后刷新网页即可（源地址不变，不用重启服务）
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
OUT="$DIR/public/live-cn.m3u"
SRC="https://cdn.jsdelivr.net/gh/Guovin/iptv-api@gd/output/result.m3u"

echo "拉取上游列表 ..."
RAW="$(curl -sS -m 60 -L --compressed "$SRC" || true)"
if [ "${#RAW}" -lt 1000 ]; then
  echo "上游列表拉取失败，稍后再试"
  exit 1
fi

printf '%s\n' "$RAW" | awk '
BEGIN { print "#EXTM3U"; pending = ""; name = ""; skip = 0 }
/^#EXTINF/ {
  if ($0 ~ /group-title="[^"]*更新时间/) { pending = ""; name = ""; skip = 1; next }
  skip = 0
  pending = $0
  n = split($0, a, ",")
  name = a[n]
  gsub(/^[ \t]+|[ \t]+$/, "", name)
  next
}
/^#/ { next }
/^https?:\/\// {
  if (!skip && pending != "" && name != "" && !(name in seen) && name !~ /^[0-9][0-9][0-9][0-9]-/) {
    seen[name] = 1
    print pending
    print $0
  }
  pending = ""; name = ""
}
' > "$OUT"

COUNT=$(grep -c '^#EXTINF' "$OUT" || true)
echo "完成：${COUNT} 个频道 -> $OUT"

# 同步回源码仓库，否则下次 ./deploy.sh 会用仓库里旧的 live-cn.m3u 覆盖这次刷新
REPO="${LIBRETV_REPO:-}"
if [ -z "$REPO" ] && [ -f "$DIR/../../package.json" ]; then
  REPO="$(cd "$DIR/../.." && pwd)"
fi
if [ -n "$REPO" ] && [ -d "$REPO/public" ]; then
  cp "$OUT" "$REPO/public/live-cn.m3u"
  echo "已同步到仓库：$REPO/public/live-cn.m3u（记得 git commit）"
fi
