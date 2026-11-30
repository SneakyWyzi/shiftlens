[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
. (Join-Path $PSScriptRoot 'supervisor-core.ps1')
. (Join-Path $PSScriptRoot 'supervisor-health.ps1')

function Assert-Check([bool]$Condition, [string]$Message) {
    if (!$Condition) { throw "Supervisor test failed: $Message" }
}

function Get-FreePort {
    $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
    try { $listener.Start(); return $listener.LocalEndpoint.Port }
    finally { $listener.Stop() }
}

function Wait-ForHealth([scriptblock]$Probe, [string]$Expected) {
    $deadline = [DateTime]::UtcNow.AddSeconds(25)
    do {
        $health = & $Probe
        if ($health -eq $Expected) { return }
        Start-Sleep -Milliseconds 200
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "Expected health $Expected, received $health."
}

$root = Split-Path -Parent $PSScriptRoot
$temp = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
$fixture = Join-Path $temp "shiftlens-supervisor-$([Guid]::NewGuid())"
$null = [IO.Directory]::CreateDirectory($fixture)
$log = New-SupervisorLog $fixture 128 2
$client = New-SupervisorHttpClient 2
$services = @()
$lockFile = Join-Path $fixture 'supervisor.lock'
$nodeExe = (Get-Command node.exe -ErrorAction Stop).Source
$dummy = Join-Path $PSScriptRoot 'test-fixtures\supervisor-server.mjs'
try {
    $lock = Open-SupervisorLock $lockFile
    try {
        $duplicateRejected = $false
        try { $duplicate = Open-SupervisorLock $lockFile; $duplicate.Dispose() }
        catch { $duplicateRejected = $true }
        Assert-Check $duplicateRejected 'second supervisor cannot acquire the lock'
    } finally { $lock.Dispose() }
    (Open-SupervisorLock $lockFile).Dispose()

    # Populate a temporary profile using the same generator as Phase 9, never the live copy.
    $release = Join-Path $fixture 'release with spaces'
    foreach ($path in @('.runtime', '.next', 'node_modules\next\dist\bin', 'scripts')) {
        $null = [IO.Directory]::CreateDirectory((Join-Path $release $path))
    }
    foreach ($path in @('.next\BUILD_ID', 'node_modules\next\dist\bin\next', 'package.json', 'scripts\users.mjs', '.runtime\remote-jury.sqlite')) {
        [IO.File]::WriteAllText((Join-Path $release $path), 'temporary fixture')
    }
    $fixtureOrigin = 'https://shiftlens-fixture.ngrok-free.dev'
    Push-Location -LiteralPath $release
    try { & $nodeExe (Join-Path $PSScriptRoot 'prepare-remote-jury.mjs') $fixtureOrigin | Out-Null; if ($LASTEXITCODE -ne 0) { throw 'Fixture setup failed.' } }
    finally { Pop-Location }
    $settings = Read-RemoteJurySettings $release $fixtureOrigin
    Assert-Check (Test-RemoteJuryProfile $settings) 'a compatible existing profile passes'
    $databaseHash = (Get-FileHash -LiteralPath $settings.Database).Hash
    $wrongOriginRejected = $false
    try { $null = Read-RemoteJurySettings $release 'https://other-fixture.ngrok-free.dev' }
    catch { $wrongOriginRejected = $true }
    Assert-Check $wrongOriginRejected 'policy does not admit another origin'
    $missingFileRejected = $false
    try { & (Join-Path $PSScriptRoot 'supervise-remote-jury.ps1') -ReleaseDirectory $release -Origin $fixtureOrigin -NgrokConfig (Join-Path $fixture 'missing.yml') -DryRun }
    catch { $missingFileRejected = $_.Exception.Message -match 'account config not found' }
    Assert-Check $missingFileRejected 'entry point reports invalid configuration before startup'
    Assert-Check (!(Test-Path -LiteralPath (Join-Path $release '.runtime\supervisor'))) 'dry-run failure leaves no supervisor directory'

    $ollamaPort = Get-FreePort
    $ollama = New-ManagedService 'mock-ollama' $nodeExe @($dummy, "$ollamaPort", 'ollama') $fixture
    $services += $ollama
    Start-ManagedProcess $ollama
    Wait-ForHealth { Get-OllamaHealth $client $ollamaPort 'qwen3.5:9b' } 'healthy'
    Assert-Check ((Get-OllamaHealth $client $ollamaPort 'model-not-installed') -eq 'model-missing') 'a missing model does not mean the daemon crashed'
    $ollamaPid = $ollama.Process.Id

    $tunnelPort = Get-FreePort
    $tunnel = New-ManagedService 'mock-tunnel' $nodeExe @($dummy, "$tunnelPort", 'tunnel') $fixture
    $services += $tunnel
    Start-ManagedProcess $tunnel
    Wait-ForHealth { Get-TunnelHealth $client "http://127.0.0.1:$tunnelPort" } 'healthy'
    Assert-Check ((Get-TunnelHealth $client "http://127.0.0.1:$ollamaPort") -eq 'failed') 'a generic HTTP 200 is not a healthy tunnel'
    $tunnelPid = $tunnel.Process.Id

    $nextPort = Get-FreePort
    $nextBin = Join-Path $root 'node_modules\next\dist\bin\next'
    Assert-Check (Test-Path -LiteralPath (Join-Path $root '.next\BUILD_ID') -PathType Leaf) 'run npm run build before the Windows smoke test'
    $next = New-ManagedService 'isolated-next' $nodeExe @($nextBin, 'start', '--hostname', '127.0.0.1', '--port', "$nextPort") $root @{
        SHIFTLENS_DB_PATH = (Join-Path $fixture 'test-app.sqlite'); SHIFTLENS_HTTPS_ORIGIN = $fixtureOrigin
        SHIFTLENS_HTTPS_INGRESS_TOKEN = $settings.Proof; SHIFTLENS_HTTP_DEMO = '0'; SHIFTLENS_AI_DISABLED = '1'; NEXT_TELEMETRY_DISABLED = '1'
    }
    $services += $next
    Update-ManagedService $next $log 0 'failed' $true { Test-PortInUse $nextPort }
    Update-ManagedService $next $log 1 'failed' $true { Test-PortInUse $nextPort }
    Assert-Check ($null -eq $next.Process) 'transient failures do not start the application'
    Update-ManagedService $next $log 2 'failed' $true { Test-PortInUse $nextPort } -GraceSeconds 1
    Wait-ForHealth { Get-NextHealth $client $nextPort $settings $next } 'healthy'
    $unmanagedView = @{ Process = $null }
    Assert-Check ((Get-NextHealth $client $nextPort $settings $unmanagedView) -eq 'protected') '403 is expected without the ingress proof'
    $firstPid = $next.Process.Id
    $next.Process.Kill()
    Assert-Check ($next.Process.WaitForExit(5000)) 'controlled crash stops only the test application'
    foreach ($tick in 40..42) { Update-ManagedService $next $log $tick 'failed' $true { Test-PortInUse $nextPort } -GraceSeconds 1 }
    Wait-ForHealth { Get-NextHealth $client $nextPort $settings $next } 'healthy'
    Assert-Check ($next.Process.Id -ne $firstPid) 'crashed Next.js is relaunched'
    Assert-Check ($ollama.Process.Id -eq $ollamaPid -and !$ollama.Process.HasExited -and
        $tunnel.Process.Id -eq $tunnelPid -and !$tunnel.Process.HasExited) 'unaffected services remain running'

    $occupied = Get-FreePort
    $foreign = New-ManagedService 'unrelated' $nodeExe @($dummy, "$occupied", 'unrelated') $fixture
    $services += $foreign
    Start-ManagedProcess $foreign
    Wait-ForHealth { if (Test-PortInUse $occupied) { 'ready' } } 'ready'
    $refused = New-ManagedService 'blocked' $nodeExe @($dummy, "$occupied", 'unrelated') $fixture
    $services += $refused
    Update-ManagedService $refused $log 0 'failed' $true { Test-PortInUse $occupied } -Threshold 1
    Assert-Check ($null -eq $refused.Process -and !$foreign.Process.HasExited) 'occupied port blocks launch without killing the unrelated process'

    $bad = New-ManagedService 'failed-launch' (Join-Path $fixture 'absent.exe') @() $fixture
    foreach ($tick in @(0, 1, 10, 29)) { Update-ManagedService $bad $log $tick 'failed' $true { $false } -Threshold 1 }
    Assert-Check ($bad.Attempts -eq 1) 'failed launch backs off'
    foreach ($tick in @(30, 90, 210, 450, 1000)) { Update-ManagedService $bad $log $tick 'failed' $true { $false } -Threshold 1 }
    Assert-Check ($bad.Attempts -eq 5 -and $bad.LastAction -eq 'restart-budget-exhausted') 'restart budget stops a persistent failure'

    Assert-Check ((Get-FileHash -LiteralPath $settings.Database).Hash -ceq $databaseHash) 'supervisor never rewrites the preflight database'
    Assert-Check (Test-RemoteJuryProfile $settings) 'the generated policy and proof were left unchanged'
    [IO.File]::AppendAllText($settings.Overlay, ' ')
    Assert-Check (!(Test-RemoteJuryProfile $settings)) 'changed profile prevents recovery with stale settings'
    $logs = @(Get-ChildItem -LiteralPath $fixture -File -Filter 'supervisor.log*')
    Assert-Check ($logs.Count -eq 3) 'log retention is bounded'
    foreach ($entry in $logs) {
        Assert-Check (!((Get-Content -Raw -LiteralPath $entry.FullName).Contains($settings.Proof))) 'ingress proof never enters logs'
    }
    Write-Output 'Supervisor smoke passed: crash recovery, duplicate guard, service isolation, backoff, config validation and bounded redacted logs.'
} finally {
    foreach ($service in $services) { Stop-ManagedProcess $service }
    $client.Dispose()
    $verified = (Resolve-Path -LiteralPath $fixture).Path
    if ((Split-Path -Parent $verified).TrimEnd('\') -ceq $temp.TrimEnd('\') -and (Split-Path -Leaf $verified) -match '^shiftlens-supervisor-[a-f0-9-]{36}$') {
        Remove-Item -LiteralPath $verified -Recurse -Force
    }
}
