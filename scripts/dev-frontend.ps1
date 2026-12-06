# CheMTlab development frontend (Vite on http://localhost:5173), talking to the backend on :8765.
$repo = Split-Path -Parent $PSScriptRoot
$env:VITE_API_PROXY = 'http://localhost:8765'
Set-Location (Join-Path $repo 'frontend')
# dev.ps1 -Phone: listen on the local network too, so a phone on the same Wi-Fi can open it
if ($env:CHEMTLAB_DEV_PHONE -eq '1') { npm run dev -- --host } else { npm run dev }
