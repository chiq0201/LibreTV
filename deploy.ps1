# LibreTV 构建部署脚本（Windows 分支）
# 作用：把当前仓库（GitHub 上的 window 分支）编译成 standalone 产物，部署到安装目录并启动
# 用法：pwsh -File deploy.ps1
# 可选：-AppDir 安装目录（默认 D:\app\LibreTV）；-SkipInstall 跳过 npm ci；-NoStart 只部署不启动
#
# 更新流程：git pull  →  pwsh -File deploy.ps1

param(
    [string]$AppDir = 'D:\app\LibreTV',
    [switch]$SkipInstall,
    [switch]$NoStart
)

$ErrorActionPreference = 'Stop'
function Write-Step($msg) { Write-Host "`n== $msg" -ForegroundColor Cyan }

$repo = Split-Path -Parent $MyInvocation.MyCommand.Path
$port = 18888

if (-not (Test-Path (Join-Path $repo 'package.json'))) { throw "不是仓库根目录：$repo" }

# ---- 1. Node ----
# 安装目录里有便携版 Node 就优先用（Next 15 需要 >= 18.18，实测 22 最稳）
$node = Join-Path $AppDir 'runtime\node\node.exe'
$npmCmd = Join-Path $AppDir 'runtime\node\npm.cmd'
if (-not (Test-Path $node)) {
    $node = (Get-Command node.exe -ErrorAction SilentlyContinue).Source
    $npmCmd = (Get-Command npm.cmd -ErrorAction SilentlyContinue).Source
}
if (-not $node) { throw '找不到 node.exe，请先装 Node 22 或把便携版放到安装目录的 runtime\node' }
if (-not $npmCmd) { throw '找不到 npm.cmd' }

$ver = (& $node -v).TrimStart('v')
if ([int]($ver -split '\.')[0] -lt 18) { throw "Node 版本过低：$ver，Next 15 需要 >= 18.18" }
Write-Host "Node $ver  ($node)"

$env:PATH = (Split-Path $node -Parent) + ';' + $env:PATH
$env:npm_config_registry = 'https://registry.npmmirror.com'
$env:NEXT_TELEMETRY_DISABLED = '1'
$env:DOCKER_BUILD = '1'          # 关键：生成 standalone 产物

