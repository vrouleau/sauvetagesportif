<#
.SYNOPSIS
    Open an SSH session (or run a remote command) on the GCP VM via IAP tunnel,
    so it works without an external IPv4 address or public SSH firewall rule.

.EXAMPLE
    .\scripts\gcp_ssh.ps1
    .\scripts\gcp_ssh.ps1 -Command "sudo podman ps --pod"
    .\scripts\gcp_ssh.ps1 -User vincentrouleau
#>
[CmdletBinding()]
param(
    [Parameter(Position = 0)]
    [string]$Command,

    [string]$User = "vince",
    [string]$Project = "sauvetageteam-production",
    [string]$Zone = "us-east1-b",
    [string]$Instance = "sauvetage-us-east1"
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
$target = if ($User) { "$User@$Instance" } else { $Instance }

$args = @(
    "compute", "ssh", $target,
    "--project=$Project",
    "--zone=$Zone",
    "--tunnel-through-iap"
)

if ($Command) {
    $args += "--command=$Command"
}

& $gcloud @args
exit $LASTEXITCODE
