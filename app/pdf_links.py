"""PDF links: store an uploaded PDF, give back a link, and bill ₹20 for it.

Each upload becomes one usage event on the ``pdf_links`` meter, written with the same
:func:`app.db.record_event` as every other event. The charge therefore lands on the monthly
estimate and invoice through the normal pricing engine, and a retried upload that carries the
same ``Idempotency-Key`` is stored and billed once.
"""
# Defer annotation evaluation so `X | None` hints work on older Python.
from __future__ import annotations

# SHA-256 of the uploaded bytes, stored for integrity.
import hashlib
# Environment override and filename handling.
import os
# Regexes that validate idempotency keys and link tokens.
import re
# Cryptographically random, unguessable link tokens.
import secrets
# Type of the connection and rows in signatures.
import sqlite3
# Path objects for stored files.
from pathlib import Path

# Shared database helpers, including the idempotent record_event.
from app import db
# Prices the month so the charge for this upload can be reported.
from app.pricing import build_invoice

# Every upload is one unit on the pdf_links meter.
METER = "pdf_links"
# Upload size cap, enforced in check_pdf.
MAX_PDF_BYTES = 10 * 1024 * 1024          # 10 MB
# Every real PDF starts with these bytes; checked instead of trusting the filename.
PDF_MAGIC = b"%PDF-"
# Idempotency-Key: 1 to 60 URL-safe characters.
IDEMPOTENCY_RE = re.compile(r"^[A-Za-z0-9_-]{1,60}$")
# Link token shape; rejecting anything else also blocks path traversal in file_for.
TOKEN_RE = re.compile(r"^[A-Za-z0-9_-]{16,64}$")
# Default folder for stored PDFs.
DEFAULT_UPLOADS = db.ROOT / "data" / "uploads"


# Upload failure carrying an HTTP status and the {error, detail} body fields.
class PdfError(Exception):
    # Build the error from an HTTP status, a machine code and a human message.
    def __init__(self, status: int, error: str, detail: str):
        # Keep the human message as the exception text.
        super().__init__(detail)
        # Expose status, code and detail for the API's error handler.
        self.status, self.error, self.detail = status, error, detail


# Resolve and create the folder where PDFs are stored.
def uploads_dir() -> Path:
    """Folder for stored PDFs: ``$METERLEDGER_UPLOADS`` if set, else ``data/uploads``."""
    # Tests or deployments can point elsewhere via METERLEDGER_UPLOADS.
    path = Path(os.environ.get("METERLEDGER_UPLOADS", DEFAULT_UPLOADS))
    # Create the folder on first use; an existing folder is fine.
    path.mkdir(parents=True, exist_ok=True)
    # Hand back the ready folder.
    return path


# Map a link token to its file on disk.
def file_for(token: str) -> Path | None:
    """Path of the stored PDF for a link token, or None for a malformed token."""
    # Validate the token before it is used in a filesystem path (no ../ tricks).
    if not TOKEN_RE.match(token):
        # Malformed token: caller treats the link as not found.
        return None
    # Stored files are named <token>.pdf.
    return uploads_dir() / f"{token}.pdf"


# Sanitize the client's filename before it is stored and shown to users.
def safe_filename(name: str | None) -> str:
    # Normalise backslashes and drop any directory part, keeping only the file name.
    base = os.path.basename((name or "").replace("\\", "/")).strip()
    # Replace unusual characters, cap at 120 characters, trim stray dots and spaces.
    base = re.sub(r"[^\w .()\-]", "_", base)[:120].strip(" .")
    # Fall back to a generic name when nothing usable is left.
    if not base:
        # Default name.
        base = "document"
    # Always end with a .pdf extension.
    return base if base.lower().endswith(".pdf") else base + ".pdf"


