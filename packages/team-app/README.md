# @meetmgr/team-app — SauvetageTeam

Web app for team registration, athlete entries, best times, and invoices.

## Stack
- **Backend**: FastAPI (Python 3.12) + SQLite
- **Frontend**: React 18 + Tailwind (via @meetmgr/shared-ui)
- **Deployment**: Docker (ghcr.io images)

## Docker Images

Published to GitHub Container Registry on each release:

```
ghcr.io/vrouleau/sauvetagesportif/team-backend:<version>
ghcr.io/vrouleau/sauvetagesportif/team-frontend:<version>
```

Tags: `latest` + version (e.g. `0.2.0`)

## Production Deployment

### 1. Prerequisites
- Docker + Docker Compose installed
- A server with ports 8001 (or reverse proxy)

### 2. Setup

```bash
# Clone or copy the deployment files
mkdir sauvetageteam && cd sauvetageteam

# Get the production compose file
curl -O https://raw.githubusercontent.com/vrouleau/sauvetagesportif/main/packages/team-app/docker-compose.prod.yml

# Create environment file
curl -O https://raw.githubusercontent.com/vrouleau/sauvetagesportif/main/packages/team-app/.env_template
cp .env_template .env
```

### 3. Configure `.env`

Edit `.env` with your values:

```env
# Required
SECRET_KEY=random-32-char-string

# Public URL (for email links and WebAuthn defaults)
APP_BASE_URL=https://your-domain.com

# Optional — first-boot admin password seed ONLY (ignored once set in DB;
# remove after initial boot, or omit to use the one-time setup token in logs)
ADMIN_PASSWORD=your-strong-12-plus-char-password

# Optional — WebAuthn / Passkeys (defaults derived from APP_BASE_URL)
WEBAUTHN_RP_ID=your-domain.com
WEBAUTHN_ORIGIN=https://your-domain.com
TRUST_PROXY_HEADERS=true

# Email delivery (Resend.com)
RESEND_API_KEY=re_xxxxx
RESEND_FROM_EMAIL=inscriptions@your-domain.com

# Stripe invoicing (optional)
STRIPE_API_KEY=sk_live_xxxxx

# Cloudflare Turnstile CAPTCHA (optional, for self-invite page)
TURNSTILE_SITE_KEY=0x4AAA...
TURNSTILE_SECRET_KEY=0x4AAA...
```

### 4. Add meet template

The meet template `.lxf` file is included in the shared `config/` directory and mounted
automatically by docker-compose. No manual copy needed.

### 5. Start

```bash
docker compose -f docker-compose.prod.yml up -d
```

The app is available at `http://localhost:8001` (or behind your reverse proxy).

### 6. Update to a new version

```bash
docker compose -f docker-compose.prod.yml pull
docker compose -f docker-compose.prod.yml up -d
```

### 7. Pin a specific version

Edit `docker-compose.prod.yml` and replace `:latest` with a version tag:

```yaml
backend:
  image: ghcr.io/vrouleau/sauvetagesportif/team-backend:0.2.0
frontend:
  image: ghcr.io/vrouleau/sauvetagesportif/team-frontend:0.2.0
```

## Local Development

```bash
cd packages/team-app
cp .env_template .env
# Set SECRET_KEY to any non-default string (required)
# Optionally set ADMIN_PASSWORD (12+ chars) for first-boot seeding
docker compose up --build -d
```

- **App URL:** `http://localhost:8001`
- **Admin login:** `http://localhost:8001/admin/login` (password, passkey, or recovery code — no default PIN).
  - If `ADMIN_PASSWORD` is left blank on first boot, grab the one-time setup token from the logs:
    ```bash
    docker compose logs backend | grep -A 5 "INITIAL ADMIN SETUP"
    ```
  - Passkeys work on `http://localhost:8001` without HTTPS or any bypass flag (`localhost` is a secure context in browsers).
  - Once set in the DB, `ADMIN_PASSWORD` in `.env` is ignored on subsequent restarts — remove it from `.env` after first boot.
- **Coach / organizer login:** `http://localhost:8001` with a 6-digit club PIN (NIP).
- **Lockout recovery:**
  ```bash
  docker compose exec backend python -m app.cli reset-admin
  ```
- **Common commands** (always run from `packages/team-app/`):
  - `docker compose logs -f backend` — tail backend logs
  - `docker compose restart backend` — restart after backend changes
  - `docker compose down` — stop containers (keeps DB volume)
  - `docker compose down -v` — stop and wipe local dev DB volume

## Tests

```bash
# Unit tests (no Docker needed)
cd packages/team-app
python3 -m pytest tests/unit/ -v

# Integration tests (Docker stack managed automatically under -p team-app-test)
pip install -r tests/requirements-test.txt
python3 -m pytest tests/ -v

# Against an already-running test stack:
MEETMGR_SKIP_STACK=1 MEETMGR_URL=http://127.0.0.1:8000 python3 -m pytest tests/ -v
```

> Never run `docker compose down -v` without `-p team-app-test` when running tests — it shares the dev stack's volume and wipes your local database.

## Environment Variables

| Variable | Required | Description |
|----------|----------|-------------|
| `SECRET_KEY` | Yes | Encryption key for one-time links (refuses default) |
| `APP_BASE_URL` | Yes | Public URL (used in emails and WebAuthn defaults) |
| `ADMIN_PASSWORD` | No | First-boot admin password seed ONLY (ignored once set in DB; if omitted, a setup token is logged once) |
| `ADMIN_SESSION_TTL_HOURS` | No | Absolute admin session lifetime in hours (default: `12`) |
| `ADMIN_SESSION_IDLE_HOURS` | No | Idle admin session timeout in hours (default: `2`) |
| `COOKIE_SECURE` | No | Force `Secure` cookie flag (auto: `true` for `https://`, `false` for `http://`) |
| `TRUST_PROXY_HEADERS` | No | Trust `X-Forwarded-For` for rate limiting when behind a reverse proxy (default: `false`) |
| `WEBAUTHN_RP_ID` | No | Passkey relying party ID (default: hostname of `APP_BASE_URL`) |
| `WEBAUTHN_ORIGIN` | No | Passkey allowed origin (default: `APP_BASE_URL`) |
| `WEBAUTHN_RP_NAME` | No | Passkey display name (default: `SauvetageTeam`) |
| `RESEND_API_KEY` | No | Resend.com API key for email delivery |
| `RESEND_FROM_EMAIL` | No | Sender email address |
| `STRIPE_API_KEY` | No | Stripe secret key for invoicing |
| `BEST_TIME_MAX_AGE_MONTHS` | No | Expiry window for best times (default: `18`) |
| `SUPPORT_EMAIL` | No | Shown in footer and emails |
| `TURNSTILE_SITE_KEY` | No | Cloudflare Turnstile public key |
| `TURNSTILE_SECRET_KEY` | No | Cloudflare Turnstile secret key |
