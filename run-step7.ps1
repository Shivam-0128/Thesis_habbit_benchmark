# Step 7: runs habit-tests.mjs (18 test cases + axe-core) for every build in builds.csv, one after another.
# It does not change the test script. It only starts it with the same settings for every build.
# Start from the package folder:
#   powershell -ExecutionPolicy Bypass -File .\run-step7.ps1
# Optional:  -EmailDomain yourdomain.com   (only if the dry run showed that example.com is rejected)
#            -List trial.csv               (for the trial builds)
param([string]$List = "builds.csv", [string]$EmailDomain = "")

$log = "step7_log.txt"

function Wait-AwayFromMidnightUtc {
    # A run takes 5-8 min. Do not start one between 23:40 and 00:05 UTC (05:10-05:35 India time).
    while ($true) {
        $u = (Get-Date).ToUniversalTime()
        $m = $u.Hour * 60 + $u.Minute
        if ($m -ge 1420 -or $m -lt 5) {
            Write-Host ("Close to midnight UTC (" + $u.ToString("HH:mm") + " UTC). Waiting 1 minute...")
            Start-Sleep -Seconds 60
        } else { break }
    }
}

function Invoke-Run($b) {
    $runArgs = @("habit-tests.mjs", "--url", $b.Url, "--build", $b.Build, "--tz", "UTC")
    if ($EmailDomain -ne "") { $runArgs += @("--email-domain", $EmailDomain) }
    Wait-AwayFromMidnightUtc
    $start = Get-Date
    Write-Host ""
    Write-Host ("=== " + $b.Build + "   started " + $start.ToString("HH:mm:ss") + " ===")
    & node @runArgs
    $code = $LASTEXITCODE
    Add-Content $log ($b.Build + "  start " + $start.ToString("yyyy-MM-dd HH:mm:ss") + "  end " + (Get-Date).ToString("HH:mm:ss") + "  exit " + $code)
}

$builds = Import-Csv $List
$lastPlatform = ""
foreach ($b in $builds) {
    $platform = ($b.Build -split "_")[0]
    if ($platform -ne $lastPlatform) {
        Write-Host ""
        Read-Host ("Open the status page of " + $platform + " and take a screenshot. If it shows NO incident, press Enter to start " + $platform)
        $lastPlatform = $platform
    }
    Invoke-Run $b
    $resultFile = "results\" + $b.Build + "\result.json"
    if (Test-Path $resultFile) {
        if (Select-String -Path $resultFile -Pattern '"dateChanged": true' -Quiet) {
            Write-Host ("Date changed during the run of " + $b.Build + ". Keeping that run as a record and repeating it with new members.")
            Rename-Item -Path ("results\" + $b.Build) -NewName ($b.Build + "_datechanged_" + (Get-Date -Format "HHmmss"))
            Add-Content $log ($b.Build + "  repeated: date changed")
            Invoke-Run $b
        }
    } else {
        Write-Host ("No result.json for " + $b.Build + ". Write down the error and run this build again later.")
        Add-Content $log ($b.Build + "  NO RESULT - run again later")
    }
}
Write-Host ""
Write-Host "Step 7 finished. Results: results\summary.csv   Log: step7_log.txt"
Write-Host "Next: powershell -ExecutionPolicy Bypass -File .\fill-member-a.ps1"
