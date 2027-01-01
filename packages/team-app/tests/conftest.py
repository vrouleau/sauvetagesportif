# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (C) 2026 Vincent Rouleau <https://github.com/vrouleau/sauvetagesportif>
#
# This file is part of Sauvetage Sportif.
#
# Sauvetage Sportif is free software: you can redistribute it and/or modify
# it under the terms of the GNU Affero General Public License as published by
# the Free Software Foundation, either version 3 of the License, or
# (at your option) any later version.
#
# Sauvetage Sportif is distributed in the hope that it will be useful,
# but WITHOUT ANY WARRANTY; without even the implied warranty of
# MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
# GNU Affero General Public License for more details.
#
# You should have received a copy of the GNU Affero General Public License
# along with Sauvetage Sportif. If not, see <https://www.gnu.org/licenses/>.

"""Pytest fixtures: bring up docker compose, upload meet + entries, expose helpers."""
from __future__ import annotations

import os
import subprocess
import time
import zipfile
from io import BytesIO
from pathlib import Path

import pytest
import requests

REPO_ROOT = Path(__file__).resolve().parent.parent
FIXTURES = Path(__file__).resolve().parent / "fixtures"
TEST_ENV_FILE = Path(__file__).resolve().parent / "test.env"
MEET_TEMPLATE = FIXTURES / "meet_template.lxf"
ENTRIES_FILE = FIXTURES / "test_entries.lxf"
RESULTS_FILE = FIXTURES / "test_results.lxf"

BASE_URL = os.environ.get("MEETMGR_URL", "http://127.0.0.1:8000")
# Fake Resend (tests/fake_resend, docker-compose.test.yml) — records every
# email the backend "sends"; no real email ever leaves the test stack.
FAKE_RESEND_URL = os.environ.get("MEETMGR_FAKE_RESEND_URL", "http://127.0.0.1:8025")
ADMIN_PASSWORD = os.environ.get("ADMIN_PASSWORD", "test-admin-password-1234")
LEGACY_ADMIN_PIN = "314159"


class FakeResend:
    """Test-side handle on the fake Resend service."""

    def clear(self) -> None:
        requests.delete(f"{FAKE_RESEND_URL}/emails", timeout=5).raise_for_status()

    def emails(self) -> list[dict]:
        r = requests.get(f"{FAKE_RESEND_URL}/emails", timeout=5)
        r.raise_for_status()
        return r.json()

    def fail(self, on: bool) -> None:
        requests.post(f"{FAKE_RESEND_URL}/control", json={"fail": on}, timeout=5).raise_for_status()


@pytest.fixture
def fake_resend():
    """Cleared fake-Resend outbox; failure mode always reset afterwards."""
    fr = FakeResend()
    fr.fail(False)
    fr.clear()
    yield fr
    fr.fail(False)
HEALTH_TIMEOUT = 90  # backend can take a while on first build
KEEP_STACK = os.environ.get("MEETMGR_KEEP_STACK") == "1"
# Set MEETMGR_SKIP_STACK=1 if you've already brought up a clean stack from
# outside (e.g. when running pytest from a container that lacks docker).
SKIP_STACK = os.environ.get("MEETMGR_SKIP_STACK") == "1"


TEST_PROJECT_NAME = "team-app-test"


def _run_compose(args: list[str], check: bool = True) -> subprocess.CompletedProcess:
    # -p gives the test stack its own project name, so its containers/volumes
    # (e.g. team-app-test_appdata) never collide with the plain dev stack's
    # (team-app_appdata) — `down -v` here must never touch dev data.
    return subprocess.run(
        ["docker", "compose",
         "-p", TEST_PROJECT_NAME,
         "-f", "docker-compose.yml",
         "-f", "docker-compose.test.yml",
         "--env-file", str(TEST_ENV_FILE), *args],
        cwd=REPO_ROOT, check=check, capture_output=True,
    )


def _wait_healthy() -> None:
    deadline = time.time() + HEALTH_TIMEOUT
    last_err: Exception | None = None
    while time.time() < deadline:
        try:
            r = requests.get(f"{BASE_URL}/api/status", timeout=3)
            if r.status_code == 200:
                return
        except requests.RequestException as e:
            last_err = e
        time.sleep(2)
    pytest.fail(f"Backend did not become healthy within {HEALTH_TIMEOUT}s ({last_err})")


@pytest.fixture(scope="session", autouse=True)
def stack():
    """Wipe + bring up the docker stack, tear down after the suite."""
    if SKIP_STACK:
        _wait_healthy()
        yield
        return
    _run_compose(["down", "-v"], check=False)
    _run_compose(["up", "--build", "-d"])
    _wait_healthy()
    yield
    if not KEEP_STACK:
        _run_compose(["down", "-v"], check=False)


@pytest.fixture(scope="session")
def admin_session(stack) -> requests.Session:
    """Authenticated requests.Session carrying the admin HttpOnly cookie."""
    s = requests.Session()
    r = s.post(
        f"{BASE_URL}/api/admin/auth/login",
        json={"password": ADMIN_PASSWORD},
        timeout=10,
    )
    assert r.status_code == 200, f"admin login failed: {r.status_code} {r.text}"
    return s


@pytest.fixture(scope="session")
def admin_headers(admin_session) -> dict:
    """Cookie header dict so existing tests passing headers=admin_headers work."""
    token = admin_session.cookies.get("st_admin_session")
    assert token, "st_admin_session cookie missing after admin login"
    return {"Cookie": f"st_admin_session={token}"}


