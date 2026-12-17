# fill-member-a.ps1: after step 7, copies member A of each build (the member who owns "Read 20 pages")
# from results\<build>\result.json into the member_a_email and member_a_display_name columns of builds.csv.
# The member_a_password column stays empty (= the fixed test password of the script).
# Run from the package folder:
#   powershell -ExecutionPolicy Bypass -File .\fill-member-a.ps1
param([string]$List = "builds.csv")

Copy-Item $List ($List + ".bak") -Force
$rows = Import-Csv $List
$problems = @()
foreach ($r in $rows) {
    $f = "results\" + $r.build + "\result.json"
    if (-not (Test-Path $f)) { $problems += ($r.build + ": no " + $f + " (run step 7 for this build)"); continue }
    $res = Get-Content $f -Raw -Encoding UTF8 | ConvertFrom-Json
    $r.member_a_email = $res.members.A.email
    $r.member_a_display_name = $res.members.A.displayName
    $tc4 = $res.testCases | Where-Object { $_.id -eq 4 }
    if (-not $tc4.passed) { $problems += ($r.build + ": test case 4 did not pass, so member A may not own a shared ""Read 20 pages""") }
    Write-Host ($r.build + "  " + $r.member_a_email + "  " + $r.member_a_display_name)
}
$rows | Export-Csv $List -NoTypeInformation -Encoding UTF8
Write-Host ""
if ($problems.Count) { Write-Host "Check these builds:"; $problems | ForEach-Object { Write-Host ("  " + $_) } }
Write-Host ("Written to " + $List + " (the old version is " + $List + ".bak)")
