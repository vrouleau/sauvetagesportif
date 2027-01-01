# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (C) 2026 Vincent Rouleau <https://github.com/vrouleau/sauvetagesportif>

"""CLI helper for operator/admin recovery inside the backend container.

Usage:
    docker compose exec backend python -m app.cli reset-admin
"""
from __future__ import annotations

import sys

from .auth import (
    ADMIN_PASSKEY_ONLY_KEY,
    ADMIN_PASSWORD_HASH_KEY,
    _delete_config,
    issue_setup_token,
    revoke_all_admin_sessions,
)
from .database import SessionLocal, engine
from .models import Base


def cmd_reset_admin() -> None:
    Base.metadata.create_all(bind=engine)
    db = SessionLocal()
    try:
        _delete_config(db, ADMIN_PASSWORD_HASH_KEY)
        _delete_config(db, ADMIN_PASSKEY_ONLY_KEY)
        revoked = revoke_all_admin_sessions(db)
        token = issue_setup_token(db)
        db.commit()
    finally:
        db.close()

    print(
        "\n"
        "================================================================\n"
        "  ADMIN ACCOUNT RESET COMPLETE\n"
        f"  Revoked sessions: {revoked}\n"
        "  Passkey-only mode: disabled\n"
        "  Open /admin/login and enter this one-time setup token:\n"
        f"    {token}\n"
        "================================================================\n"
    )


def main(argv: list[str] | None = None) -> int:
    args = argv if argv is not None else sys.argv[1:]
    if not args or args[0] != "reset-admin":
        print("Usage: python -m app.cli reset-admin", file=sys.stderr)
        return 1
    cmd_reset_admin()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
