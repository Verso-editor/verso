<#
Install the Verso AI helper on Windows: code -> %LOCALAPPDATA%\Programs\verso-ai,
settings -> %APPDATA%\verso-ai, started at sign-in by a shortcut in your Startup folder
(127.0.0.1:8472, no console window). No admin rights needed. Re-run after any change in
ai\ or static\guide.verso.

  powershell -ExecutionPolicy Bypass -File ai\install.ps1           install + (re)start
  powershell -ExecutionPolicy Bypass -File ai\install.ps1 -Remove   stop and remove (settings are kept)

Needs Python 3 (python.org or winget). The AI stays off until you turn it on in Verso:
the AI button.
#>
param([switch]$Remove)
$ErrorActionPreference = 'Stop'

$src     = $PSScriptRoot
$app     = Join-Path $env:LOCALAPPDATA 'Programs\verso-ai'
$data    = Join-Path $env:APPDATA 'verso-ai'
$startup = Join-Path ([Environment]::GetFolderPath('Startup')) 'Verso AI helper.lnk'
$port    = 8472

function Stop-VersoHelper {
    # Only the helper this script installs: a Python process running ...\verso-ai\helper.py.
    $mine = Join-Path $app 'helper.py'
    Get-CimInstance Win32_Process -Filter "Name = 'pythonw.exe' OR Name = 'python.exe'" |
        Where-Object { $_.CommandLine -and $_.CommandLine.Contains($mine) } |
        ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
}

function Test-Port {
    $c = New-Object Net.Sockets.TcpClient
    try { $c.Connect('127.0.0.1', $port); return $true } catch { return $false } finally { $c.Close() }
}

if ($Remove) {
    Stop-VersoHelper
    Remove-Item $startup -Force -ErrorAction SilentlyContinue
    Remove-Item $app -Recurse -Force -ErrorAction SilentlyContinue
    Write-Host "Removed the Verso AI helper (settings kept in $data)."
    exit 0
}

# Python 3: the py launcher, else python on PATH. The Microsoft Store stub does not count.
$py = $null
foreach ($cand in @(@('py', '-3'), @('python'))) {
    $cmd = Get-Command $cand[0] -ErrorAction SilentlyContinue
    if (-not $cmd -or $cmd.Source -like '*\WindowsApps\*') { continue }
    $args2 = @($cand | Select-Object -Skip 1) + @('-c', 'import sys; print(sys.executable)')
    $exe = (& $cmd.Source @args2 2>$null | Select-Object -First 1)
    if ($exe -and (Test-Path $exe)) { $py = $exe.Trim(); break }
}
if (-not $py) { throw 'Python 3 was not found. Install it (winget install Python.Python.3.13) and run this again.' }
$pyw = Join-Path (Split-Path $py) 'pythonw.exe'
if (-not (Test-Path $pyw)) { throw "pythonw.exe was not found next to $py." }

Stop-VersoHelper
if (Test-Port) { throw "Port $port is in use by another program. Stop it and run this again." }

New-Item -ItemType Directory -Force $app, $data | Out-Null
foreach ($f in 'engine.py', 'config.py', 'prompts.py', 'connect.py', 'helper.py', 'verso_mcp.py') {
    Copy-Item (Join-Path $src $f) $app -Force
}
Copy-Item (Join-Path $src '..\static\guide.verso') (Join-Path $app 'guide.verso') -Force
Remove-Item (Join-Path $app '__pycache__') -Recurse -Force -ErrorAction SilentlyContinue

# Start at sign-in: a Startup-folder shortcut (per user, no admin, easy to see and remove).
$helper = Join-Path $app 'helper.py'
$sh = New-Object -ComObject WScript.Shell
$lnk = $sh.CreateShortcut($startup)
$lnk.TargetPath = $pyw
$lnk.Arguments = "-I `"$helper`""
$lnk.WorkingDirectory = $app
$lnk.Description = "Verso AI helper (127.0.0.1:$port)"
$lnk.Save()

Start-Process -FilePath $pyw -ArgumentList @('-I', "`"$helper`"") -WorkingDirectory $app -WindowStyle Hidden
$ok = $false
for ($i = 0; $i -lt 40 -and -not $ok; $i++) { Start-Sleep -Milliseconds 250; $ok = Test-Port }
if (-not $ok) { throw "The helper did not start. See $data\helper.log" }

Write-Host "Verso AI helper running on http://127.0.0.1:$port (starts at sign-in; log in $data\helper.log)."
Write-Host 'It stays off until you turn it on in Verso: the AI button.'
if (-not (Get-Command claude -ErrorAction SilentlyContinue) -and
    -not (Test-Path (Join-Path $env:USERPROFILE '.local\bin\claude.exe'))) {
    Write-Host 'Claude Code (claude) was not found: install it for the Claude engine, or use a local model.'
}
