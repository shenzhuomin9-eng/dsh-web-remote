# web remote / tunnel-keeper.ps1
# 没有域名 → 固定用 Cloudflare 临时隧道；被限流(429)就等一会再试，成功了把地址写进 primary.txt。
$ErrorActionPreference = 'SilentlyContinue'
$dir = 'D:\dsh-home\dsh-web-remote'
$exe = Join-Path $dir 'vendor\cloudflared.exe'
$primary = Join-Path $dir 'primary.txt'
$log = Join-Path $dir 'cf-keeper.log'

while ($true) {
  $proc = Get-Process cloudflared -ErrorAction SilentlyContinue
  if (-not $proc) {
    if (-not (Test-Path $exe)) { Start-Sleep -Seconds 60; continue }
    $err = Join-Path $dir 'cf-keeper.err.log'
    Start-Process -FilePath $exe -ArgumentList @('tunnel','--url','http://127.0.0.1:41790','--no-autoupdate') -RedirectStandardOutput $log -RedirectStandardError $err -WindowStyle Hidden
    Start-Sleep -Seconds 10
  }
  $txt = (Get-Content $log -Raw -ErrorAction SilentlyContinue) + (Get-Content (Join-Path $dir 'cf-keeper.err.log') -Raw -ErrorAction SilentlyContinue)
  if ($txt) {
    $m = [regex]::Match($txt, 'https://[a-z0-9-]+\.trycloudflare\.com')
    if ($m.Success) {
      Set-Content -Path $primary -Value $m.Value -Encoding UTF8
      Write-Output ("OK " + $m.Value)
    } elseif ($txt -match '429') {
      Write-Output "RATE_LIMITED waiting"
      Get-Process cloudflared -ErrorAction SilentlyContinue | Stop-Process -Force
      Start-Sleep -Seconds 120
      continue
    }
  }
  Start-Sleep -Seconds 20
}
