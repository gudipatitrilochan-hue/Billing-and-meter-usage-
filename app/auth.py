"""API key checks (PRD Section 10).

Tenants send ``X-Api-Key``; the admin sends ``X-Admin-Key``. Tenant keys are never stored: the
database keeps only their SHA-256 hash, so a key is checked by hashing what was sent.
"""
# Defer annotation evaluation so `X | None` hints work on older Python.
from __future__ import annotations

# SHA-256 for hashing tenant API keys.
import hashlib
# Constant-time string comparison for the admin key.
import hmac
# Read ADMIN_KEY from the environment.
import os
# Type of the connection and tenant row used in signatures.
import sqlite3


# Auth failure carrying an HTTP status and the {error, detail} body fields (PRD Section 12).
class AuthError(Exception):
    # Build the error from an HTTP status, a machine code and a human message.
    def __init__(self, status: int, error: str, detail: str):
        # Keep the human message as the exception text.
        super().__init__(detail)
        # Expose status, code and detail for the API's error handler.
        self.status, self.error, self.detail = status, error, detail


# Hash a raw API key; only this hash is stored, never the key.
def hash_key(raw: str) -> str:
    # Hex SHA-256 digest of the UTF-8 key.
    return hashlib.sha256(raw.encode()).hexdigest()


# Look up the admin secret from the environment.
def admin_key() -> str | None:
    """``$ADMIN_KEY`` from the environment (see .env.example). No admin access when unset."""
    # Empty or unset becomes None so admin access is off by default.
    return os.environ.get("ADMIN_KEY") or None


# True only when the sent X-Admin-Key matches the configured one.
def is_admin(sent: str | None) -> bool:
    # Read the configured admin key.
    expected = admin_key()
    # Require both values; compare_digest avoids timing leaks.
    return bool(sent and expected and hmac.compare_digest(sent, expected))


# Authenticate a tenant from its X-Api-Key and return its row.
def tenant_for_key(conn: sqlite3.Connection, raw_key: str | None) -> sqlite3.Row:
    """Return the tenant row for an ``X-Api-Key``, or raise :class:`AuthError` (401 / 403)."""
    # No key sent at all: 401.
    if not raw_key:
        # Tell the client which header to send.
        raise AuthError(401, "missing_key", "Send your API key in the X-Api-Key header")
    # Find the tenant by the hash of the presented key (parameterized, no SQL injection).
    row = conn.execute("SELECT * FROM tenants WHERE api_key_hash = ?", (hash_key(raw_key),)).fetchone()
    # Unknown key: 401, with no hint whether a similar key exists.
    if row is None:
        # Generic rejection.
        raise AuthError(401, "bad_key", "Key not recognised")
    # Valid key but the tenant is suspended: authenticated yet forbidden (403).
    if row["status"] == "suspended":
        # Block suspended tenants from the API.
        raise AuthError(403, "tenant_suspended", "This tenant is suspended")
    # Authenticated and active: return the tenant row.
    return row
