param(
    [Parameter(Mandatory)][object]$Known,
    [Parameter(Mandatory)][string]$StateRoot,
    [Parameter(Mandatory)][string]$Service,
    [Parameter(Mandatory)][string]$DataRoot,
    [int]$Port = 8765
)

$ErrorActionPreference = 'Stop'
$run = Get-Item -LiteralPath $Known.run
if (!$run.PSIsContainer -or $run.Name -cnotmatch '\A[0-9a-f]{32}\z' -or
    $run.Parent.FullName -ne (Get-Item -LiteralPath $StateRoot).FullName -or
    ($run.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'The managed run directory does not match the launcher state.'
}
$identity = Get-Content -LiteralPath (Join-Path $run.FullName 'identity.json') -Raw -Encoding UTF8 | ConvertFrom-Json
foreach ($field in 'pid', 'code', 'db', 'vault', 'run') {
    if ($identity.$field -ne $Known.$field) { throw 'The running identity changed during preflight.' }
}
if ($identity.db -ne (Join-Path $DataRoot 'data\mi_planner.db') -or
    $identity.vault -ne (Join-Path $DataRoot 'vault')) {
    throw 'The managed identity belongs to a different data directory.'
}
$serverPid = [int]$identity.pid
if ($serverPid -le 0) { throw 'The managed server PID is invalid.' }
$entry = @(Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)
$process = Get-CimInstance Win32_Process -Filter "ProcessId = $serverPid"
if ($entry.Count -ne 1 -or $entry[0].LocalAddress -ne '127.0.0.1' -or
    $entry[0].OwningProcess -ne $serverPid -or !$process.CommandLine -or
    $process.CreationDate.ToUniversalTime() -gt (Get-Item -LiteralPath (Join-Path $run.FullName 'identity.json')).LastWriteTimeUtc) {
    throw 'The port no longer belongs to the verified Planner server.'
}
foreach ($path in $Service, $identity.code, $DataRoot, $run.FullName) {
    $argument = [regex]::Escape($path)
    if ($process.CommandLine -notmatch ('(?:^|\s)(?:"' + $argument + '"|' + $argument + ')(?=\s|$)')) {
        throw 'The listening process does not match the managed Planner command.'
    }
}

$request = Join-Path $run.FullName 'stop.request'
try {
    $file = [IO.File]::Open($request, [IO.FileMode]::CreateNew)
    $file.Dispose()
} catch [IO.IOException] {
    if (!(Test-Path -LiteralPath $request -PathType Leaf)) { throw }
}
$timer = [Diagnostics.Stopwatch]::StartNew()
while ($timer.Elapsed.TotalSeconds -lt 45) {
    $entry = @(Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)
    if (!$entry.Count -and !(Get-Process -Id $serverPid -ErrorAction SilentlyContinue)) { return }
    if (@($entry | Where-Object { $_.OwningProcess -ne $serverPid }).Count) {
        throw 'Another process has acquired the port.'
    }
    Start-Sleep -Milliseconds 200
}
throw 'Planner is still shutting down. Retry after the port has been released.'
