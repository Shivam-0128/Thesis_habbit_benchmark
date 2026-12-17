# run-checks.ps1: checks the instrument on the local test app before any published app is measured.
# No published app and no internet connection to the platforms is needed. Takes 30-60 minutes.
# Run from the package folder:
#   powershell -ExecutionPolicy Bypass -File .\run-checks.ps1
# The console output is also saved in checks_log.txt. Send the two CSV files (paths printed at the end) for checking.
node habit-tests.mjs timing-check --tz UTC 2>&1 | Tee-Object -FilePath checks_log.txt
node habit-tests.mjs test-check --tz UTC 2>&1 | Tee-Object -FilePath checks_log.txt -Append
Write-Host ""
Write-Host "Checks finished. Log: checks_log.txt"
