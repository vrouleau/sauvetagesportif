---
name: gcp-ipv6-deploy
description: >-
  Use this skill when adapting a new Google Cloud Compute Engine VM (Debian) to
  a static external IPv6 address (no external IPv4), setting up Cloud NAT for
  outbound IPv4 (ghcr.io), opening IPv6 firewall rules, and deploying the
  Sauvetage Sportif Podman pod with podman_restartmeet.sh and a systemd user
  startup service.
---

# Deploy Sauvetage Sportif on a Google Cloud IPv6-Only VM

Runbook for converting a fresh GCP Debian VM (`e2-micro`, `default` VPC) to a
static external IPv6 address with Cloud NAT, rootless Podman on port `80`,
`podman_restartmeet.sh`, and a `systemd --user` startup service.

For the full human-readable guide, see
[docs/DEPLOYMENT_GCP_IPV6.md](../../../docs/DEPLOYMENT_GCP_IPV6.md).

## Prerequisites & Windows Notes

- On Windows PowerShell, `gcloud` may not be on `PATH`; check:
  `"$env:LOCALAPPDATA\Google\Cloud SDK\google-cloud-sdk\bin\gcloud.cmd"`.
- `gcloud.cmd` is a batch wrapper: avoid unescaped `|` or nested quotes inside
  `--command="..."` when running `gcloud compute ssh`.
- Windows `pscp.exe` (used by `gcloud compute scp`) does **not** expand `~/` on
  the remote side — always pass an explicit path like `/home/<user>/`.
- Always confirm before switching the `default` VPC from auto-mode to custom
  mode (irreversible, though existing subnets and firewall rules are kept).

## Step 1: Inspect Project, VM, and VPC

```powershell
$GCLOUD = "$env:LOCALAPPDATA\Google\Cloud SDK\google-cloud-sdk\bin\gcloud.cmd"
& $GCLOUD compute instances list --project=<PROJECT_ID> --filter="name=<INSTANCE>" --format=yaml
& $GCLOUD compute networks describe default --project=<PROJECT_ID> --format="value(autoCreateSubnetworks)"
& $GCLOUD compute networks subnets describe default --region=<REGION> --project=<PROJECT_ID> --format="value(stackType,ipv6AccessType)"
```

## Step 2: Enable IPv6 on VPC & Subnet

1. If `autoCreateSubnetworks` is `True`, switch `default` VPC to custom mode:
   ```powershell
   & $GCLOUD compute networks update default --project=<PROJECT_ID> --switch-to-custom-subnet-mode --quiet
   ```
2. Enable dual-stack + external IPv6 on the regional subnet:
   ```powershell
   & $GCLOUD compute networks subnets update default --project=<PROJECT_ID> --region=<REGION> --stack-type=IPV4_IPV6 --ipv6-access-type=EXTERNAL
   ```

## Step 3: Reserve & Attach Static External IPv6 (Remove External IPv4)

1. Reserve a static `/96` external IPv6 address for the VM:
   ```powershell
   & $GCLOUD compute addresses create <INSTANCE>-ipv6 --project=<PROJECT_ID> --region=<REGION> --subnet=default --ip-version=IPV6 --endpoint-type=VM --format=yaml
   ```
   Record the returned `address` (e.g. `2600:1900:40e0:2fd::`).
2. Attach it to `nic0` (**must** include `--ipv6-network-tier=PREMIUM`, or GCP
   will silently allocate a different ephemeral IPv6):
   ```powershell
   & $GCLOUD compute instances network-interfaces update <INSTANCE> --project=<PROJECT_ID> --zone=<ZONE> --network-interface=nic0 --stack-type=IPV4_IPV6 --ipv6-network-tier=PREMIUM --external-ipv6-address=<IPV6_ADDR> --external-ipv6-prefix-length=96
   ```
   *Gotcha:* If the NIC is already `IPV4_IPV6` with an ephemeral IPv6, GCP
   rejects updating `ipv6AccessConfigs` in place. Reset to `--stack-type=IPV4_ONLY`
   first, then re-run the command above.
3. Remove the external IPv4 access config (`External NAT`):
   ```powershell
   & $GCLOUD compute instances delete-access-config <INSTANCE> --project=<PROJECT_ID> --zone=<ZONE> --access-config-name="External NAT"
   ```
4. **Verify** `status: IN_USE` on the reservation:
   ```powershell
   & $GCLOUD compute addresses describe <INSTANCE>-ipv6 --project=<PROJECT_ID> --region=<REGION> --format="yaml(address,prefixLength,status,users)"
   ```

## Step 4: Cloud NAT (Outbound IPv4) & IPv6 Firewall

`ghcr.io` is IPv4-only, so an external-IPv6-only VM needs Cloud NAT to pull
container images and reach IPv4 APIs.

