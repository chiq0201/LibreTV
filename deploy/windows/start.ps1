$ErrorActionPreference = 'Stop'
$dir  = Split-Path -Parent $MyInvocation.MyCommand.Path
$port = 18888
$url  = "http://127.0.0.1:$port/"

# ---- 运行哪份代码 ----
# 安装目录里的 server.js / .next / node_modules 由仓库的 deploy.ps1 从 GitHub 版本编译部署，
# 想更新：在 F:\code\LibreTV 里 git pull，再跑一次 deploy.ps1。
$node = Join-Path $dir 'runtime\node\node.exe'
if (-not (Test-Path $node)) {
    $cmd = Get-Command node.exe -ErrorAction SilentlyContinue
    if (-not $cmd) {
        Add-Type -AssemblyName System.Windows.Forms
        [System.Windows.Forms.MessageBox]::Show("找不到 Node：$node`n也没在 PATH 里找到 node.exe", 'LibreTV') | Out-Null
        exit 1
    }
    $node = $cmd.Source
}

# ---- 访问密码（改这里） ----
$env:PASSWORD = '11223344'

# ---- 点播源：16 个已测活源，改这里可增删 ----
$env:DEFAULT_SOURCES = '[{"name":"最大资源","url":"https://api.zuidapi.com/api.php/provide/vod"},{"name":"暴风资源","url":"https://bfzy2.tv/api.php/provide/vod"},{"name":"艾旦影视","url":"https://pz.v88.qzz.io/?url=https://lovedan.net/api.php/provide/vod"},{"name":"金鹰点播","url":"https://jyzyapi.com/provide/vod/from/jinyingyun/at/json"},{"name":"U酷影视","url":"https://api.ukuapi88.com/api.php/provide/vod"},{"name":"红牛资源","url":"https://www.hongniuzy2.com/api.php/provide/vod"},{"name":"豪华资源","url":"https://hhzyapi.com/api.php/provide/vod"},{"name":"非凡资源","url":"https://api.ffzyapi.com/api.php/provide/vod"},{"name":"优质资源","url":"https://api.yyzy-tv.vip/inc/apijson.php"},{"name":"魔都动漫","url":"https://caiji.moduapi.cc/api.php/provide/vod"},{"name":"魔都资源","url":"https://www.mdzyapi.com/api.php/provide/vod"},{"name":"猫眼资源","url":"https://api.maoyanapi.top/api.php/provide/vod"},{"name":"360资源","url":"https://360zyzz.com/api.php/provide/vod"},{"name":"百度云资源","url":"https://pz.v88.qzz.io/?url=https://api.apibdzy.com/api.php/provide/vod"},{"name":"无尽资源","url":"https://api.wujinapi.com/api.php/provide/vod"},{"name":"淘片资源","url":"https://taopianapi.com/cjapi/mc10/vod/json.html"}]'

# ---- 直播源：本地精选（央视+卫视）+ IPTV-org 港台 ----
# 本地精选列表由 refresh-live.ps1 生成（public\live-cn.m3u），是 127.0.0.1 地址，
# 必须开这个开关，否则服务端 SSRF 校验会把本地地址挡掉（提示「仅支持公网」）
$env:LIVE_ALLOW_PRIVATE = '1'
$env:DEFAULT_LIVE_SOURCES = '[{"name":"央视+卫视(精选)","url":"http://127.0.0.1:18888/live-cn.m3u"},{"name":"央视卫视(IPv6)","url":"https://cdn.jsdelivr.net/gh/fanmingming/live@main/tv/m3u/ipv6.m3u"},{"name":"国内电视","url":"https://iptv-org.github.io/iptv/countries/cn.m3u"},{"name":"香港频道","url":"https://iptv-org.github.io/iptv/countries/hk.m3u"},{"name":"台湾频道","url":"https://iptv-org.github.io/iptv/countries/tw.m3u"}]'

function Test-Port([int]$p) {
    $c = New-Object Net.Sockets.TcpClient
    try { $c.Connect('127.0.0.1', $p); $c.Close(); return $true } catch { return $false }
}

if (Test-Port $port) {
    Start-Process $url
    exit 0
}

$env:PORT = "$port"
# 0.0.0.0 = 本机和局域网设备都能访问；只想本机用就改回 127.0.0.1
$env:HOSTNAME = '0.0.0.0'
$launcher = Join-Path $dir 'serve.ps1'
Start-Process -FilePath "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" `
  -ArgumentList '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$launcher`"" `
  -WorkingDirectory $dir -WindowStyle Minimized

for ($i = 0; $i -lt 60; $i++) {
    if (Test-Port $port) { break }
    Start-Sleep -Milliseconds 500
}

Start-Sleep -Milliseconds 500
Start-Process $url
