Add-Type -AssemblyName System.Net.Http

function Read-RemoteJurySettings([string]$ReleaseDirectory, [string]$Origin) {
    if ($Origin -cnotmatch '\Ahttps://[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.(?:ngrok-free\.(?:app|dev)|ngrok\.app)\z') {
        throw 'Specify the exact assigned ngrok HTTPS origin without a trailing slash.'
    }
    $directory = (Resolve-Path -LiteralPath $ReleaseDirectory -ErrorAction Stop).Path
    $paths = @{
        Directory = $directory
        Database = (Join-Path $directory '.runtime\remote-jury.sqlite')
        Policy = (Join-Path $directory '.runtime\remote-jury-ngrok-policy.json')
        Overlay = (Join-Path $directory '.runtime\remote-jury-ngrok-agent.json')
        Next = (Join-Path $directory 'node_modules\next\dist\bin\next')
    }
    if ((Test-Path -LiteralPath (Join-Path $directory '.git')) -or
        !(Test-Path -LiteralPath (Join-Path $directory '.next\BUILD_ID') -PathType Leaf)) {
        throw 'Select the separate, already-built remote jury release directory.'
    }
    foreach ($required in @('Database', 'Policy', 'Overlay', 'Next')) {
        if (!(Test-Path -LiteralPath $paths[$required] -PathType Leaf)) { throw "Missing existing release file: $required." }
    }

    $hostname = ([Uri]$Origin).Host
    try {
        $policy = Get-Content -Raw -LiteralPath $paths.Policy | ConvertFrom-Json
        $overlay = Get-Content -Raw -LiteralPath $paths.Overlay | ConvertFrom-Json
        $proof = $policy.on_http_request[1].actions[1].config.headers.'x-shiftlens-ingress'
        if ($proof -cnotmatch '\A[0-9a-f]{64}\z') { throw 'Invalid proof format.' }
        $expected = [ordered]@{
            on_http_request = @(
                [ordered]@{
                    expressions = @("req.url.scheme != 'https' || req.url.host != '$hostname'")
                    actions = @([ordered]@{ type = 'custom-response'; config = [ordered]@{ status_code = 403; body = 'Forbidden' } })
                }
                [ordered]@{ actions = @(
                    [ordered]@{ type = 'remove-headers'; config = [ordered]@{ headers = @('x-shiftlens-ingress', 'forwarded', 'x-forwarded-host', 'x-forwarded-proto', 'x-forwarded-port') } }
                    [ordered]@{ type = 'add-headers'; config = [ordered]@{ headers = [ordered]@{
                        host = $hostname; 'x-forwarded-host' = $hostname; 'x-forwarded-proto' = 'https'; 'x-forwarded-port' = '443'; 'x-shiftlens-ingress' = $proof
                    } } }
                ) }
            )
            on_http_response = @([ordered]@{ actions = @([ordered]@{ type = 'remove-headers'; config = [ordered]@{ headers = @('x-shiftlens-ingress') } }) })
        }
        $expectedOverlay = [ordered]@{ version = 3; agent = [ordered]@{ web_addr = 'false' } }
        if ((ConvertTo-Json -InputObject $policy -Compress -Depth 20) -cne (ConvertTo-Json -InputObject $expected -Compress -Depth 20) -or
            (ConvertTo-Json -InputObject $overlay -Compress -Depth 20) -cne (ConvertTo-Json -InputObject $expectedOverlay -Compress -Depth 20)) {
            throw 'Configuration mismatch.'
        }
    } catch { throw 'Existing ngrok policy/overlay does not match the reviewed Phase 9 profile and origin.' }
    $paths.Hostname = $hostname
    $paths.Proof = $proof
    $paths.PolicyHash = (Get-FileHash -LiteralPath $paths.Policy -Algorithm SHA256).Hash
    $paths.OverlayHash = (Get-FileHash -LiteralPath $paths.Overlay -Algorithm SHA256).Hash
    return $paths
}

