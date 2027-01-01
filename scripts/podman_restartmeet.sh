#!/bin/bash

# Exit immediately if a command exits with a non-zero status
set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# Parse flags
WIPE_DATA=false
NO_PULL=false
while [[ "$#" -gt 0 ]]; do
    case $1 in
        --wipe|-w) WIPE_DATA=true ;;
        --no-pull) NO_PULL=true ;;
        *) echo "Unknown option: $1"; echo "Usage: $0 [--wipe|-w] [--no-pull]"; exit 1 ;;
    esac
    shift
done

if [ "$NO_PULL" = false ]; then
    echo "=== 1. Pulling latest images from GHCR ==="
    podman pull ghcr.io/vrouleau/sauvetagesportif/team-backend:latest
    podman pull ghcr.io/vrouleau/sauvetagesportif/team-frontend:latest
else
    echo "=== 1. Skipping image pull (--no-pull) ==="
fi

echo "=== 2. Shutting down old containers and cleaning up ==="
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
if command -v systemctl >/dev/null 2>&1; then
    echo "Stopping systemd user services (Quadlet / legacy)..."
    systemctl --user stop sauvetage-pod-pod.service \
        ubuntu_backend_1.service \
        ubuntu_frontend_1.service \
        pod-sauvetage-pod.service \
        container-ubuntu_backend_1.service \
        container-ubuntu_frontend_1.service 2>/dev/null || true
fi

podman stop ubuntu_backend_1 ubuntu_frontend_1 2>/dev/null || true
podman rm ubuntu_backend_1 ubuntu_frontend_1 2>/dev/null || true

if podman pod exists sauvetage-pod; then
    echo "Removing existing sauvetage-pod..."
    podman pod rm -f sauvetage-pod
fi

if [ "$WIPE_DATA" = true ]; then
    echo "=== 2b. Wiping appdata volume ==="
    podman volume rm appdata 2>/dev/null || true
    echo "Volume 'appdata' removed. Starting fresh."
fi

echo "=== 3. Loading environment variables ==="
ENV_FILE=""
if [ -f "$SCRIPT_DIR/.env" ]; then
    ENV_FILE="$SCRIPT_DIR/.env"
elif [ -f .env ]; then
    ENV_FILE=".env"
fi

if [ -n "$ENV_FILE" ]; then
    set -a
    # shellcheck disable=SC1090
    source <(sed 's/\r$//' "$ENV_FILE")
    set +a
    echo "Loaded environment variables from $ENV_FILE."
else
    echo "WARNING: No .env file found!"
fi

echo "=== 4. Creating a unified Pod ==="
# Map host port 80 directly to container port 80 inside the pod.
# Also inject the host alias mapping so Nginx resolves 'backend' locally instantly.
podman pod create --name sauvetage-pod -p 80:80 --add-host backend:127.0.0.1

echo "=== 5. Starting Backend Container inside Pod ==="
podman run -d --pod sauvetage-pod \
  --name ubuntu_backend_1 \
  -e ADMIN_PASSWORD="${ADMIN_PASSWORD:-}" \
  -e ADMIN_SESSION_TTL_HOURS="${ADMIN_SESSION_TTL_HOURS:-12}" \
  -e ADMIN_SESSION_IDLE_HOURS="${ADMIN_SESSION_IDLE_HOURS:-2}" \
  -e COOKIE_SECURE="${COOKIE_SECURE:-}" \
  -e TRUST_PROXY_HEADERS="${TRUST_PROXY_HEADERS:-false}" \
  -e WEBAUTHN_RP_ID="${WEBAUTHN_RP_ID:-}" \
  -e WEBAUTHN_ORIGIN="${WEBAUTHN_ORIGIN:-}" \
  -e WEBAUTHN_RP_NAME="${WEBAUTHN_RP_NAME:-SauvetageTeam}" \
  -e RESEND_API_KEY="${RESEND_API_KEY:-}" \
  -e RESEND_FROM_EMAIL="${RESEND_FROM_EMAIL:-noreply@example.com}" \
  -e APP_BASE_URL="${APP_BASE_URL:-http://localhost}" \
  -e SECRET_KEY="${SECRET_KEY}" \
  -e SUPPORT_EMAIL="${SUPPORT_EMAIL:-}" \
  -e TURNSTILE_SECRET_KEY="${TURNSTILE_SECRET_KEY:-}" \
  -v appdata:/app/data:Z \
  --restart unless-stopped \
  ghcr.io/vrouleau/sauvetagesportif/team-backend:latest

echo "=== 6. Waiting for Backend to initialize network space ==="
sleep 4

