# 放行 LibreTV 的 18888 端口（需要管理员权限，右键「以管理员身份运行」）
$ErrorActionPreference = 'Stop'
$port = 18888
$name = 'LibreTV 18888'
try {
    $existing = Get-NetFirewallRule -DisplayName $name -ErrorAction SilentlyContinue
    if ($existing) {
        Set-NetFirewallRule -DisplayName $name -Enabled True -Action Allow -Profile Any
        Write-Host "规则已存在，已确保启用：$name"
    } else {
        New-NetFirewallRule -DisplayName $name -Direction Inbound -Protocol TCP `
            -LocalPort $port -Action Allow -Profile Any | Out-Null
        Write-Host "已创建入站规则：$name (TCP $port)"
    }
    Write-Host '局域网设备现在可以访问了。'
} catch {
    Write-Host ('失败：' + $_.Exception.Message) -ForegroundColor Red
}
Start-Sleep -Seconds 3