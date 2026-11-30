# Shared by the Windows entry point and the isolated, executable smoke test.
function Open-SupervisorLock([string]$Path) {
    try { return [IO.File]::Open($Path, 'OpenOrCreate', 'ReadWrite', 'None') }
    catch [IO.IOException] { throw 'Supervisor lock is already held or cannot be opened.' }
}

function New-SupervisorLog([string]$Directory, [int]$MaxBytes = 131072, [int]$Archives = 3) {
    return @{ File = (Join-Path $Directory 'supervisor.log'); MaxBytes = $MaxBytes; Archives = $Archives }
}

function Write-SupervisorLog($Log, [string]$Event) {
    # Only call with constant event names, service names and counts. Never log child output or exceptions.
    $file = $Log.File
    if ([IO.File]::Exists($file) -and ([IO.FileInfo]::new($file)).Length -ge $Log.MaxBytes) {
        for ($index = $Log.Archives; $index -ge 1; $index--) {
            $previous = if ($index -eq 1) { $file } else { "$file.$($index - 1)" }
            [IO.File]::Delete("$file.$index")
            if ([IO.File]::Exists($previous)) { [IO.File]::Move($previous, "$file.$index") }
        }
    }
    [IO.File]::AppendAllText($file, "$([DateTime]::UtcNow.ToString('o')) $Event`n")
}

function New-ManagedService([string]$Name, [string]$Executable, [string[]]$Arguments,
    [string]$Directory, [hashtable]$Environment = @{}) {
    return @{
        Name = $Name; Executable = $Executable; Arguments = $Arguments; Directory = $Directory; Environment = $Environment
        Process = $null; Failures = 0; Attempts = 0; HealthyChecks = 0; NextAttempt = 0.0; GraceUntil = 0.0
        LastHealth = ''; LastAction = ''
    }
}

function Get-ManagedProcess($Service) {
    if ($null -eq $Service.Process) { return }
    if (!$Service.Process.HasExited) { return $Service.Process }
    $Service.Process.Dispose()
    $Service.Process = $null
}

function Start-ManagedProcess($Service) {
    if ($null -ne (Get-ManagedProcess $Service)) { throw 'Managed process is already running.' }
    $info = [Diagnostics.ProcessStartInfo]::new()
    $info.FileName = $Service.Executable
    $info.WorkingDirectory = $Service.Directory
    $info.Arguments = ($Service.Arguments | ForEach-Object {
        if ($_ -match '["\r\n\x00]|\\$') { throw 'Unsupported process argument.' }
        '"' + $_ + '"'
    }) -join ' '
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    foreach ($entry in $Service.Environment.GetEnumerator()) { $info.EnvironmentVariables[$entry.Key] = $entry.Value }
    $process = [Diagnostics.Process]::Start($info)
    $Service.Process = $process
    # Drain pipes without retaining output. Child output can contain private paths or provider data.
    $process.BeginOutputReadLine()
    $process.BeginErrorReadLine()
}

function Stop-ManagedProcess($Service) {
    $process = Get-ManagedProcess $Service
    if ($null -eq $process) { return }
    try { $process.Kill() }
    catch [InvalidOperationException] { if (!$process.HasExited) { throw } }
    if (!$process.WaitForExit(5000)) { throw 'Managed process did not exit.' }
    $process.Dispose()
    $Service.Process = $null
}

function Set-ServiceAction($Service, $Log, [string]$Action) {
    if ($Action -ne $Service.LastAction) { Write-SupervisorLog $Log "$($Service.Name) $Action" }
    $Service.LastAction = $Action
}

function Update-ManagedService($Service, $Log, [double]$Now, [string]$Health, [bool]$CanRepair,
    [scriptblock]$StartBlocked, [int]$Threshold = 3, [int]$GraceSeconds = 45) {
    if ($Health -ne $Service.LastHealth) { Write-SupervisorLog $Log "$($Service.Name) health=$Health" }
    $Service.LastHealth = $Health
    if ($Health -in @('healthy', 'protected', 'model-missing')) {
        $Service.Failures = 0
        $Service.HealthyChecks++
        if ($Service.HealthyChecks -ge 3) { $Service.Attempts = 0; $Service.NextAttempt = 0.0 }
        $Service.LastAction = ''
        return
    }
    $Service.HealthyChecks = 0
    if (!$CanRepair) { $Service.Failures = 0; return }
    if ($Now -lt $Service.GraceUntil) { return }
    $Service.Failures++
    if ($Service.Failures -lt $Threshold) { return }
    if ($Service.Attempts -ge 5) { Set-ServiceAction $Service $Log 'restart-budget-exhausted'; return }
    if ($Now -lt $Service.NextAttempt) { Set-ServiceAction $Service $Log 'restart-backoff'; return }

    $owned = Get-ManagedProcess $Service
    if ($null -eq $owned) {
        try { $blocked = & $StartBlocked }
        catch { Set-ServiceAction $Service $Log 'ownership-check-failed'; return }
        if ($blocked) { Set-ServiceAction $Service $Log 'existing-unmanaged-instance'; return }
    }

    $Service.Attempts++
    $Service.Failures = 0
    $Service.NextAttempt = $Now + [Math]::Min(900, 30 * [Math]::Pow(2, $Service.Attempts - 1))
    Write-SupervisorLog $Log "$($Service.Name) recovery-attempt=$($Service.Attempts)"
    try {
        if ($null -ne $owned) { Stop-ManagedProcess $Service }
        if (& $StartBlocked) { Set-ServiceAction $Service $Log 'existing-unmanaged-instance'; return }
        Start-ManagedProcess $Service
        $Service.GraceUntil = $Now + $GraceSeconds
        Set-ServiceAction $Service $Log 'managed-process-started'
    } catch {
        Set-ServiceAction $Service $Log 'recovery-failed'
    }
}

function Test-PortInUse([int]$Port) {
    foreach ($listener in [Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()) {
        if ($listener.Port -eq $Port) { return $true }
    }
    return $false
}

function Get-LoopbackListenerOwner([int]$Port) {
    try {
        $row = & "$env:SystemRoot\System32\netstat.exe" -ano -p tcp | Select-String "^\s*TCP\s+127\.0\.0\.1:$Port\s+0\.0\.0\.0:0\s+\S+\s+(\d+)\s*$" | Select-Object -First 1
        if ($row) { return [int]$row.Matches[0].Groups[1].Value }
    } catch { return 0 }
    return 0
}
