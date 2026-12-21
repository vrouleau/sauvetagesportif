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
    if systemctl --user is-active --quiet pod-sauvetage-pod.service \
        container-ubuntu_backend_1.service \
        container-ubuntu_frontend_1.service 2>/dev/null; then
        echo "Stopping systemd user service (pod-sauvetage-pod.service)..."
    fi
    systemctl --user stop pod-sauvetage-pod.service \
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
  -e ADMIN_PIN="${ADMIN_PIN}" \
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

if command -v systemctl >/dev/null 2>&1 && [ -f "$HOME/.config/systemd/user/pod-sauvetage-pod.service" ]; then
    echo "=== 8b. Refreshing systemd user service files ==="
    (
        cd "$HOME/.config/systemd/user"
        podman generate systemd --new --files --name sauvetage-pod >/dev/null
    )
    systemctl --user daemon-reload 2>/dev/null || true
fi

echo "=== 9. Verifying Deployment Status ==="
sleep 2
podman ps --pod

echo "===================================================="
echo " Update & Reset Complete! App listening on port 80 "
echo "===================================================="