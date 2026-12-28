# Open the HTML portal served by the local publish server
$portal = 'http://127.0.0.1:8787/'
Write-Host "Opening $portal"
try {
  Start-Process $portal
} catch {
  Write-Host 'Could not open browser. Start START-SERVER.ps1 first, then open the URL manually.'
}
Start-Sleep -Seconds 2
