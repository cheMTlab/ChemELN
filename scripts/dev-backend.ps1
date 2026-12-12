# CheMTlab development backend (Django on http://127.0.0.1:8765) + the local assistant (Ollama).
# Data (SQLite database, uploaded files) lives in $env:CHEMTLAB_DATA, default %USERPROFILE%\CheMTlab-data,
# outside OneDrive: OneDrive locks and syncs SQLite files mid-write.
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$data = if ($env:CHEMTLAB_DATA) { $env:CHEMTLAB_DATA } else { Join-Path $env:USERPROFILE 'CheMTlab-data' }
New-Item -ItemType Directory -Force -Path (Join-Path $data 'media') | Out-Null

$env:DATABASE_URL = "sqlite:///$((Join-Path $data 'dev.sqlite3') -replace '\\','/')"
$env:CHEMTLAB_MEDIA_ROOT = Join-Path $data 'media'
$env:CHEMTLAB_BACKUP_DIR = Join-Path $data 'backups'
$env:DJANGO_DEBUG = 'true'
# dev.ps1 -Phone: the frontend passes the phone's Host header (this PC's Wi-Fi address) through
if ($env:CHEMTLAB_DEV_PHONE -eq '1') {
  $lan = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
    Where-Object { $_.PrefixOrigin -in 'Dhcp', 'Manual' -and $_.IPAddress -notlike '169.254.*' } |
    Select-Object -ExpandProperty IPAddress
  $env:DJANGO_ALLOWED_HOSTS = (@('localhost', '127.0.0.1') + $lan) -join ','
}
# CAS numbers / names not in your inventory are looked up in PubChem (only that term is sent).
# Set to 'false' to keep every lookup on this machine.
if (-not $env:CHEMTLAB_ALLOW_EXTERNAL_LOOKUPS) { $env:CHEMTLAB_ALLOW_EXTERNAL_LOOKUPS = 'true' }
# local single-user set-up: instrument folders anywhere under your profile may be watched
if (-not $env:CHEMTLAB_WATCH_ROOTS) { $env:CHEMTLAB_WATCH_ROOTS = $env:USERPROFILE }

# optional programs, picked up when present in %USERPROFILE%\tools
$tools = Join-Path $env:USERPROFILE 'tools'
$opt = @{
  CHEMTLAB_XTB      = "$tools\xtb\stage\bin\xtb.exe"
  CHEMTLAB_XTB4STDA = "$tools\stda\xtb4stda.cmd"
  CHEMTLAB_STDA     = "$tools\stda\stda.cmd"
  # CREST has no Windows build: conda-forge's Linux CREST in WSL, through a .cmd launcher
  CHEMTLAB_CREST    = "$tools\crest\crest.cmd"
  # OMNI-P3x (MLatom, Linux only): the Python of a WSL environment, through a .cmd launcher
  CHEMTLAB_MLP      = "$tools\mlp\python.cmd"
}
foreach ($k in $opt.Keys) { if (Test-Path $opt[$k]) { Set-Item "env:$k" $opt[$k] } }
# excited-state g-xTB (S1-T1 gaps; CC BY-NC-SA, never bundled): the Linux binary through WSL,
# unpacked from github.com/grimme-lab/SI-OLEDgxtb into tools\gxtb\dl, with a .cmd launcher
$gxtb = "$tools\gxtb\xtb_ST-gxtb.cmd"
$gxtbParam = "$tools\gxtb\dl\release-xtb_ST-gxtb\param\gxtb-030926-release.toml"
if ((Test-Path $gxtb) -and (Test-Path $gxtbParam)) {
  $env:CHEMTLAB_GXTB_ST = $gxtb
  $full = (Resolve-Path $gxtbParam).Path  # the binary sees it as /mnt/c/...
  $env:CHEMTLAB_GXTB_PARAM = '/mnt/' + $full.Substring(0, 1).ToLower() + $full.Substring(2).Replace('\', '/')
}

# Python: a permanent 3.12 in %USERPROFILE%\tools\python312 when present (never a temp copy).
# ChemDraw sets a global PYTHONPATH with its own folders: keep them out of the backend.
$py312 = "$tools\python312\python.exe"
if (Test-Path $py312) { $env:UV_PYTHON = $py312 }
$env:PYTHONPATH = ''
$env:UV_LINK_MODE = 'copy'  # the repo is in OneDrive, which refuses hard links

# local assistant: Ollama keeps running in the background once started
$ollama = "$tools\ollama\ollama.exe"
if (Test-Path $ollama) {
  $env:CHEMTLAB_AI_PROVIDER = 'ollama'
  $env:CHEMTLAB_AI_URL = 'http://localhost:11434'
  if (-not (Get-Process ollama -ErrorAction SilentlyContinue)) {
    Start-Process -FilePath $ollama -ArgumentList 'serve' -WindowStyle Hidden
  }
}

Set-Location (Join-Path $repo 'backend')
$log = Join-Path $data 'backend.log'
Start-Transcript -Path $log -Append | Out-Null
try {
  # run the backend's own environment directly: no uv needed to start
  $venvPy = Join-Path $repo 'backend\.venv\Scripts\python.exe'
  if (-not (Test-Path $venvPy)) {
    throw "backend\.venv is missing. Rebuild it once with: cd backend; py -m uv venv --python $py312; py -m uv sync"
  }
  & $venvPy manage.py migrate --noinput
  if ($LASTEXITCODE) { throw "Database migration failed (exit $LASTEXITCODE)." }
  & $venvPy manage.py runserver 127.0.0.1:8765
} catch {
  Write-Host ''
  Write-Host "The backend could not start: $_" -ForegroundColor Red
  Write-Host "Full output in $log"
} finally {
  Stop-Transcript | Out-Null
}
