# Step 9 (code part): OSV-Scanner, SonarQube, CodeQL alerts and count-tools for every build in builds.csv.
# Run it for ALL builds on ONE day (3.1.2), AFTER the response-time session of that day has finished
# (the computer must be idle during response-time; Docker scans are heavy).
# Before starting:
#   1. Fill the repo column of builds.csv, e.g. Shivam-0128/habit-lovable-1
#   2. CodeQL default setup is enabled in every repo and every analysis has finished
#   3. Docker Desktop is running, and:   docker start sonarqube
#   4. In this PowerShell window:        $env:SONAR_TOKEN = "your SonarQube token"
# Then from the package folder:
#   powershell -ExecutionPolicy Bypass -File .\run-step9.ps1
# Changed for v1.2.0: the SonarQube query also asks for ncloc (lines of code).
param([string]$List = "builds.csv")

if (-not $env:SONAR_TOKEN) { Write-Host "Set the token first:  `$env:SONAR_TOKEN = `"...`""; exit 1 }
$log = "step9_log.txt"
$builds = Import-Csv $List
foreach ($b in $builds) {
    if (-not $b.Repo) { Write-Host ("No repo for " + $b.Build + " in builds.csv. Skipped."); continue }
    $res = Join-Path (Get-Location) ("results\" + $b.Build)
    $repoDir = Join-Path (Get-Location) ("repos\" + $b.Build)
    if (-not (Test-Path $res)) { New-Item -ItemType Directory -Path $res | Out-Null }
    if (-not (Test-Path $repoDir)) { git clone ("https://github.com/" + $b.Repo + ".git") $repoDir }
    Write-Host ""
    Write-Host ("=== " + $b.Build + "   started " + (Get-Date).ToString("HH:mm:ss") + " ===")

    Write-Host "OSV-Scanner..."
    docker run --rm -v "${repoDir}:/src" ghcr.io/google/osv-scanner:latest scan source -r /src --format json | Set-Content -Encoding utf8 (Join-Path $res "osv.json")

    Write-Host "SonarQube scan..."
    docker run --rm -e SONAR_HOST_URL="http://host.docker.internal:9000" -e SONAR_TOKEN="$env:SONAR_TOKEN" -v "${repoDir}:/usr/src" sonarsource/sonar-scanner-cli ("-Dsonar.projectKey=" + $b.Build)
    Start-Sleep -Seconds 60
    curl.exe -s -u ($env:SONAR_TOKEN + ":") ("http://localhost:9000/api/measures/component?component=" + $b.Build + "&metricKeys=cognitive_complexity,functions,ncloc") -o (Join-Path $res "sonar.json")

    Write-Host "CodeQL alerts..."
    gh api ("repos/" + $b.Repo + "/code-scanning/alerts?per_page=100") --paginate | Set-Content -Encoding utf8 (Join-Path $res "codeql_alerts.json")

    Write-Host "Counting..."
    node count-tools.mjs --build $b.Build --zap (Join-Path $res "zap.json") --osv (Join-Path $res "osv.json") --codeql-alerts (Join-Path $res "codeql_alerts.json") --sonar (Join-Path $res "sonar.json")
    Add-Content $log ($b.Build + "  " + (Get-Date).ToString("yyyy-MM-dd HH:mm:ss") + "  exit " + $LASTEXITCODE)
}
Write-Host ""
Write-Host "Step 9 finished. Each build: results\<build>\tools_result.json   Log: step9_log.txt"