# Validate the uploaded bytes: not empty, within size, and really a PDF.
def check_pdf(data: bytes) -> None:
    # Empty upload: 400.
    if not data:
        # Report an empty file.
        raise PdfError(400, "empty_file", "The file is empty")
    # Over the size limit: 413.
    if len(data) > MAX_PDF_BYTES:
        # Report the limit in MB.
        raise PdfError(413, "file_too_large", f"A PDF can be at most {MAX_PDF_BYTES // (1024 * 1024)} MB")
    # Content does not start with the PDF signature: 415.
    if not data.startswith(PDF_MAGIC):
        # Only PDFs are accepted.
        raise PdfError(415, "not_a_pdf", "Only PDF files can be uploaded")


# Shape a pdf_links row as the API response, including the public link.
def row_out(row: sqlite3.Row, base_url: str) -> dict:
    # Response body for one stored PDF.
    return {
        # Unguessable link token.
        "token": row["token"],
        # Public URL served by /p/{token}; base URL trailing slash removed.
        "link": f"{base_url.rstrip('/')}/p/{row['token']}",
        # Sanitized original filename.
        "filename": row["filename"],
        # File size in bytes.
        "size_bytes": row["size_bytes"],
        # Upload time, UTC.
        "created_at": row["created_at"],
        # Billing month the upload was charged to.
        "period": db.period_of(row["created_at"]),
    }


# True if the tenant's invoice for this month is finalized or paid, so no new charges may land.
def _period_closed(conn: sqlite3.Connection, tenant_id: str, period: str) -> bool:
    # Look for a finalized or paid invoice for the tenant and month.
    return conn.execute(
        # Draft and void invoices do not close a period.
        "SELECT 1 FROM invoices WHERE tenant_id = ? AND period = ? AND status IN ('finalized', 'paid')",
        # Any matching row means the period is closed.
        (tenant_id, period)).fetchone() is not None


# Month-to-date bill for a tenant: priced from stored usage on the tenant's plan.
def estimate(conn: sqlite3.Connection, tenant: sqlite3.Row, period: str) -> dict:
    # Load the tenant's plan and tiers.
    plan = db.load_plan(conn, tenant["plan_id"])
    # Total units per meter for the month.
    usage = db.monthly_usage(conn, tenant["id"], period)
    # Run the graduated pricing engine over that usage.
    return build_invoice(plan, usage)


