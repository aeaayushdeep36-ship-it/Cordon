# Deploy the pushed HEAD commit to both Render services and wait for each.
# Render pulls this public repo by URL without a GitHub webhook, so pushes do
# not deploy on their own. Requires the Render CLI, logged in (`render login`).
#
#   .\scripts\deploy_render.ps1            # deploy HEAD (must already be pushed)
#   .\scripts\deploy_render.ps1 -Commit abc1234

param(
    [string]$Commit = (git rev-parse HEAD),
    [string]$Render = "$HOME\.local\render-cli\render.exe"
)

$ErrorActionPreference = "Stop"
$env:RENDER_CLI_DISABLE_ANALYTICS = "1"

$services = [ordered]@{
    "cordon-backend" = "srv-dcjf07l9el5s739dehvg"
    "cordon-web"     = "srv-dcjf0qifngtc73dj89cg"
}

git fetch -q origin
$branches = git branch -r --contains $Commit
if (-not $branches) { throw "Commit $Commit is not on any pushed branch. Push first." }

foreach ($name in $services.Keys) {
    Write-Host "Deploying $name @ $($Commit.Substring(0, 7))..."
    & $Render deploys create $services[$name] --commit $Commit --wait -o text --confirm
    if ($LASTEXITCODE -ne 0) { throw "$name deploy failed" }
}

$status = Invoke-RestMethod "https://cordon-backend-u5l4.onrender.com/api/status"
Write-Host "Backend reports git_sha $($status.git_sha)"
