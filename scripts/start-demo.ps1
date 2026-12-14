$ErrorActionPreference = 'Stop'

$repositoryRoot = Resolve-Path (Join-Path $PSScriptRoot '..')
Push-Location $repositoryRoot

try {
    if (-not (Test-Path '.env')) {
        Copy-Item '.env.example' '.env'
        throw 'Created .env. Set real CDSE_CLIENT_ID and CDSE_CLIENT_SECRET values, then run this script again.'
    }

    $settings = @{}
    Get-Content '.env' | ForEach-Object {
        if ($_ -match '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$' -and -not $_.TrimStart().StartsWith('#')) {
            $value = $matches[2]
            if ($value.Length -ge 2 -and $value[0] -eq '"' -and $value[$value.Length - 1] -eq '"') {
                $value = $value.Substring(1, $value.Length - 2)
            }
            $settings[$matches[1]] = $value
        }
    }

    foreach ($name in @('CDSE_CLIENT_ID', 'CDSE_CLIENT_SECRET')) {
        if ([string]::IsNullOrWhiteSpace($settings[$name]) -or
            $settings[$name].StartsWith('change-me', [StringComparison]::OrdinalIgnoreCase)) {
            throw "Set a valid $name in .env before starting the live demo."
        }
    }

    docker compose config -q
    if ($LASTEXITCODE -ne 0) { throw 'Docker Compose configuration is invalid.' }

    docker compose run --build --rm demo-seed
    if ($LASTEXITCODE -ne 0) { throw 'Could not load Sokuluk demo data or enqueue NDVI jobs.' }

    docker compose up -d --build
    if ($LASTEXITCODE -ne 0) { throw 'Could not start the CAGO services.' }

    $database = $settings['POSTGRES_DB']
    if ([string]::IsNullOrWhiteSpace($database)) { $database = 'cago' }

    $seasonYear = (Get-Date).Year
    if ((Get-Date).Month -lt 11) { $seasonYear-- }
    $batchId = "sokuluk-ndvi-$seasonYear"
    $query = "SELECT count(*) FILTER (WHERE status IN ('queued','running')), count(*) FILTER (WHERE status='failed'), count(*) FILTER (WHERE status='succeeded'), count(*) FROM platform.job WHERE params->>'demo_batch' = '$batchId'"
    $deadline = (Get-Date).AddMinutes(45)
    $previousProgress = ''

    while ((Get-Date) -lt $deadline) {
        $progress = docker compose exec -T -u postgres postgres psql -U postgres -d $database -At -F '|' -c $query
        if ($LASTEXITCODE -ne 0) { throw 'Could not read NDVI job progress from PostgreSQL.' }

        $parts = (($progress -join '').Trim() -split '\|')
        if ($parts.Length -ne 4) { throw "Unexpected NDVI progress response: $progress" }
        $running = [int]$parts[0]
        $failed = [int]$parts[1]
        $succeeded = [int]$parts[2]
        $total = [int]$parts[3]
        $currentProgress = "$succeeded succeeded, $running running, $failed failed"

        if ($currentProgress -ne $previousProgress) {
            Write-Host "NDVI progress: $currentProgress"
            $previousProgress = $currentProgress
        }

        if ($total -eq 50 -and $running -eq 0) {
            if ($failed -gt 0 -or $succeeded -ne 50) {
                throw "$failed of 50 NDVI jobs failed. Inspect the worker with: docker compose logs worker"
            }
            Write-Host 'Live demo is ready: http://localhost:8080'
            Write-Host 'Sign in with BOOTSTRAP_ADMIN_LOGIN and BOOTSTRAP_ADMIN_PASSWORD from .env.'
            return
        }

        Start-Sleep -Seconds 10
    }

    throw "Timed out waiting for the $batchId NDVI jobs. Inspect progress with: docker compose ps"
}
finally {
    Pop-Location
}
