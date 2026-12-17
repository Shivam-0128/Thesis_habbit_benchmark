# Step 8: ZAP baseline scan of every published address in builds.csv, one after another.
# Start Docker Desktop first, then from the package folder:
#   powershell -ExecutionPolicy Bypass -File .\run-step8.ps1
param([string]$List = "builds.csv")

$log = "step8_log.txt"
$builds = Import-Csv $List
$lastPlatform = ""
foreach ($b in $builds) {
    $platform = ($b.Build -split "_")[0]
    if ($platform -ne $lastPlatform) {
        Write-Host ""
        Read-Host ("Open the status page of " + $platform + " and take a screenshot. If it shows NO incident, press Enter to start " + $platform)
        $lastPlatform = $platform
    }
    $dir = Join-Path (Get-Location) ("results\" + $b.Build)
    if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Path $dir | Out-Null }
    $start = Get-Date
    Write-Host ""
    Write-Host ("=== ZAP " + $b.Build + "   started " + $start.ToString("HH:mm:ss") + " ===")
    docker run --rm -v "${dir}:/zap/wrk:rw" ghcr.io/zaproxy/zaproxy:stable zap-baseline.py -t $b.Url -J zap.json -I
    if (Test-Path (Join-Path $dir "zap.json")) {
        Add-Content $log ($b.Build + "  start " + $start.ToString("yyyy-MM-dd HH:mm:ss") + "  end " + (Get-Date).ToString("HH:mm:ss") + "  zap.json written")
    } else {
        Write-Host ("No zap.json for " + $b.Build + ". Run this build again later.")
        Add-Content $log ($b.Build + "  NO zap.json - run again later")
    }
}
Write-Host ""
Write-Host "Step 8 finished. Log: step8_log.txt"
