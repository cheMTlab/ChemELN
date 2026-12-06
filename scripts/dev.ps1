# Start CheMTlab for development: backend and frontend each in its own window, then open the app.
# Close a window (or press Ctrl+C in it) to stop that server. Servers already running are reused.
#   -Phone   also open it to phones on the same Wi-Fi (close running server windows first)
param([switch]$Phone)
$here = $PSScriptRoot
if ($Phone) { $env:CHEMTLAB_DEV_PHONE = '1' }

# this PC's addresses on the local network (Wi-Fi / Ethernet), for the phone
function Get-LanIp {
  Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
    Where-Object { $_.PrefixOrigin -in 'Dhcp', 'Manual' -and $_.IPAddress -notlike '169.254.*' -and $_.InterfaceAlias -notlike 'vEthernet*' } |
    Select-Object -ExpandProperty IPAddress
}

function Test-Port([int]$port) {
  [bool](Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue)
}

if (Test-Port 8765) {
  Write-Host 'Backend already running on port 8765: reusing it.'
} else {
  Start-Process powershell -ArgumentList '-NoExit', '-ExecutionPolicy', 'Bypass', '-File', "$here\dev-backend.ps1"
}
if (Test-Port 5173) {
  Write-Host 'Frontend already running on port 5173: reusing it.'
} else {
  Start-Process powershell -ArgumentList '-NoExit', '-ExecutionPolicy', 'Bypass', '-File', "$here\dev-frontend.ps1"
}

Write-Host 'Waiting for the backend and the frontend (the first start can take a minute)...'
for ($i = 0; $i -lt 90; $i++) {
  if ((Test-Port 8765) -and (Test-Port 5173)) { break }
  Start-Sleep -Seconds 2
}
if (-not (Test-Port 8765)) { Write-Warning 'The backend did not start: look at its window for the error.' }
if (-not (Test-Port 5173)) { Write-Warning 'The frontend did not start: look at its window for the error.' }
Start-Process 'http://localhost:5173'
Write-Host 'CheMTlab: http://localhost:5173'
if ($Phone) {
  Write-Host ''
  Write-Host 'On your phone (same Wi-Fi), open:' -ForegroundColor Cyan
  foreach ($ip in Get-LanIp) { Write-Host "  http://$($ip):5173/phone" -ForegroundColor Cyan }
  Write-Host 'Allow Windows Firewall access for Node and Python on private networks if asked.'
  Write-Host 'The camera scanner needs HTTPS on a phone: type codes by hand, or see docs/scanning.md.'
}
