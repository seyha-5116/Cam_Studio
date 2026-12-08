$ErrorActionPreference = "Stop"
# UTF-8 for the backend so Khmer/Chinese log text never crashes it
# ('charmap' codec can't encode ...). Python 3.7+ honours PYTHONUTF8.
$env:PYTHONUTF8 = "1"
$env:PYTHONIOENCODING = "utf-8"

$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$backend = Join-Path $root "backend"
$frontend = Join-Path $root "frontend"
$logs = Join-Path $root "run-logs"

function Test-HttpEndpoint([string] $url) {
    try {
        $null = Invoke-WebRequest -UseBasicParsing -Uri $url -TimeoutSec 2
        return $true
    } catch {
        return $false
    }
}

function Get-TcpListenerPid([int] $port) {
    $pattern = "^\s*TCP\s+\S+:$port\s+\S+\s+LISTENING\s+(\d+)\s*$"
    $match = netstat -ano | Select-String -Pattern $pattern | Select-Object -First 1
    if (-not $match) { return $null }
    $parsed = [regex]::Match($match.ToString(), $pattern)
    if ($parsed.Success) { return [int]$parsed.Groups[1].Value }
    return $null
}

function Test-BackendProcessStale([int] $processId) {
    # Uvicorn imports the pipeline once at startup. A healthy /api/meta
    # response does not mean it has loaded newer Python files, so the old
    # process could keep the previous STT implementation in memory and
    # repeatedly fail on transcribe_window after a source update.
    try {
        $process = Get-CimInstance Win32_Process -Filter "ProcessId = $processId" -ErrorAction Stop
        if (-not $process -or $process.CommandLine -notmatch '(?i)uvicorn\s+main:app') {
            return $false
        }
        $started = (Get-Process -Id $processId -ErrorAction Stop).StartTime
        $latestSource = Get-ChildItem -LiteralPath $backend -Filter '*.py' -File -Recurse |
            Measure-Object -Property LastWriteTime -Maximum |
            Select-Object -ExpandProperty Maximum
        return $latestSource -and $latestSource -gt $started.AddSeconds(1)
    } catch {
        # If Windows cannot inspect the listener, retain the existing safe
        # behavior and do not stop a process we cannot positively identify.
        return $false
    }
}

function Test-FrontendAssets {
    try {
        $page = Invoke-WebRequest -UseBasicParsing -Uri "http://127.0.0.1:3000/projects" -TimeoutSec 5
        if ($page.StatusCode -ne 200) { return $false }
        $assets = @(
            [regex]::Matches($page.Content, '(?:src|href)="(?<asset>/_next/[^\"]+)"') |
                ForEach-Object { $_.Groups["asset"].Value } |
                Sort-Object -Unique
        )
        if ($assets.Count -lt 2) { return $false }
        foreach ($asset in $assets) {
            $check = Invoke-WebRequest -UseBasicParsing -Uri "http://127.0.0.1:3000$asset" -TimeoutSec 5
            if ($check.StatusCode -ne 200) { return $false }
        }
        return $true
    } catch {
        return $false
    }
}

$python = Join-Path $root ".venv\Scripts\python.exe"
if (-not (Test-Path $python)) {
    $pythonCommand = Get-Command python -ErrorAction SilentlyContinue
    if ($pythonCommand) { $python = $pythonCommand.Source } else { $python = $null }
}
$node = Get-Command node.exe -ErrorAction SilentlyContinue
if (-not $python) {
    throw "Python 3 is not installed or is not on PATH. Install Python, then run start.cmd again."
}
if (-not $node) {
    throw "Node.js is not installed or is not on PATH. Install Node.js, then run start.cmd again."
}