```powershell
# Cloud Router + Cloud NAT
& $GCLOUD compute routers create nat-router --project=<PROJECT_ID> --network=default --region=<REGION>
& $GCLOUD compute routers nats create nat-config --project=<PROJECT_ID> --router=nat-router --region=<REGION> --auto-allocate-nat-external-ips --nat-all-subnet-ip-ranges

# Tag VM + open IPv6 port 80
& $GCLOUD compute instances add-tags <INSTANCE> --project=<PROJECT_ID> --zone=<ZONE> --tags=sauvetage-sportif
& $GCLOUD compute firewall-rules create allow-sauvetage-sportif-80-ipv6 --project=<PROJECT_ID> --network=default --direction=INGRESS --action=ALLOW --rules=tcp:80 --source-ranges="::/0" --target-tags=sauvetage-sportif
```

## Step 5: Configure Rootless Podman on the Debian VM

Ensure the VM is running, then SSH via IAP (`--tunnel-through-iap` works without
an external IPv4 or IPv6 SSH rule):

```powershell
& $GCLOUD compute ssh <INSTANCE> --project=<PROJECT_ID> --zone=<ZONE> --tunnel-through-iap --command="which podman || (sudo apt-get update && sudo apt-get install -y podman); echo 'net.ipv4.ip_unprivileged_port_start=80' | sudo tee /etc/sysctl.d/99-rootless-ports.conf && sudo /usr/sbin/sysctl -w net.ipv4.ip_unprivileged_port_start=80 && sudo loginctl enable-linger $USER && loginctl show-user $USER -p Linger"
```

*(Note: verify the SSH username with `whoami` first if using `$USER` inside
double quotes on PowerShell — substitute the literal Linux username.)*

## Step 6: Upload Script, Configure `.env` & IPv6 Nginx, and Deploy

1. Upload `scripts/podman_restartmeet.sh` and `packages/team-app/.env_template`:
   ```powershell
   & $GCLOUD compute scp "scripts/podman_restartmeet.sh" "packages/team-app/.env_template" <INSTANCE>:/home/<USER>/ --project=<PROJECT_ID> --zone=<ZONE> --tunnel-through-iap
   ```
2. Create `/home/<USER>/.env` before starting (or update it right after):
   - **`SECRET_KEY` MUST NOT be `change-me-to-a-random-string`** or the backend
     will crash-loop (`RuntimeError: SECRET_KEY must be changed from the default value`).
   - Set `APP_BASE_URL=https://<domain>`, `TRUST_PROXY_HEADERS=true` (behind nginx/Cloudflare), Resend, and Turnstile keys.
   - Optionally set `ADMIN_PASSWORD` (12+ chars) for **first-boot seeding only** — once hashed into `bsglobal["admin_password_hash"]`, the DB always wins and `ADMIN_PASSWORD` is ignored on restarts (remove it afterward, or omit to use the one-time setup token printed to backend logs).
   - *Note:* Restoring a SQLite backup via Admin → Restore DB preserves the current admin password, passkeys, recovery codes, and active sessions.
3. Strip CRLF (`sed -i 's/\r$//' ~/podman_restartmeet.sh && chmod +x ~/podman_restartmeet.sh`)
   and run `cd ~ && bash podman_restartmeet.sh`.
4. **IPv6 nginx check:** Inspect `/etc/nginx/conf.d/default.conf` inside
   `ubuntu_frontend_1`. If it only has `listen 80;` (without `listen [::]:80;`),
   IPv6 requests via Podman's `pasta` will reset (`Connection reset by peer`).
   Export it to `/home/<USER>/nginx-default.conf`, add `listen [::]:80;`, mount
   `-v /home/<USER>/nginx-default.conf:/etc/nginx/conf.d/default.conf:ro,Z` on
   `ubuntu_frontend_1` in `~/podman_restartmeet.sh`, and re-run the script.

## Step 7: Verify systemd User Startup Service (Quadlets)

`podman_restartmeet.sh` writes Podman **Quadlet** units to
`~/.config/containers/systemd/` (`sauvetage-pod.pod`,
`ubuntu_backend_1.container`, `ubuntu_frontend_1.container`), removes any legacy
`podman generate systemd` files, runs `systemctl --user daemon-reload`, and
starts `sauvetage-pod-pod.service`.

Whenever `.env` or `podman_restartmeet.sh` changes, simply re-run
`cd ~ && bash podman_restartmeet.sh`.

## Step 8: Verification Checklist

Run on the VM via IAP SSH:

- `podman ps --pod` -> `sauvetage-pod`, `ubuntu_backend_1`, `ubuntu_frontend_1` all `Up` (not crash-looping).
- `curl -sI http://[<IPV6_ADDR>]:80/` -> `HTTP/1.1 200 OK`.
- `curl -s http://[<IPV6_ADDR>]:80/api/status` -> JSON status payload.
- `systemctl --user is-enabled pod-sauvetage-pod.service` -> `enabled`.
- `loginctl show-user <USER> -p Linger` -> `Linger=yes`.
- In Cloudflare DNS, point a **Proxied (orange cloud)** `AAAA` record (with no
  conflicting `A` record on the same hostname) to `<IPV6_ADDR>` with SSL/TLS
  set to **Flexible**.
