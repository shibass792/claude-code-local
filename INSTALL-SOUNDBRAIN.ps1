# Install SoundBrain from any PowerShell folder, including C:\Users\shiba.
# Usage:
#   powershell -ExecutionPolicy Bypass -File .\INSTALL-SOUNDBRAIN.ps1
# Or paste the block from docs/SOUNDBRAIN-START.md

$ErrorActionPreference = "Stop"
$Branch = "cursor/soundbrain-studio-engine-1c29"
$RepoUrl = "https://github.com/shibass792/claude-code-local.git"
$ZipUrl = "https://github.com/shibass792/claude-code-local/archive/refs/heads/cursor/soundbrain-studio-engine-1c29.zip"
$Dest = Join-Path $env:USERPROFILE "soundbrain-studio"

function Find-Python {
    $candidates = @()
    if (Get-Command py -ErrorAction SilentlyContinue) { $candidates += ,@("py", "-3") }
    if (Get-Command python -ErrorAction SilentlyContinue) { $candidates += ,@("python") }
    foreach ($cmd in $candidates) {
        try {
            $exe = $cmd[0]
            $prefix = @()
            if ($cmd.Count -gt 1) { $prefix = $cmd[1..($cmd.Count - 1)] }
            & $exe @prefix -c "import sys; raise SystemExit(0 if sys.version_info >= (3, 10) else 1)"
            if ($LASTEXITCODE -eq 0) { return $cmd }
        } catch {
            continue
        }
    }
    throw "Python 3.10 or newer was not found. Install it from https://www.python.org/downloads/ and tick Add python.exe to PATH."
}

function Invoke-Python {
    param([string[]]$Python, [string[]]$PyArgs)
    $exe = $Python[0]
    $prefix = @()
    if ($Python.Count -gt 1) { $prefix = $Python[1..($Python.Count - 1)] }
    & $exe @prefix @PyArgs
    if ($LASTEXITCODE -ne 0) { throw "Command failed: $($Python -join ' ') $($PyArgs -join ' ')" }
}

$here = Split-Path -Parent $MyInvocation.MyCommand.Path
if (Test-Path (Join-Path $here "soundbrain\cli.py")) {
    $Dest = $here
} elseif (-not (Test-Path (Join-Path $Dest "soundbrain\cli.py"))) {
    Write-Host "Downloading SoundBrain into $Dest"
    $git = Get-Command git -ErrorAction SilentlyContinue
    if ($git) {
        if (Test-Path (Join-Path $Dest ".git")) {
            git -C $Dest fetch origin $Branch
            git -C $Dest checkout $Branch
            git -C $Dest pull --ff-only origin $Branch
        } else {
            git clone --branch $Branch --single-branch $RepoUrl $Dest
        }
    } else {
        $zip = Join-Path $env:TEMP "soundbrain-studio.zip"
        Invoke-WebRequest -UseBasicParsing -Uri $ZipUrl -OutFile $zip
        $extract = Join-Path $env:TEMP "soundbrain-studio-extract"
        if (Test-Path $extract) { Remove-Item -Recurse -Force $extract }
        Expand-Archive -Path $zip -DestinationPath $extract -Force
        $inner = Get-ChildItem $extract | Select-Object -First 1
        if (Test-Path $Dest) { Remove-Item -Recurse -Force $Dest }
        Move-Item $inner.FullName $Dest
    }
}

if (-not (Test-Path (Join-Path $Dest "soundbrain\cli.py"))) {
    throw "SoundBrain files were not found in $Dest"
}

$python = Find-Python
Set-Location $Dest
Write-Host "Installing into Python from $Dest"
Invoke-Python $python @("-m", "pip", "install", "-r", "requirements-soundbrain.txt")
Invoke-Python $python @("-m", "pip", "install", "-e", ".")
Invoke-Python $python @("-m", "soundbrain", "init")
Invoke-Python $python @("-m", "soundbrain", "doctor", "--lang", "he")

Write-Host ""
Write-Host "Installed. From any folder you can now run:"
Write-Host "  python -m soundbrain serve --open"
Write-Host "Panel: http://127.0.0.1:8770/ui"
