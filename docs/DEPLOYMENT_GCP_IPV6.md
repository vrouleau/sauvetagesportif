# Deployment Guide — Google Cloud Free Tier (Static IPv6) + Podman

This guide adapts a fresh Google Cloud Compute Engine VM (Debian 13) to run the
Sauvetage Sportif Team App on a **static external IPv6 address** (no external
IPv4 charge), using **Cloud NAT** for outbound IPv4 (`ghcr.io`, Resend),
**rootless Podman**, `scripts/podman_restartmeet.sh`, and a **systemd user
service** for auto-start on boot.

## Architecture

```text
[Users (IPv4 or IPv6)] → [Cloudflare Proxy / HTTPS (Flexible)]
                              │ (IPv6 :80)
                              ▼
                  [GCP e2-micro VM :80 (Static External IPv6)]
                    └── Podman Pod (sauvetage-pod)
                          ├── ubuntu_frontend_1 (nginx :80 IPv4+IPv6)
                          └── ubuntu_backend_1  (uvicorn :8000 + SQLite)
                              │ (Outbound IPv4 via Cloud NAT)
                              ▼
                     [ghcr.io / Resend API]
```

- **External IPv6 only**: Avoids GCP's external IPv4 hourly charge while
  Cloudflare's orange-cloud proxy still serves both IPv4 and IPv6 users.
- **Cloud NAT**: Lets the VM pull container images from IPv4-only registries
  like `ghcr.io` and call IPv4-only APIs.
- **IAP SSH**: Lets you SSH and SCP from anywhere without opening port `22` to
  the internet or needing local IPv6.

---

## 1. Set Up PowerShell Variable (Windows)

If `gcloud` is not on your `PATH`, point to `gcloud.cmd`:

```powershell
$GCLOUD = "$env:LOCALAPPDATA\Google\Cloud SDK\google-cloud-sdk\bin\gcloud.cmd"
$PROJECT = "sauvetageteam-production"
$REGION  = "northamerica-northeast1"
$ZONE    = "northamerica-northeast1-c"
$VM      = "instance-20261206-150508"
```

---

## 2. Enable IPv6 on the VPC and Subnet

GCP's `default` VPC starts in **auto-mode**, which does not allow IPv6 subnets.
Switching it to **custom mode** is one-way, but keeps all existing subnets and
firewall rules intact.

```powershell
# 1. Switch default VPC to custom subnet mode
& $GCLOUD compute networks update default `
  --project=$PROJECT `
  --switch-to-custom-subnet-mode `
  --quiet

# 2. Enable dual-stack with external IPv6 on the regional subnet
& $GCLOUD compute networks subnets update default `
  --project=$PROJECT `
  --region=$REGION `
  --stack-type=IPV4_IPV6 `
  --ipv6-access-type=EXTERNAL
```

---

## 3. Reserve & Attach a Static External IPv6 (Remove External IPv4)

```powershell
# 1. Reserve a static /96 external IPv6 address
& $GCLOUD compute addresses create "$VM-ipv6" `
  --project=$PROJECT `
  --region=$REGION `
  --subnet=default `
  --ip-version=IPV6 `
  --endpoint-type=VM `
  --format=yaml
```

Note the `address` field from the output (e.g. `2600:1900:40e0:2fd::`) and set:

```powershell
$IPV6 = "2600:1900:40e0:2fd::"

# 2. Attach the static IPv6 to nic0 (must include --ipv6-network-tier=PREMIUM)
& $GCLOUD compute instances network-interfaces update $VM `
  --project=$PROJECT `
  --zone=$ZONE `
  --network-interface=nic0 `
  --stack-type=IPV4_IPV6 `
  --ipv6-network-tier=PREMIUM `
  --external-ipv6-address=$IPV6 `
  --external-ipv6-prefix-length=96

# 3. Remove the external IPv4 access config
& $GCLOUD compute instances delete-access-config $VM `
  --project=$PROJECT `
  --zone=$ZONE `
  --access-config-name="External NAT"

# 4. Verify the static IPv6 shows status: IN_USE
& $GCLOUD compute addresses describe "$VM-ipv6" `
  --project=$PROJECT `
  --region=$REGION `
  --format="yaml(address,prefixLength,status,users)"
```

> **Gotcha:** If `nic0` was already `IPV4_IPV6` with an ephemeral IPv6, GCP
> refuses to overwrite `ipv6AccessConfigs` in place. Reset with
> `--stack-type=IPV4_ONLY` first, then run the `IPV4_IPV6` update above.

---

## 4. Create Cloud NAT (Outbound IPv4) & Open IPv6 Port 80

Because `ghcr.io` is IPv4-only, Cloud NAT is required for `podman pull`:

```powershell
# Cloud Router + Cloud NAT
& $GCLOUD compute routers create nat-router `
  --project=$PROJECT `
  --network=default `
  --region=$REGION

& $GCLOUD compute routers nats create nat-config `
  --project=$PROJECT `
  --router=nat-router `
  --region=$REGION `
  --auto-allocate-nat-external-ips `
  --nat-all-subnet-ip-ranges

# Tag the VM and allow IPv6 HTTP (port 80)
& $GCLOUD compute instances add-tags $VM `
  --project=$PROJECT `
  --zone=$ZONE `
  --tags=sauvetage-sportif

& $GCLOUD compute firewall-rules create allow-sauvetage-sportif-80-ipv6 `
  --project=$PROJECT `
  --network=default `
  --direction=INGRESS `
  --action=ALLOW `
  --rules=tcp:80 `
  --source-ranges="::/0" `
  --target-tags=sauvetage-sportif `
  --description="Allow IPv6 HTTP port 80 for Sauvetage Sportif app"