function Test-RemoteJuryProfile($Settings) {
    try {
        return (Test-Path -LiteralPath $Settings.Database -PathType Leaf) -and
            (Get-FileHash -LiteralPath $Settings.Policy -Algorithm SHA256 -ErrorAction Stop).Hash -ceq $Settings.PolicyHash -and
            (Get-FileHash -LiteralPath $Settings.Overlay -Algorithm SHA256 -ErrorAction Stop).Hash -ceq $Settings.OverlayHash
    } catch { return $false }
}

function New-SupervisorHttpClient([int]$TimeoutSeconds = 5) {
    $handler = [Net.Http.HttpClientHandler]::new()
    $handler.AllowAutoRedirect = $false
    $handler.UseProxy = $false
    $handler.UseCookies = $false
    $client = [Net.Http.HttpClient]::new($handler)
    $client.Timeout = [TimeSpan]::FromSeconds($TimeoutSeconds)
    $client.MaxResponseContentBufferSize = 1048576
    return $client
}

function Invoke-SupervisorProbe($Client, [string]$Uri, [hashtable]$Headers = @{}) {
    $request = [Net.Http.HttpRequestMessage]::new([Net.Http.HttpMethod]::Get, $Uri)
    $response = $null
    try {
        foreach ($header in $Headers.GetEnumerator()) { $null = $request.Headers.TryAddWithoutValidation($header.Key, $header.Value) }
        $response = $Client.SendAsync($request).GetAwaiter().GetResult()
        return @{
            Status = [int]$response.StatusCode
            Body = $response.Content.ReadAsStringAsync().GetAwaiter().GetResult()
            Hsts = $response.Headers.Contains('Strict-Transport-Security')
            Csp = $response.Headers.Contains('Content-Security-Policy')
        }
    } catch {
        return @{ Status = 0; Body = ''; Hsts = $false; Csp = $false }
    } finally {
        if ($null -ne $response) { $response.Dispose() }
        $request.Dispose()
    }
}

function Get-NextHealth($Client, [int]$Port, $Settings, $Service) {
    $address = "http://127.0.0.1:$Port"
    $probe = Invoke-SupervisorProbe $Client "$address/api/monitoring?session=1"
    if ($probe.Status -ne 403 -or !$probe.Csp -or $probe.Body -cnotmatch '"error"\s*:\s*"forbidden"') { return 'failed' }

    # Send the ingress proof only to a loopback socket owned by the exact process we started.
    $owned = Get-ManagedProcess $Service
    if ($null -eq $owned) { return 'protected' }
    if ((Get-LoopbackListenerOwner $Port) -ne $owned.Id -or $owned.HasExited) { return 'failed' }
    $login = Invoke-SupervisorProbe $Client "$address/login" @{
        Host = $Settings.Hostname; 'X-Forwarded-Proto' = 'https'; 'X-ShiftLens-Ingress' = $Settings.Proof
    }
    if ($login.Status -eq 200 -and $login.Hsts -and $login.Body -match 'id="login-name"') { return 'healthy' }
    return 'failed'
}

function Get-OllamaHealth($Client, [int]$Port, [string]$Model) {
    $probe = Invoke-SupervisorProbe $Client "http://127.0.0.1:$Port/api/tags"
    if ($probe.Status -ne 200) { return 'failed' }
    try {
        $body = $probe.Body | ConvertFrom-Json
        if ($null -eq $body.models) { return 'failed' }
        foreach ($entry in $body.models) {
            if ($entry.name -ceq $Model) { return 'healthy' }
        }
        return 'model-missing'
    } catch { return 'failed' }
}

function Get-TunnelHealth($Client, [string]$Origin) {
    $result = Invoke-SupervisorProbe $Client "$Origin/api/monitoring?session=1" @{ 'ngrok-skip-browser-warning' = 'shiftlens-supervisor' }
    if ($result.Status -eq 401 -and $result.Hsts -and $result.Csp -and $result.Body -cmatch '"error"\s*:\s*"unauthorized"') { return 'healthy' }
    return 'failed'
}
