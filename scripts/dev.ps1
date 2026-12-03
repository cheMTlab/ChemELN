# Start CheMTlab for development: backend and frontend each in its own window, then open the app.
# Close a window (or press Ctrl+C in it) to stop that server.
$here = $PSScriptRoot
Start-Process powershell -ArgumentList '-NoExit', '-ExecutionPolicy', 'Bypass', '-File', "$here\dev-backend.ps1"
Start-Process powershell -ArgumentList '-NoExit', '-ExecutionPolicy', 'Bypass', '-File', "$here\dev-frontend.ps1"
# wait until the frontend answers, then open the browser
for ($i = 0; $i -lt 60; $i++) {
  try { Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 http://localhost:5173 | Out-Null; break } catch { Start-Sleep -Seconds 2 }
}
Start-Process 'http://localhost:5173'
