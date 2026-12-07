<#
.SYNOPSIS
    Attach, detach, or check a temporary external IPv4 address on a GCP VM
    (used for pulling IPv4-only container images like ghcr.io without keeping
    Cloud NAT or a paid IPv4 attached 24/7).

.EXAMPLE
    .\scripts\gcp_ipv4_toggle.ps1 -Action attach
    .\scripts\gcp_ipv4_toggle.ps1 -Action detach
    .\scripts\gcp_ipv4_toggle.ps1 -Action status
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true, Position = 0)]
    [ValidateSet("attach", "detach", "status")]
    [string]$Action,

    [string]$Project = "sauvetageteam-production",
    [string]$Zone = "us-east1-b",
    [string]$Instance = "sauvetage-us-east1",
    [string]$NetworkInterface = "nic0",
    [string]$AccessConfigName = "External NAT"
)

$ErrorActionPreference = "Stop"

function Resolve-Gcloud {
    $cmd = Get-Command gcloud -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }

    $fallback = Join-Path $env:LOCALAPPDATA "Google\Cloud SDK\google-cloud-sdk\bin\gcloud.cmd"
    if (Test-Path $fallback) { return $fallback }

    throw "Could not find gcloud on PATH or at '$fallback'."
}

$gcloud = Resolve-Gcloud

function Get-ExternalIpv4 {
    $ip = & $gcloud compute instances describe $Instance `
        --project=$Project `
        --zone=$Zone `
        --format="value(networkInterfaces[0].accessConfigs[0].natIP)"
    if ($LASTEXITCODE -ne 0) {
        throw "Failed to describe instance '$Instance'."
    }
    return ($ip | Out-String).Trim()
}

switch ($Action) {
    "status" {
        $ip = Get-ExternalIpv4
        if ($ip) {
            Write-Host "External IPv4 is ATTACHED: $ip" -ForegroundColor Yellow
        } else {
            Write-Host "External IPv4 is DETACHED (no IPv4 billing)." -ForegroundColor Green
        }
    }
    "attach" {
        $existing = Get-ExternalIpv4
        if ($existing) {
            Write-Host "External IPv4 is already attached: $existing" -ForegroundColor Yellow
            exit 0
        }

        Write-Host "Attaching ephemeral external IPv4 to $Instance ($Zone)..."
        & $gcloud compute instances add-access-config $Instance `
            --project=$Project `
            --zone=$Zone `
            --network-interface=$NetworkInterface `
            --access-config-name=$AccessConfigName
        if ($LASTEXITCODE -ne 0) {
            throw "Failed to attach external IPv4."
        }

        $ip = Get-ExternalIpv4
        Write-Host "Attached external IPv4: $ip" -ForegroundColor Green
        Write-Host "Remember to run '.\scripts\gcp_ipv4_toggle.ps1 detach' when your update is done." -ForegroundColor Cyan
    }
    "detach" {
        $existing = Get-ExternalIpv4
        if (-not $existing) {
            Write-Host "External IPv4 is already detached." -ForegroundColor Green
            exit 0
        }

        Write-Host "Detaching external IPv4 ($existing) from $Instance ($Zone)..."
        & $gcloud compute instances delete-access-config $Instance `
            --project=$Project `
            --zone=$Zone `
            --network-interface=$NetworkInterface `
            --access-config-name=$AccessConfigName
        if ($LASTEXITCODE -ne 0) {
            throw "Failed to detach external IPv4."
        }

        Write-Host "Detached external IPv4. Back to IPv6-only (`$0/month)." -ForegroundColor Green
    }
}