# Store one PDF, record one usage event for it and report the charge.
def create(conn: sqlite3.Connection, tenant: sqlite3.Row, filename: str | None, data: bytes,
           # Continuation of the signature: client retry key and the server's public base URL.
           idempotency_key: str | None, base_url: str) -> tuple[int, dict]:
    """Store one PDF and bill it. Returns ``(http_status, body)``: 201 new, 200 for a retry."""
    # A supplied Idempotency-Key must match the allowed pattern.
    if idempotency_key is not None and not IDEMPOTENCY_RE.match(idempotency_key):
        # Reject a malformed key.
        raise PdfError(400, "bad_idempotency_key", "Idempotency-Key must be 1 to 60 letters, digits, - or _")
    # New random link token (used in the URL and file name).
    token = secrets.token_urlsafe(18)
    # Usage event id: the client's key when given, so retries map to the same event.
    event_id = "pdf-" + (idempotency_key or token)

    # Check whether this tenant already stored an upload under this event id.
    existing = conn.execute("SELECT * FROM pdf_links WHERE tenant_id = ? AND event_id = ?",
                            # Bind the tenant and event id.
                            (tenant["id"], event_id)).fetchone()
    # Retry of a finished upload.
    if existing:                                   # retried upload: same link, no second charge
        # Answer 200 with the original link and charge nothing (idempotent).
        return 200, {**row_out(existing, base_url), "status": "duplicate", "charged_paise": 0}

    # Validate content only for new uploads.
    check_pdf(data)
    # Load the plan to confirm PDF links are priced on it.
    plan = db.load_plan(conn, tenant["plan_id"])
    # A plan with no pdf_links tiers cannot bill this upload.
    if not plan["tiers"].get(METER):
        # Refuse rather than store a file that cannot be billed.
        raise PdfError(409, "pdf_not_priced", f"The {plan['name']} plan has no price for PDF links")
    # Single timestamp used for the event and the row.
    now = db.utc_now()
    # Billing month of this upload.
    period = db.period_of(now)
    # Finalized invoices are immutable, so new charges for that month are rejected.
    if _period_closed(conn, tenant["id"], period):
        # Report the closed month.
        raise PdfError(409, "period_closed", f"The {period} invoice is finalized; new charges for it are rejected")

    # Month total before this upload, to compute the charge by difference.
    before = estimate(conn, tenant, period)["total_paise"]
    # Final file location.
    path = uploads_dir() / f"{token}.pdf"
    # Write to a .part file first so a half-written file is never served.
    tmp = path.with_suffix(".part")
    # Save the upload to the temporary file.
    tmp.write_bytes(data)
    # Everything from here to commit is one database transaction; failures roll back and clean up.
    try:
        # Record the usage event; it is accepted only if (tenant_id, event_id) is new.
        outcome = db.record_event(conn, tenant["id"], event_id, METER, 1, now)
        # Another request with the same key got in first.
        if outcome != "accepted":                  # lost a race with an identical retry
            # Discard this attempt's changes.
            conn.rollback()
            # Remove the temporary file.
            tmp.unlink(missing_ok=True)
            # Fetch the winning request's stored link.
            row = conn.execute("SELECT * FROM pdf_links WHERE tenant_id = ? AND event_id = ?",
                               # Bind the tenant and event id.
                               (tenant["id"], event_id)).fetchone()
            # Event exists but with no PDF row: the key was used for something else.
            if row is None:
                # Report the key reuse.
                raise PdfError(409, "event_id_reused", "This Idempotency-Key was already used")
            # Answer as a duplicate: same link, no extra charge.
            return 200, {**row_out(row, base_url), "status": "duplicate", "charged_paise": 0}
        # Insert the PDF row linking token, tenant, event, filename, size and hash.
        conn.execute(
            # Columns for the stored PDF metadata.
            "INSERT INTO pdf_links (token, tenant_id, event_id, filename, size_bytes, sha256, created_at)"
            # One placeholder per column.
            " VALUES (?, ?, ?, ?, ?, ?, ?)",
            # Bind values: sanitized filename, byte length and SHA-256 of the content.
            (token, tenant["id"], event_id, safe_filename(filename), len(data),
             hashlib.sha256(data).hexdigest(), now))
        # Month total including this upload, read inside the same transaction.
        after = estimate(conn, tenant, period)["total_paise"]
        # Make the event and the PDF row permanent together.
        conn.commit()
    # Any failure, including cancellation, must undo the transaction.
    except BaseException:
        # Undo the event and row inserts.
        conn.rollback()
        # Delete the temporary file.
        tmp.unlink(missing_ok=True)
        # Re-raise so the API reports the original error.
        raise
    # Atomically move the finished file into place only after the commit succeeded.
    tmp.replace(path)
    # Reload the stored row to build the response.
    row = conn.execute("SELECT * FROM pdf_links WHERE token = ?", (token,)).fetchone()
    # Answer 201 with the link, the paise charged (difference in estimate) and the new month total.
    return 201, {**row_out(row, base_url), "status": "accepted", "charged_paise": after - before,
                 "estimate_total_paise": after}


# List a tenant's PDF links, newest first, optionally limited to one billing month.
def list_for(conn: sqlite3.Connection, tenant_id: str, period: str | None, base_url: str) -> list[dict]:
    # Load the tenant's links; rowid breaks ties between same-second uploads.
    rows = conn.execute("SELECT * FROM pdf_links WHERE tenant_id = ? ORDER BY created_at DESC, rowid DESC",
                        # Bind the tenant.
                        (tenant_id,)).fetchall()
    # Convert rows to response dicts.
    out = [row_out(r, base_url) for r in rows]
    # Keep only the requested month when a period filter was given.
    return [r for r in out if period is None or r["period"] == period]
