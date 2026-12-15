#!/bin/bash
# LibreTV 启动脚本（macOS）
# 部署目录：~/LibreTV（由仓库 deploy.sh 生成）；本脚本由 deploy/macos/start.command 复制而来
# 双击即启动：终端里会打印本机与局域网地址，关掉终端窗口即停止服务

cd "$(dirname "$0")" || exit 1

# ---------------- 配置（改这里） ----------------
export PASSWORD=11223344
export PORT=18888
# 0.0.0.0 = 本机 + 局域网都能访问；只想本机用就改 127.0.0.1
export HOSTNAME=0.0.0.0
export NODE_ENV=production

# 直播源里的本地精选列表是 127.0.0.1 地址，必须开这个，否则被 SSRF 校验挡掉
export LIVE_ALLOW_PRIVATE=1

# 点播源：16 个已测活源
export DEFAULT_SOURCES='[{"name":"最大资源","url":"https://api.zuidapi.com/api.php/provide/vod"},{"name":"暴风资源","url":"https://bfzy2.tv/api.php/provide/vod"},{"name":"艾旦影视","url":"https://pz.v88.qzz.io/?url=https://lovedan.net/api.php/provide/vod"},{"name":"金鹰点播","url":"https://jyzyapi.com/provide/vod/from/jinyingyun/at/json"},{"name":"U酷影视","url":"https://api.ukuapi88.com/api.php/provide/vod"},{"name":"红牛资源","url":"https://www.hongniuzy2.com/api.php/provide/vod"},{"name":"豪华资源","url":"https://hhzyapi.com/api.php/provide/vod"},{"name":"非凡资源","url":"https://api.ffzyapi.com/api.php/provide/vod"},{"name":"优质资源","url":"https://api.yyzy-tv.vip/inc/apijson.php"},{"name":"魔都动漫","url":"https://caiji.moduapi.cc/api.php/provide/vod"},{"name":"魔都资源","url":"https://www.mdzyapi.com/api.php/provide/vod"},{"name":"猫眼资源","url":"https://api.maoyanapi.top/api.php/provide/vod"},{"name":"360资源","url":"https://360zyzz.com/api.php/provide/vod"},{"name":"百度云资源","url":"https://pz.v88.qzz.io/?url=https://api.apibdzy.com/api.php/provide/vod"},{"name":"无尽资源","url":"https://api.wujinapi.com/api.php/provide/vod"},{"name":"淘片资源","url":"https://taopianapi.com/cjapi/mc10/vod/json.html"}]'

# 直播源：本地精选（央视+卫视）+ IPTV-org 港台
export DEFAULT_LIVE_SOURCES='[{"name":"央视+卫视(精选)","url":"http://127.0.0.1:18888/live-cn.m3u"},{"name":"央视卫视(IPv6)","url":"https://cdn.jsdelivr.net/gh/fanmingming/live@main/tv/m3u/ipv6.m3u"},{"name":"国内电视","url":"https://iptv-org.github.io/iptv/countries/cn.m3u"},{"name":"香港频道","url":"https://iptv-org.github.io/iptv/countries/hk.m3u"},{"name":"台湾频道","url":"https://iptv-org.github.io/iptv/countries/tw.m3u"}]'
# ---------------- 配置结束 ----------------

if ! command -v node >/dev/null 2>&1; then
  echo "找不到 node。先装 Node 22：brew install node@22"
  echo "装完在新终端里再双击本文件。"
  exit 1
fi

if [ ! -f server.js ]; then
  echo "当前目录没有 server.js，说明还没部署："
  echo "  cd ~/code/LibreTV && git checkout mac && ./deploy.sh"
  exit 1
fi

echo ""
echo "  ============================================"
echo "   LibreTV 已启动，可用地址："
echo "     本机       http://127.0.0.1:${PORT}/"
ifconfig 2>/dev/null | awk '/inet /{print $2}' | grep -v '^127\.' | while read -r ip; do
  echo "     局域网     http://${ip}:${PORT}/"
done
echo ""
echo "     平板/手机连同一个路由器，输上面「局域网」那条。"
echo "     访问密码在 start.command 的 PASSWORD 里。"
echo "     关掉本窗口即停止服务（或运行 ./stop.sh）。"
echo "  ============================================"
echo ""

exec node server.js