Push-Location $repo
try {
    $branch = (& git rev-parse --abbrev-ref HEAD).Trim()
    $commit = (& git log -1 --format='%h %s').Trim()
    Write-Host "分支 $branch  @  $commit"

    # ---- 2. 依赖 ----
    if (-not $SkipInstall) {
        Write-Step '安装依赖（首次约 1-3 分钟）'
        & $npmCmd ci --no-audit --no-fund --loglevel=error
        if ($LASTEXITCODE -ne 0) { throw "npm ci 失败（退出码 $LASTEXITCODE）" }
    }

    # ---- 3. 编译 ----
    Write-Step '编译（约 1-3 分钟）'
    & $npmCmd run build
    if ($LASTEXITCODE -ne 0) { throw "构建失败（退出码 $LASTEXITCODE）" }

    $standalone = Join-Path $repo '.next\standalone'
    if (-not (Test-Path (Join-Path $standalone 'server.js'))) {
        throw '没有生成 .next\standalone\server.js，请确认 DOCKER_BUILD=1 生效'
    }

    # ---- 4. 组装产物 ----
    Write-Step '组装 standalone 产物'
    $stage = Join-Path $repo '.stage'
    if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
    Copy-Item $standalone $stage -Recurse
    New-Item -ItemType Directory -Force -Path (Join-Path $stage '.next') | Out-Null
    Copy-Item (Join-Path $repo '.next\static') (Join-Path $stage '.next\static') -Recurse -Force
    Copy-Item (Join-Path $repo 'public') (Join-Path $stage 'public') -Recurse -Force

    # ---- 5. 停服务 ----
    Write-Step '停止正在运行的服务'
    Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -like '*server.js*' -and $_.ExecutablePath -like "$AppDir*" } |
        ForEach-Object { & "$env:SystemRoot\System32\taskkill.exe" /PID $_.ProcessId /F | Out-Null; "  已停止 PID $($_.ProcessId)" }
    Get-Process -Name node -ErrorAction SilentlyContinue |
        Where-Object { $_.Path -like "$AppDir*" } |
        ForEach-Object { & "$env:SystemRoot\System32\taskkill.exe" /PID $_.Id /F | Out-Null }
    Start-Sleep -Seconds 2

    # ---- 6. 备份旧版本 ----
    New-Item -ItemType Directory -Force -Path $AppDir | Out-Null
    $backup = Join-Path $AppDir ('.backup\' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
    New-Item -ItemType Directory -Force -Path $backup | Out-Null
    foreach ($item in 'server.js', '.next', 'node_modules', 'public', 'package.json') {
        $from = Join-Path $AppDir $item
        if (Test-Path $from) { Move-Item $from (Join-Path $backup $item) }
    }
    "  旧版本已备份到 $backup"

    # ---- 7. 部署程序产物 ----
    Write-Step '部署新产物'
    foreach ($item in 'server.js', '.next', 'node_modules') {
        Copy-Item (Join-Path $stage $item) (Join-Path $AppDir $item) -Recurse -Force
    }
    Copy-Item (Join-Path $repo 'package.json') (Join-Path $AppDir 'package.json') -Force

    # public：整目录覆盖，但 live-cn.m3u 是本地刷新出来的，安装目录里已有就不覆盖
    New-Item -ItemType Directory -Force -Path (Join-Path $AppDir 'public') | Out-Null
    $keepLive = Test-Path (Join-Path $AppDir 'public\live-cn.m3u')
    Copy-Item (Join-Path $stage 'public\*') (Join-Path $AppDir 'public') -Recurse -Force
    if ($keepLive) {
        Copy-Item (Join-Path $backup 'public\live-cn.m3u') (Join-Path $AppDir 'public\live-cn.m3u') -Force
        Write-Host '  保留了安装目录里已刷新的 public\live-cn.m3u'
    }

    # ---- 8. 部署脚本 / 补丁包 / 文档 ----
    Write-Step '部署启动脚本与文档'
    Copy-Item (Join-Path $repo 'deploy\windows\*') $AppDir -Recurse -Force
    Copy-Item (Join-Path $repo 'patch') $AppDir -Recurse -Force
    Copy-Item (Join-Path $repo 'docs\*') $AppDir -Force
    New-Item -ItemType Directory -Force -Path (Join-Path $AppDir 'data') | Out-Null
    # 读一下部署的版本，写进版本文件备查
    $pkgVer = (Get-Content (Join-Path $repo 'package.json') -Raw | ConvertFrom-Json).version
    "LibreTV $pkgVer / $branch @ $commit / 部署于 $(Get-Date -Format 'yyyy-MM-dd HH:mm')" |
        Set-Content (Join-Path $AppDir 'version.txt') -Encoding UTF8

    # ---- 9. 启动并探活 ----
    if (-not $NoStart) {
        Write-Step '启动服务'
        Start-Process -FilePath (Join-Path $AppDir '启动LibreTV.bat') -WorkingDirectory $AppDir -WindowStyle Hidden
        $code = ''
        for ($i = 0; $i -lt 40; $i++) {
            Start-Sleep -Milliseconds 1000
            $code = & "$env:SystemRoot\System32\curl.exe" -sS -o NUL -w "%{http_code}" --max-time 5 "http://127.0.0.1:$port/api/status"
            if ($code -eq '200') { break }
        }
        "  /api/status -> $code"
        if ($code -ne '200') { Write-Warning '服务没有正常响应，请关闭 next-server 窗口后手动双击快捷方式重试' }
        else {
            $status = & "$env:SystemRoot\System32\curl.exe" -sS --max-time 5 "http://127.0.0.1:$port/api/status"
            "  $status"
        }
    }
}
finally {
    Pop-Location
}

Write-Step '完成'
Write-Host '安装目录：' -NoNewline; Write-Host $AppDir -ForegroundColor Yellow
Write-Host '旧版本备份在 .backup，确认没问题后可手动删除。'
