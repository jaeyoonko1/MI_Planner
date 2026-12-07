param([switch]$Repair, [switch]$NoBrowser, [switch]$Check, [ValidateRange(1024, 65535)][int]$Port = 8765, [switch]$Help,
      [switch]$Pulse, [switch]$Memo, [ValidateNotNullOrEmpty()][string]$Db,
      [ValidateNotNullOrEmpty()][string]$Vault)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
if ($Help) {
    Write-Output '.\START.bat [-NoBrowser] [-Check] [-Port 8765]'
    Write-Output '.\PULSE.bat [-Memo] [-Port 8765] [-Db <파일>] [-Vault <폴더>]'
    Write-Output '업데이트 전환이 실패하면 처음 설치한 폴더에서 .\START.bat -NoBrowser를 실행해 주세요.'
    Write-Output '실행 환경을 검사하고 복구하려면 같은 폴더에서 .\REPAIR.bat를 실행해 주세요.'
    exit 0
}
$root = Split-Path -Parent $PSScriptRoot
$state = Join-Path $root '.mi-deploy'
$phase = 'Windows x64 환경 확인'

function Assert-PlainPath($item) {
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'ReparsePoint' }
}

function Test-Runtime($path, $files) {
    $children = @(Get-ChildItem -LiteralPath $path -Force)
    if ($children.Count -ne $files.Count) { return $false }
    foreach ($child in $children) {
        Assert-PlainPath $child
        $checksum = $files[$child.Name]
        if ($child.PSIsContainer -or !$checksum -or
            (Get-FileHash -LiteralPath $child.FullName -Algorithm SHA256).Hash -ne $checksum) { return $false }
    }
    return $true
}

function Get-BundledPython($zip, $manifest) {
    Assert-PlainPath (Get-Item -LiteralPath $zip -Force)
    if ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $manifest.sha256) { throw 'ArchiveHash' }
    $files = @{}
    foreach ($entry in $manifest.files.PSObject.Properties) { $files[$entry.Name] = $entry.Value }
    foreach ($item in (Get-ChildItem -LiteralPath $state -Directory -Filter 'runtime-*' | Sort-Object LastWriteTime -Descending)) {
        Assert-PlainPath $item
        if (Test-Runtime $item.FullName $files) { return (Join-Path $item.FullName 'python.exe') }
    }
    $id = [Guid]::NewGuid().ToString('N')
    $stage = Join-Path $state "stage-runtime-$id"
    $target = Join-Path $state "runtime-$id"
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [IO.Compression.ZipFile]::ExtractToDirectory($zip, $stage)
    if (!(Test-Runtime $stage $files)) { throw 'RuntimeHash' }
    [IO.Directory]::Move($stage, $target)
    return (Join-Path $target 'python.exe')
}

function Find-SystemPython {
    $ErrorActionPreference = 'Continue'
    $probe = "import sys, struct, sysconfig; assert sys.implementation.name == 'cpython' and sys.platform == 'win32' and sysconfig.get_platform() == 'win-amd64' and struct.calcsize('P') == 8 and not sysconfig.get_config_var('Py_GIL_DISABLED') and sys.version_info[:2] in [(3, 11), (3, 13)]; print(sys._base_executable)"
    $launcher = Get-Command py.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($launcher) {
        foreach ($version in '-3.13', '-3.11') {
            $path = & $launcher.Source $version -I -c $probe 2>$null
            if ($LASTEXITCODE -eq 0 -and [IO.File]::Exists($path)) { return $path }
        }
    }
    foreach ($program in (Get-Command python.exe -CommandType Application -All -ErrorAction SilentlyContinue)) {
        if ($program.Source -like '*\Microsoft\WindowsApps\*') { continue }
        $path = & $program.Source -I -c $probe 2>$null
        if ($LASTEXITCODE -eq 0 -and [IO.File]::Exists($path)) { return $path }
    }
    throw 'NoPython'
}

try {
    if ($env:PROCESSOR_ARCHITECTURE -ne 'AMD64') { throw 'Architecture' }
    [void][IO.Directory]::CreateDirectory($state)
    Assert-PlainPath (Get-Item -LiteralPath $state -Force)
    $lock = Get-Content -Raw -LiteralPath (Join-Path $root 'requirements-windows.lock.json') -Encoding UTF8 | ConvertFrom-Json
    $zip = Join-Path $root ('vendor\' + $lock.runtime.filename)
    $bundled = Test-Path -LiteralPath $zip -PathType Leaf
    $phase = '번들 런타임 확인'
    if ($bundled) {
        $python = Get-BundledPython $zip $lock.runtime
    } else {
        if (Test-Path -LiteralPath (Join-Path $root 'vendor\offline-package.json')) { throw 'MissingBundle' }
        $phase = '시스템 Python 3.11 또는 3.13 x64 확인'
        $python = Find-SystemPython
    }
    $phase = 'Python 실행'
    $arguments = @('-I', '-B', '-X', 'utf8', (Join-Path $root 'app\windows_bootstrap.py'))
    if ($Repair) { $arguments += '--repair' }
    if ($NoBrowser) { $arguments += '--no-browser' }
    if ($Check) { $arguments += '--check' }
    if ($Pulse) { $arguments += '--pulse' }
    if ($Memo) { $arguments += '--memo' }
    if ($PSBoundParameters.ContainsKey('Db')) { $arguments += "--db=$Db" }
    if ($PSBoundParameters.ContainsKey('Vault')) { $arguments += "--vault=$Vault" }
    $arguments += @('--port', [string]$Port)
    if ($bundled) { $arguments += '--bundled' }
    & $python @arguments
    exit $LASTEXITCODE
} catch {
    $message = "$phase 실패. 압축을 모두 풀고, 배포 담당자에게 검증된 오프라인 ZIP을 요청해 주세요."
    [Console]::Error.WriteLine($message)
    try {
        Assert-PlainPath (Get-Item -LiteralPath $state -Force)
        $log = Join-Path $state 'bootstrap.log'
        if (Test-Path -LiteralPath $log) { Assert-PlainPath (Get-Item -LiteralPath $log -Force) }
        Add-Content -LiteralPath $log -Value $message -Encoding UTF8
    } catch { }
    exit 1
}
