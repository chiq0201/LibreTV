# 重新生成 public\live-cn.m3u（央视+卫视精选，按频道名去重）
# 用法：右键「使用 PowerShell 运行」，或在终端执行 powershell -ExecutionPolicy Bypass -File refresh-live.ps1
# 生成后刷新网页即可（源地址不变，不需要重启服务）

$ErrorActionPreference = 'Stop'
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$out = Join-Path $dir 'public\live-cn.m3u'
$src = 'https://cdn.jsdelivr.net/gh/Guovin/iptv-api@gd/output/result.m3u'

Write-Host "拉取上游列表 ..."
$raw = (& "$env:SystemRoot\System32\curl.exe" -sS -m 60 -L --compressed $src) -join "`n"
if (-not $raw -or $raw.Length -lt 1000) { throw "上游列表拉取失败，稍后再试" }

$lines = $raw -split "`n"
$seen = @{}
$result = New-Object System.Collections.Generic.List[string]
$result.Add('#EXTM3U')

for ($i = 0; $i -lt $lines.Count; $i++) {
    $l = $lines[$i].Trim()
    if (-not $l.StartsWith('#EXTINF')) { continue }
    if ($l -match 'group-title="[^"]*更新时间') { continue }

    $url = $null
    for ($k = $i + 1; $k -lt [Math]::Min($i + 6, $lines.Count); $k++) {
        $n = $lines[$k].Trim()
        if ($n.StartsWith('#EXTINF')) { break }
        if ($n -match '^https?://') { $url = $n; break }
    }
    if (-not $url) { continue }

    $name = ($l -split ',')[-1].Trim()
    if (-not $name -or $name -match '^\d{4}-\d{2}-\d{2}') { continue }
    if ($seen.ContainsKey($name)) { continue }
    $seen[$name] = 1
    $result.Add($l)
    $result.Add($url)
}

$enc = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllLines($out, $result, $enc)
Write-Host ("完成：{0} 个频道 -> {1}" -f $seen.Count, $out)

# 同步回源码仓库（如果脚本是从仓库里跑的，或设置了 LIBRETV_REPO），
# 否则下次 deploy.ps1 会用仓库里旧的 live-cn.m3u 覆盖掉这次刷新
$repo = $env:LIBRETV_REPO
if (-not $repo -and (Test-Path (Join-Path $dir '..\..\package.json'))) {
    $repo = (Resolve-Path (Join-Path $dir '..\..')).Path
}
if ($repo) {
    $repoPublic = Join-Path $repo 'public\live-cn.m3u'
    if (Test-Path (Split-Path $repoPublic -Parent)) {
        Copy-Item $out $repoPublic -Force
        Write-Host "已同步到仓库：$repoPublic（记得 git commit）"
    }
}