@pytest.fixture(scope="session")
def entries_path() -> Path:
    """Regenerate the entries .lxf if missing."""
    if not ENTRIES_FILE.exists():
        subprocess.run(
            ["python3", "tests/generate_test_entries.py", "--out", str(ENTRIES_FILE)],
            cwd=REPO_ROOT, check=True,
        )
    return ENTRIES_FILE


@pytest.fixture(scope="session")
def results_path(entries_path) -> Path:
    """Regenerate the results .lxf if missing (depends on entries fixture)."""
    if not RESULTS_FILE.exists():
        subprocess.run(
            ["python3", "tests/generate_test_results.py",
             "--meet", str(MEET_TEMPLATE),
             "--entries", str(entries_path),
             "--out", str(RESULTS_FILE)],
            cwd=REPO_ROOT, check=True,
        )
    return RESULTS_FILE


@pytest.fixture(scope="session")
def uploaded(entries_path, admin_headers) -> dict:
    """Upload meet template + generated entries. Returns counts from the API.

    force=true: the backend auto-seeds a baseline swimstyle catalog from
    config/template_pool.lxf at startup, so this fixture's first upload of
    the test-only meet template legitimately introduces "new" style ids —
    that's expected test setup, not a scenario to confirm.
    """
    with open(MEET_TEMPLATE, "rb") as f:
        r = requests.post(
            f"{BASE_URL}/api/upload/meet?force=true",
            files={"file": ("meet.lxf", f, "application/octet-stream")},
            headers=admin_headers,
            timeout=60,
        )
    assert r.status_code == 200, f"meet upload: {r.status_code} {r.text}"
    meet_resp = r.json()

    with open(entries_path, "rb") as f:
        r = requests.post(
            f"{BASE_URL}/api/upload/entries",
            files={"file": ("entries.lxf", f, "application/octet-stream")},
            headers=admin_headers,
            timeout=60,
        )
    assert r.status_code == 200, f"entries upload: {r.status_code} {r.text}"
    entries_resp = r.json()

    return {"meet": meet_resp, "entries": entries_resp}


@pytest.fixture(scope="session")
def status(uploaded) -> dict:
    r = requests.get(f"{BASE_URL}/api/status", timeout=10)
    r.raise_for_status()
    return r.json()


@pytest.fixture(scope="session")
def clubs(uploaded, admin_headers) -> list[dict]:
    r = requests.get(f"{BASE_URL}/api/clubs", headers=admin_headers, timeout=10)
    r.raise_for_status()
    return r.json()


@pytest.fixture(scope="session")
def athletes(uploaded, admin_headers) -> list[dict]:
    r = requests.get(f"{BASE_URL}/api/athletes", headers=admin_headers, timeout=10)
    r.raise_for_status()
    return r.json()


# ---------------------------------------------------------------------------
# Helpers exposed to tests
# ---------------------------------------------------------------------------

def get_registration(athlete_id: int, headers: dict) -> dict:
    r = requests.get(
        f"{BASE_URL}/api/athletes/{athlete_id}/registration",
        headers=headers, timeout=10,
    )
    r.raise_for_status()
    return r.json()


def post_registration(athlete_id: int, event_id: int, age_code: str,
                      entry_time_ms: int | None, headers: dict) -> dict:
    r = requests.post(
        f"{BASE_URL}/api/registrations",
        json={
            "athlete_id": athlete_id, "event_id": event_id,
            "age_code": age_code, "entry_time_ms": entry_time_ms,
        },
        headers=headers, timeout=10,
    )
    r.raise_for_status()
    return r.json()


def delete_registration(reg_id: int, headers: dict) -> None:
    r = requests.delete(f"{BASE_URL}/api/registrations/{reg_id}",
                        headers=headers, timeout=10)
    r.raise_for_status()


def export_registrations_lxf(headers: dict) -> zipfile.ZipFile:
    """Call /api/export/registrations-lxf directly (organizer + admin accessible)."""
    r = requests.get(f"{BASE_URL}/api/export/registrations-lxf", headers=headers, timeout=30)
    r.raise_for_status()
    return zipfile.ZipFile(BytesIO(r.content))


def export_lxf(headers: dict) -> zipfile.ZipFile:
    """Registrations .lxf (Lenex zip) — same file as the UI's "Télécharger LXF"."""
    return export_registrations_lxf(headers)


def export_meet_lxf(headers: dict) -> zipfile.ZipFile:
    """Call /api/export/meet-lxf directly (organizer + admin accessible)."""
    r = requests.get(f"{BASE_URL}/api/export/meet-lxf", headers=headers, timeout=30)
    r.raise_for_status()
    return zipfile.ZipFile(BytesIO(r.content))


def exec_in_backend(python_code: str) -> str:
    """Run `python_code` inside the running backend container and return stdout.

    Escape hatch for the handful of scenarios Phase 1 concurrent-meets makes
    real but doesn't yet expose any public endpoint to create — e.g. a second
    registration_open=True meet (that's Phase 2's job). Everything else in
    this suite stays pure black-box HTTP; use this only when there's
    genuinely no other way to reach the precondition.
    """
    result = _run_compose(["exec", "-T", "backend", "python", "-c", python_code])
    return result.stdout.decode("utf-8", errors="replace")