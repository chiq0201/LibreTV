$ErrorActionPreference = 'Stop'
$dir  = Split-Path -Parent $MyInvocation.MyCommand.Path
$port = 18888

$node = Join-Path $dir 'runtime\node\node.exe'
if (-not (Test-Path $node)) {
    $cmd = Get-Command node.exe -ErrorAction SilentlyContinue
    if (-not $cmd) { throw "找不到 Node：$node" }
    $node = $cmd.Source
}

# 列出本机所有可用的局域网地址（跳过回环和 169.254 自动地址）
$ips = @()
try {
    $ips = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction Stop |
        Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' } |
        Select-Object -ExpandProperty IPAddress -Unique
} catch { }

Write-Host ''
Write-Host '  ============================================' -ForegroundColor DarkCyan
Write-Host '   LibreTV 已启动，可用地址：' -ForegroundColor Green
Write-Host ("     本机       http://127.0.0.1:{0}/" -f $port) -ForegroundColor White
foreach ($ip in $ips) {
    Write-Host ("     局域网     http://{0}:{1}/" -f $ip, $port) -ForegroundColor Yellow
}
if (-not $ips) {
    Write-Host '     局域网     未检测到可用网卡地址（检查是否连上 Wi-Fi/网线）' -ForegroundColor DarkYellow
}
Write-Host ''
Write-Host '    平板/手机连同一个路由器，直接输上面「局域网」那条。' -ForegroundColor Gray
Write-Host '    访问密码在 start.ps1 的 PASSWORD 里。' -ForegroundColor Gray
Write-Host '    关闭本窗口即停止服务。' -ForegroundColor Gray
Write-Host '  ============================================' -ForegroundColor DarkCyan
Write-Host ''

& $node 'server.js'
