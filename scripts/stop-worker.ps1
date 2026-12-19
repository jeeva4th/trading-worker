# Stops only trading-worker processes (start-24x7.cmd, dist/server.js, and src/server.ts)
Get-CimInstance Win32_Process | Where-Object {
  ($_.Name -eq 'cmd.exe' -and $_.CommandLine -match 'start-24x7\.cmd') -or
  ($_.Name -eq 'node.exe' -and $_.CommandLine -match 'dist[\\/]server\.js|src[\\/]server\.ts')
} | ForEach-Object {
  Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
}