$missingModules = & $python -c "import importlib.util; names=['fastapi','uvicorn','multipart','httpx','edge_tts','pydantic','yt_dlp','imageio_ffmpeg','numpy','faster_whisper','speechbrain','sklearn']; print(','.join(n for n in names if importlib.util.find_spec(n) is None))"
if ($LASTEXITCODE -ne 0) { throw "Could not check the Python environment. See the command output above." }
if ($missingModules.Trim()) {
    throw "Python packages are missing ($($missingModules.Trim())). Install the backend requirements into the Python environment at $python."
}
if (-not (Test-Path (Join-Path $frontend "node_modules"))) {
    throw "Frontend packages are missing. Run: npm ci --prefix `"$frontend`""
}

$buildId = Join-Path $frontend ".next\BUILD_ID"
if (-not (Test-Path $buildId)) {
    Write-Host "Building CamDub Studio for the first run..."
    Push-Location $frontend
    try {
        & $node.Source (Join-Path $frontend "node_modules\next\dist\bin\next") build
        if ($LASTEXITCODE -ne 0) { throw "Frontend build failed. Fix the build error above and run start.cmd again." }
    }
    finally { Pop-Location }
}

New-Item -ItemType Directory -Path $logs -Force | Out-Null
$backendLog = Join-Path $logs "backend.log"
$frontendLog = Join-Path $logs "frontend.log"
$backendErrorLog = Join-Path $logs "backend-error.log"
$frontendErrorLog = Join-Path $logs "frontend-error.log"
$backendPid = Get-TcpListenerPid 8000
if ($backendPid -and (Test-BackendProcessStale $backendPid)) {
    Write-Host "Backend code changed since the API started. Restarting it to load the current pipeline..." -ForegroundColor Yellow
    Stop-Process -Id $backendPid -Force -ErrorAction Stop
    $stopDeadline = (Get-Date).AddSeconds(10)
    while ((Get-TcpListenerPid 8000) -and (Get-Date) -lt $stopDeadline) {
        Start-Sleep -Milliseconds 200
    }
}
if (-not (Test-HttpEndpoint "http://127.0.0.1:8000/api/meta")) {
    $proc = Start-Process -FilePath $python -ArgumentList @("-m", "uvicorn", "main:app", "--host", "127.0.0.1", "--port", "8000") -WorkingDirectory $backend -WindowStyle Hidden -RedirectStandardOutput $backendLog -RedirectStandardError $backendErrorLog -PassThru
}
if ((Test-HttpEndpoint "http://127.0.0.1:3000") -and -not (Test-FrontendAssets)) {
    Write-Host "The frontend is serving stale or missing build assets. Restarting it..." -ForegroundColor Yellow
    $staleFrontendPid = Get-TcpListenerPid 3000
    if ($staleFrontendPid -and $staleFrontendPid -ne $PID) {
        Stop-Process -Id $staleFrontendPid -Force -ErrorAction SilentlyContinue
        Start-Sleep -Milliseconds 700
    }
}
if (-not (Test-HttpEndpoint "http://127.0.0.1:3000") -and -not (Get-TcpListenerPid 3000)) {
    $proc = Start-Process -FilePath $node.Source -ArgumentList @("node_modules/next/dist/bin/next", "start") -WorkingDirectory $frontend -WindowStyle Hidden -RedirectStandardOutput $frontendLog -RedirectStandardError $frontendErrorLog -PassThru
}

$deadline = (Get-Date).AddSeconds(60)
do {
    # /api/health runs full capability checks and can take several seconds on
    # cold start. /api/meta is a lightweight readiness probe for the API.
    $apiReady = Test-HttpEndpoint "http://127.0.0.1:8000/api/meta"
    $webReady = Test-HttpEndpoint "http://127.0.0.1:3000"
    if ($apiReady -and $webReady) { break }
    Start-Sleep -Milliseconds 800
} while ((Get-Date) -lt $deadline)

if (-not $apiReady -or -not $webReady) {
    Write-Host "CamDub Studio did not become ready. Check the logs in $logs" -ForegroundColor Red
    if (-not $apiReady) {
        if (Test-Path $backendLog) { Get-Content $backendLog -Tail 20 }
        if (Test-Path $backendErrorLog) { Get-Content $backendErrorLog -Tail 20 }
    }
    if (-not $webReady) {
        if (Test-Path $frontendLog) { Get-Content $frontendLog -Tail 20 }
        if (Test-Path $frontendErrorLog) { Get-Content $frontendErrorLog -Tail 20 }
    }
    exit 1
}

try {
    $youtubeNetworkReady = Test-NetConnection -ComputerName "www.youtube.com" -Port 443 -InformationLevel Quiet -WarningAction SilentlyContinue
} catch {
    $youtubeNetworkReady = $false
}
if (-not $youtubeNetworkReady) {
    Write-Host "Online services may be unavailable because this runtime cannot reach the internet (Gemini/Claude AI, YouTube/TikTok URL imports, and Edge TTS). Your saved API key is not deleted. Run start.cmd from normal Windows outside a restricted Codex sandbox, then use Settings > Test connection." -ForegroundColor Yellow
}

Write-Host "CamDub Studio is ready: http://127.0.0.1:3000" -ForegroundColor Green
Write-Host "Logs: $logs"
try { Start-Process "http://127.0.0.1:3000" } catch {
    Write-Host "Open http://127.0.0.1:3000 in your browser."
}
