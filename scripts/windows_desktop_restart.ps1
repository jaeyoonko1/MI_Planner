param(
    [Parameter(Mandatory, ParameterSetName='Known')][object]$Known,
    [Parameter(Mandatory, ParameterSetName='Known')][string]$StateRoot,
    [Parameter(Mandatory, ParameterSetName='Known')][string]$Service,
    [Parameter(Mandatory, ParameterSetName='Installed')][string]$DesktopHome,
    [Parameter(Mandatory)][string]$DataRoot,
    [int]$Port = 8765
)

$ErrorActionPreference = 'Stop'
function Get-OrdinaryItem([string]$Path, [bool]$Directory) {
    $item = Get-Item -LiteralPath $Path
    if ($item.PSIsContainer -ne $Directory -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'The managed service paths must be ordinary files and directories.'
    }
    return $item
}
if ($PSCmdlet.ParameterSetName -eq 'Installed') {
    $homeDirectory = Get-OrdinaryItem $DesktopHome $true
    $StateRoot = Join-Path $homeDirectory.FullName 'server-runs'
    $Service = Join-Path $homeDirectory.FullName 'Planner-Service.py'
    $record = Get-OrdinaryItem (Join-Path $StateRoot 'current.json') $false
    $Known = Get-Content -LiteralPath $record.FullName -Raw -Encoding UTF8 | ConvertFrom-Json
}
$stateDirectory = Get-OrdinaryItem $StateRoot $true
[void](Get-OrdinaryItem $Service $false)
$run = Get-Item -LiteralPath $Known.run
if (!$run.PSIsContainer -or $run.Name -cnotmatch '\A[0-9a-f]{32}\z' -or
    $run.Parent.FullName -ne $stateDirectory.FullName -or
    ($run.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'The managed run directory does not match the launcher state.'
}
$identityFile = Get-OrdinaryItem (Join-Path $run.FullName 'identity.json') $false
$identity = Get-Content -LiteralPath $identityFile.FullName -Raw -Encoding UTF8 | ConvertFrom-Json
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
    $process.CreationDate.ToUniversalTime() -gt $identityFile.LastWriteTimeUtc) {
    throw 'The port no longer belongs to the verified Planner server.'
}
$arguments = foreach ($path in $Service, $identity.code, $DataRoot, $run.FullName) {
    $argument = [regex]::Escape($path)
    '(?:"' + $argument + '"|' + $argument + ')'
}
if ($process.CommandLine -notmatch ('\A(?:"[^"]+"|\S+)\s+-I\s+-B\s+' + ($arguments -join '\s+') + '\s*\z')) {
    throw 'The listening process does not match the managed Planner command.'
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
