[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$ReleaseDirectory,
    [Parameter(Mandatory)][string]$Origin,
    [string]$NgrokConfig = '',
    [ValidateRange(5, 300)][int]$LocalIntervalSeconds = 15,
    [ValidateRange(240, 1800)][int]$PublicIntervalSeconds = 300,
    [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
. (Join-Path $PSScriptRoot 'supervisor-core.ps1')
. (Join-Path $PSScriptRoot 'supervisor-health.ps1')

$clock = [Diagnostics.Stopwatch]::StartNew()
$port = 3049
$ollamaPort = 11434
$model = 'qwen3.5:9b'
$settings = Read-RemoteJurySettings $ReleaseDirectory $Origin
if (!$NgrokConfig) {
    $NgrokConfig = Join-Path $env:LOCALAPPDATA 'ngrok\ngrok.yml'
    if (!(Test-Path -LiteralPath $NgrokConfig -PathType Leaf)) {
        $NgrokConfig = Join-Path $env:LOCALAPPDATA 'Packages\ngrok.ngrok_1g87z0zv29zzc\LocalCache\Local\ngrok\ngrok.yml'
    }
}
if (!(Test-Path -LiteralPath $NgrokConfig -PathType Leaf)) { throw 'Existing ngrok v3 account config not found. Use -NgrokConfig.' }
$NgrokConfig = (Resolve-Path -LiteralPath $NgrokConfig).Path
$nodeExe = (Get-Command node.exe -CommandType Application -ErrorAction Stop).Source
if ((& $nodeExe --version) -notmatch '^v24\.') { throw 'Node.js 24 is required.' }
$ollamaCommand = Get-Command ollama.exe -CommandType Application -ErrorAction SilentlyContinue
$ngrokCommand = Get-Command ngrok.exe -CommandType Application -ErrorAction SilentlyContinue
$ollamaExe = if ($ollamaCommand) { $ollamaCommand.Source } else { 'ollama.exe' }
$ngrokExe = if ($ngrokCommand) { $ngrokCommand.Source } else { 'ngrok.exe' }

$next = New-ManagedService 'next' $nodeExe @($settings.Next, 'start', '--hostname', '127.0.0.1', '--port', "$port") $settings.Directory @{
    SHIFTLENS_DB_PATH = $settings.Database; SHIFTLENS_HTTPS_ORIGIN = $Origin; SHIFTLENS_HTTPS_INGRESS_TOKEN = $settings.Proof
    SHIFTLENS_HTTP_DEMO = '0'; SHIFTLENS_AI_DISABLED = '0'; OLLAMA_BASE_URL = "http://127.0.0.1:$ollamaPort"; OLLAMA_MODEL = $model
}
$ollama = New-ManagedService 'ollama' $ollamaExe @('serve') $settings.Directory @{ OLLAMA_HOST = "127.0.0.1:$ollamaPort" }
$ngrok = New-ManagedService 'ngrok' $ngrokExe @('http', "127.0.0.1:$port", "--url=$Origin", '--inspect=false',
    "--config=$NgrokConfig", "--config=$($settings.Overlay)", "--traffic-policy-file=$($settings.Policy)") $settings.Directory
$client = New-SupervisorHttpClient
$lock = $null
$log = $null
$requestedStop = $false
try {
    if ($DryRun) {
        $presence = [bool](Get-Process -Name 'ngrok' -ErrorAction SilentlyContinue)
        Write-Output "next=$(Get-NextHealth $client $port $settings $next) ollama=$(Get-OllamaHealth $client $ollamaPort $model) ngrok-process=$presence tunnel=$(Get-TunnelHealth $client $Origin)"
        return
    }
    $stateDirectory = Join-Path $settings.Directory '.runtime\supervisor'
    $null = [IO.Directory]::CreateDirectory($stateDirectory)
    $lock = Open-SupervisorLock (Join-Path $stateDirectory 'supervisor.lock')
    $stopRequest = Join-Path $stateDirectory 'stop.request'
    $log = New-SupervisorLog $stateDirectory
    Write-SupervisorLog $log 'supervisor-started'
    $checkTunnelAt = 0.0
    $publicHealth = 'unknown'
    $previousPresence = $null
    while (!(Test-Path -LiteralPath $stopRequest)) {
        $now = $clock.Elapsed.TotalSeconds
        $nextHealth = Get-NextHealth $client $port $settings $next
        $ollamaHealth = Get-OllamaHealth $client $ollamaPort $model
        $profileReady = Test-RemoteJuryProfile $settings
        if (!$profileReady) { $nextHealth = 'profile-changed' }
        Update-ManagedService $next $log $now $nextHealth $profileReady { Test-PortInUse $port }
        Update-ManagedService $ollama $log $now $ollamaHealth $true {
            (Test-PortInUse $ollamaPort) -or [bool](Get-Process -Name 'ollama', 'ollama app' -ErrorAction SilentlyContinue)
        }

        $present = [bool](Get-Process -Name 'ngrok' -ErrorAction SilentlyContinue)
        if ($null -eq $previousPresence -or $present -ne $previousPresence) {
            Write-SupervisorLog $log "ngrok local-process=$present"
        }
        # Polling the public URL frequently would exhaust the free plan quota.
        $fresh = $now -ge $checkTunnelAt -or ($previousPresence -eq $true -and !$present)
        $previousPresence = $present
        if ($fresh) {
            $observed = Get-TunnelHealth $client $Origin
            if ($observed -ne $publicHealth) { Write-SupervisorLog $log "ngrok tunnel=$observed" }
            $publicHealth = $observed
            $checkTunnelAt = $now + $PublicIntervalSeconds
        }
        $upstreamReady = $nextHealth -eq 'healthy'
        if (!$upstreamReady) { $ngrok.Failures = 0 }
        if ($fresh -or !$present) {
            $signal = if (!$present -and $publicHealth -eq 'healthy') { 'healthy' } else { $publicHealth }
            Update-ManagedService $ngrok $log $now $signal $upstreamReady {
                [bool](Get-Process -Name 'ngrok' -ErrorAction SilentlyContinue)
            }
        }
        Start-Sleep -Seconds $LocalIntervalSeconds
    }
    $requestedStop = $true
} finally {
    $client.Dispose()
    if ($null -ne $lock) {
        try {
            if ($requestedStop) {
                foreach ($service in @($ngrok, $next, $ollama)) {
                    try { Stop-ManagedProcess $service }
                    catch { if ($null -ne $log) { Write-SupervisorLog $log "$($service.Name) managed-stop-failed" } }
                }
            }
            if ($null -ne $log) { Write-SupervisorLog $log 'supervisor-stopped' }
        } finally { $lock.Dispose() }
    }
}