echo "=== 7. Starting Frontend Container inside Pod ==="
NGINX_MOUNT=()
if [ -f "$SCRIPT_DIR/nginx-default.conf" ]; then
    NGINX_MOUNT=(-v "$SCRIPT_DIR/nginx-default.conf:/etc/nginx/conf.d/default.conf:ro,Z")
fi

podman run -d --pod sauvetage-pod \
  --name ubuntu_frontend_1 \
  "${NGINX_MOUNT[@]}" \
  -e TURNSTILE_SITE_KEY="${TURNSTILE_SITE_KEY:-}" \
  -e SUPPORT_EMAIL="${SUPPORT_EMAIL:-}" \
  --restart unless-stopped \
  ghcr.io/vrouleau/sauvetagesportif/team-frontend:latest

echo "=== 8. Cleaning up dangling image layers (RAM/Disk optimization) ==="
podman image prune -f

if command -v systemctl >/dev/null 2>&1; then
    QUADLET_DIR="$HOME/.config/containers/systemd"
    LEGACY_DIR="$HOME/.config/systemd/user"
    mkdir -p "$QUADLET_DIR"

    # Remove legacy `podman generate systemd` unit files if present
    if [ -f "$LEGACY_DIR/pod-sauvetage-pod.service" ]; then
        echo "=== 8b. Removing legacy podman-generate-systemd units ==="
        systemctl --user disable pod-sauvetage-pod.service 2>/dev/null || true
        rm -f "$LEGACY_DIR/pod-sauvetage-pod.service" \
              "$LEGACY_DIR/container-ubuntu_backend_1.service" \
              "$LEGACY_DIR/container-ubuntu_frontend_1.service"
    fi

    echo "=== 8b. Writing Podman Quadlet units to $QUADLET_DIR ==="
    ENV_LINE=""
    if [ -n "$ENV_FILE" ]; then
        ABS_ENV_FILE="$(cd "$(dirname "$ENV_FILE")" && pwd)/$(basename "$ENV_FILE")"
        ENV_LINE="EnvironmentFile=$ABS_ENV_FILE"
    fi

    cat > "$QUADLET_DIR/sauvetage-pod.pod" <<EOF
[Unit]
Description=Sauvetage Sportif Pod
After=network-online.target
Wants=network-online.target

[Pod]
PodName=sauvetage-pod
PublishPort=80:80
AddHost=backend:127.0.0.1

[Install]
WantedBy=default.target
EOF

    cat > "$QUADLET_DIR/ubuntu_backend_1.container" <<EOF
[Unit]
Description=Sauvetage Sportif Backend
After=sauvetage-pod-pod.service

[Container]
ContainerName=ubuntu_backend_1
Image=ghcr.io/vrouleau/sauvetagesportif/team-backend:latest
Pod=sauvetage-pod.pod
Volume=appdata:/app/data:Z
Environment=RESEND_FROM_EMAIL=noreply@example.com
Environment=APP_BASE_URL=http://localhost
${ENV_LINE}

[Service]
Restart=always
EOF

    NGINX_QUADLET_VOLUME=""
    if [ -f "$SCRIPT_DIR/nginx-default.conf" ]; then
        NGINX_QUADLET_VOLUME="Volume=$SCRIPT_DIR/nginx-default.conf:/etc/nginx/conf.d/default.conf:ro,Z"
    fi

    cat > "$QUADLET_DIR/ubuntu_frontend_1.container" <<EOF
[Unit]
Description=Sauvetage Sportif Frontend
After=ubuntu_backend_1.service
Wants=ubuntu_backend_1.service

[Container]
ContainerName=ubuntu_frontend_1
Image=ghcr.io/vrouleau/sauvetagesportif/team-frontend:latest
Pod=sauvetage-pod.pod
${NGINX_QUADLET_VOLUME}
${ENV_LINE}

[Service]
Restart=always
EOF

    systemctl --user daemon-reload 2>/dev/null || true
    # Stop manually started containers and hand control over to Quadlet/systemd
    podman stop ubuntu_backend_1 ubuntu_frontend_1 2>/dev/null || true
    podman rm ubuntu_backend_1 ubuntu_frontend_1 2>/dev/null || true
    podman pod rm -f sauvetage-pod 2>/dev/null || true
    systemctl --user start sauvetage-pod-pod.service 2>/dev/null || true
fi

echo "=== 9. Verifying Deployment Status ==="
sleep 2
podman ps --pod

echo "===================================================="
echo " Update & Reset Complete! App listening on port 80 "
echo "===================================================="