```

---

## 5. Prepare Debian for Rootless Podman on Port 80

Start the VM, then SSH in via IAP:

```powershell
& $GCLOUD compute ssh $VM --project=$PROJECT --zone=$ZONE --tunnel-through-iap
```

Run inside the VM:

```bash
# Install Podman (if not already installed)
sudo apt-get update && sudo apt-get install -y podman

# Allow rootless Podman to bind port 80 persistently
echo 'net.ipv4.ip_unprivileged_port_start=80' | sudo tee /etc/sysctl.d/99-rootless-ports.conf
sudo /usr/sbin/sysctl -w net.ipv4.ip_unprivileged_port_start=80

# Enable systemd user lingering so containers start on boot without login
sudo loginctl enable-linger "$USER"
loginctl show-user "$USER" -p Linger   # should print Linger=yes
```

---

## 6. Upload Scripts & Configure `.env`

From PowerShell (note: Windows `pscp.exe` requires `/home/<user>/`, not `~/`):

```powershell
& $GCLOUD compute scp `
  "scripts\podman_restartmeet.sh" `
  "packages\team-app\.env_template" `
  "${VM}:/home/vince/" `
  --project=$PROJECT `
  --zone=$ZONE `
  --tunnel-through-iap
```

Inside the VM:

```bash
# Normalize Windows line endings and mark executable
sed -i 's/\r$//' ~/podman_restartmeet.sh
chmod +x ~/podman_restartmeet.sh

# Create your .env file
cp ~/.env_template ~/.env
nano ~/.env
```

Make sure `~/.env` sets at least:
- `SECRET_KEY` — **must be changed** from `change-me-to-a-random-string` (e.g.
  run `openssl rand -hex 32`), otherwise the backend will refuse to start.
- `ADMIN_PIN` — your admin PIN (note: if you restore a SQLite backup whose
  `bs_global` table already has an `admin_pin` row, the DB value overrides this
  env var).
- `APP_BASE_URL=https://sauvetagesportif-qc.ca`
- Your Resend and Cloudflare Turnstile keys.

---

## 7. Ensure Nginx Listens on IPv6 & Run `podman_restartmeet.sh`

Run the script once from `~`:

```bash
cd ~
bash podman_restartmeet.sh
```

Check whether nginx inside `ubuntu_frontend_1` listens on IPv6:

```bash
podman exec ubuntu_frontend_1 grep listen /etc/nginx/conf.d/default.conf
```

If it only shows `listen 80;` (without `listen [::]:80;`), IPv6 connections
forwarded by Podman's `pasta` will reset. Create an IPv6-enabled config and
mount it:

```bash
podman exec ubuntu_frontend_1 cat /etc/nginx/conf.d/default.conf \
  | sed 's/listen 80;/listen 80;\n    listen [::]:80;/' > ~/nginx-default.conf
```

Add `-v /home/vince/nginx-default.conf:/etc/nginx/conf.d/default.conf:ro,Z \`
to the `podman run` command for `ubuntu_frontend_1` in `~/podman_restartmeet.sh`,
then re-run `cd ~ && bash podman_restartmeet.sh`.

---

## 8. Verify the Startup Service (Podman Quadlets / `systemd --user`)

`scripts/podman_restartmeet.sh` automatically writes Podman **Quadlet** unit
files to `~/.config/containers/systemd/` (`sauvetage-pod.pod`,
`ubuntu_backend_1.container`, `ubuntu_frontend_1.container`), reloads
`systemd --user`, and starts `sauvetage-pod-pod.service` (migrating away from
the deprecated `podman generate systemd` units if present).

Because `sauvetage-pod.pod` includes `[Install] WantedBy=default.target`,
`systemd --user daemon-reload` enables it on boot automatically:

```bash
systemctl --user status sauvetage-pod-pod.service
systemctl --user list-unit-files 'sauvetage-pod*' 'ubuntu_*'
```

> **Whenever you update `.env` or redeploy:**
> ```bash
> cd ~ && bash podman_restartmeet.sh
> ```
> (No manual `podman generate systemd` step is needed.)

---

## 9. Verify the Deployment

Inside the VM:

```bash
podman ps --pod
curl -sI "http://[2600:1900:40e0:2fd::]:80/" | head -n 5
curl -s  "http://[2600:1900:40e0:2fd::]:80/api/status"
```

Expected:
- `HTTP/1.1 200 OK` on `/`
- JSON status response on `/api/status`
- All three containers (`infra`, `ubuntu_backend_1`, `ubuntu_frontend_1`) `Up`

To preview from an IPv4-only PC before changing DNS, open an IAP tunnel and
visit `http://localhost:8080`:

```powershell
& $GCLOUD compute ssh $VM --project=$PROJECT --zone=$ZONE --tunnel-through-iap -- -L 8080:localhost:80
```

---

## 10. Cloudflare DNS & Flipping Between Oracle (IPv4) and GCP (IPv6)

- Set **SSL/TLS -> Overview** to **Flexible**.
- **Do not** leave both an `A` record (Oracle) and an `AAAA` record (GCP) active
  on the same hostname at the same time — traffic will split across two
  separate SQLite databases.

### Clean 1-Field Flip Setup
1. Create two permanent origin records:
   - `oracle` -> `A` -> `<ORACLE_IPV4>` (**Proxied**)
   - `gcp` -> `AAAA` -> `2600:1900:40e0:2fd::` (**Proxied**)
2. On your apex domain (`@`), use a single **`CNAME`** (Cloudflare flattens
   apex CNAMEs automatically) with **Proxied (orange cloud)** pointing to
   either `gcp.<yourdomain>` or `oracle.<yourdomain>`.

Flipping between Oracle and GCP is then a single target edit, with instant
cutover at Cloudflare's edge.
