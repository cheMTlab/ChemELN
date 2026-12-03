# CheMTlab development frontend (Vite on http://localhost:5173), talking to the backend on :8765.
$repo = Split-Path -Parent $PSScriptRoot
$env:VITE_API_PROXY = 'http://localhost:8765'
Set-Location (Join-Path $repo 'frontend')
npm run dev
