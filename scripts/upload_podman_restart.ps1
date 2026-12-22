param(
    [string]$Project    = "sauvetageteam-production",
    [string]$Zone       = "us-east1-b",
    [string]$Vm         = "sauvetage-us-east1",
    [string]$RemoteUser = "vince"
)

$ErrorActionPreference = "Stop"

$Gcloud = Get-Command gcloud -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source
if (-not $Gcloud) {
    $Gcloud = Join-Path $env:LOCALAPPDATA "Google\Cloud SDK\google-cloud-sdk\bin\gcloud.cmd"
}
if (-not (Test-Path $Gcloud)) {
    throw "gcloud not found at '$Gcloud'. Install the Google Cloud SDK or add it to PATH."
}

$LocalScript = Join-Path $PSScriptRoot "podman_restartmeet.sh"
if (-not (Test-Path $LocalScript)) {
    throw "Script not found: $LocalScript"
}

$RemoteDir = "/home/$RemoteUser/"

Write-Host "Uploading $LocalScript to ${Vm}:$RemoteDir ..."
& $Gcloud compute scp `
    $LocalScript `
    "${Vm}:$RemoteDir" `
    --project=$Project `
    --zone=$Zone `
    --tunnel-through-iap

if ($LASTEXITCODE -ne 0) {
    throw "gcloud compute scp failed with exit code $LASTEXITCODE"
}

Write-Host "Fixing line endings and setting executable bit on $Vm ..."
& $Gcloud compute ssh $Vm `
    --project=$Project `
    --zone=$Zone `
    --tunnel-through-iap `
    --command="sed -i 's/\r$//' ${RemoteDir}podman_restartmeet.sh && chmod +x ${RemoteDir}podman_restartmeet.sh"

if ($LASTEXITCODE -ne 0) {
    throw "gcloud compute ssh failed with exit code $LASTEXITCODE"
}

Write-Host "Done! To redeploy on the VM, run: cd ~ && bash podman_restartmeet.sh"
