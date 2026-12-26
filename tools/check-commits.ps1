# Periksa bahwa setiap commit bisa di-build dan di-test sendiri.
#
# Ini yang membuat history yang dipisah berguna: kalau commit ke-3 tidak bisa
# di-build, memisahnya tidak menambah apa pun.
#
# Pakai: powershell -File tools/check-commits.ps1 -Worktree <dir>

param(
    [Parameter(Mandatory = $true)][string]$Worktree,
    [string]$Base = "origin/main"
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$env:Path = "$env:USERPROFILE\.cargo\bin;$env:Path"

Push-Location $Worktree
try {
    $commits = git log --format="%h %s" "$Base..HEAD" --reverse
    if (-not $commits) { Write-Output "no commits to check"; exit 0 }

    $failed = 0
    foreach ($line in $commits) {
        $sha = ($line -split " ")[0]
        $subject = ($line -split " ", 2)[1]
        Write-Host ""
        Write-Host ("==== " + $sha + " " + $subject)

        git checkout -q $sha 2>&1 | Out-Null

        # Some commits deliberately have no Rust yet; skip the build if so.
        if (-not (Test-Path "Cargo.toml")) {
            Write-Host "   (no rust yet, skipping build)"
            continue
        }

        $build = & cargo build -p codeframe-core --quiet 2>&1
        if ($LASTEXITCODE -ne 0) {
            Write-Host "   BUILD FAILED"
            $build | Select-Object -First 15 | ForEach-Object { Write-Host ("   " + $_) }
            $failed++
            continue
        }
        Write-Host "   build ok"

        $test = & cargo test -p codeframe-core --quiet 2>&1
        if ($LASTEXITCODE -ne 0) {
            Write-Host "   TESTS FAILED"
            $test | Select-String "FAILED|panicked|error" | Select-Object -First 10 |
                ForEach-Object { Write-Host ("   " + $_) }
            $failed++
            continue
        }
        Write-Host "   tests ok"
    }

    Write-Host ""
    if ($failed -gt 0) {
        Write-Host ("COMMITS FAILING: " + $failed)
        exit 1
    }
    Write-Host "ALL COMMITS BUILD AND TEST CLEAN"
} finally {
    Pop-Location
}
