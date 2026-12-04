"""sqlite3 helpers: open the database, apply schema.sql, read plans, store events idempotently."""
# Defer annotation evaluation so `X | None` hints work on older Python.
from __future__ import annotations

# Read the METERLEDGER_DB environment override and accept path-like arguments.
import os
# Standard-library embedded database; no server needed for the MVP.
import sqlite3
# Used for UTC timestamps and for deriving the billing period.
from datetime import datetime, timezone
# Path objects for the database and schema file locations.
from pathlib import Path

# Repository root (two levels above this file).
ROOT = Path(__file__).resolve().parent.parent
# schema.sql sits next to this module.
SCHEMA = Path(__file__).with_name("schema.sql")
# Default database file under data/ when no override is set.
DEFAULT_DB = ROOT / "data" / "meterledger.db"


# Resolve which database file to use.
def db_path() -> Path:
    """Database file: ``$METERLEDGER_DB`` if set, else ``data/meterledger.db``."""
    # Tests or deployments can point at another file via METERLEDGER_DB.
    return Path(os.environ.get("METERLEDGER_DB", DEFAULT_DB))


# Open one connection; callers close it (the API does so once per request).
def connect(path: str | os.PathLike | None = None, *, any_thread: bool = False) -> sqlite3.Connection:
    """Open the database. ``any_thread=True`` lets one request's connection move between the
    worker threads FastAPI uses for that request (it is still never shared between requests)."""
    # any_thread=True turns off sqlite's same-thread guard for FastAPI's thread pool.
    conn = sqlite3.connect(str(path or db_path()), check_same_thread=not any_thread)
    # Rows can be read by column name, e.g. row["plan_id"].
    conn.row_factory = sqlite3.Row
    # SQLite ignores foreign keys unless enabled per connection.
    conn.execute("PRAGMA foreign_keys = ON")
    # Hand the configured connection to the caller.
    return conn


# Create all tables and indexes; schema.sql uses IF NOT EXISTS so reruns are safe.
def init_schema(conn: sqlite3.Connection) -> None:
    # Run the whole schema.sql file as one script.
    conn.executescript(SCHEMA.read_text(encoding="utf-8"))


# Current time as a UTC ISO-8601 string, the format stored in every timestamp column.
def utc_now() -> str:
    # Second precision with a trailing Z, e.g. 2026-09-01T04:51:10Z.
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


# Map a timestamp to its billing period; a month is always a UTC calendar month.
def period_of(timestamp: str) -> str:
    """``"2026-09-01T04:51:10Z"`` → ``"2026-09"`` (UTC calendar month)."""
    # Parse the timestamp; fromisoformat needs +00:00 rather than a trailing Z.
    dt = datetime.fromisoformat(timestamp.replace("Z", "+00:00"))
    # Naive timestamps are ambiguous; require an explicit offset so billing months are exact.
    if dt.tzinfo is None:
        # Reject timestamps without a UTC offset.
        raise ValueError("timestamp must include a UTC offset, e.g. 2026-09-01T04:51:10Z")
    # Convert to UTC first, then keep only YYYY-MM.
    return dt.astimezone(timezone.utc).strftime("%Y-%m")


# Read a plan and its tiers from the database into the shape pricing.build_invoice expects.
def load_plan(conn: sqlite3.Connection, plan_id: str) -> dict:
    """Rebuild a plan in the sample-data.json shape that :func:`app.pricing.build_invoice` takes."""
    # Fetch the plan header (name and base fee in paise).
    row = conn.execute("SELECT id, name, base_fee_paise FROM plans WHERE id = ?", (plan_id,)).fetchone()
    # An unknown plan id is a caller error, not an empty plan.
    if row is None:
        # Signal the missing plan to the caller.
        raise KeyError(f"unknown plan {plan_id!r}")
    # Tiers grouped by meter id.
    tiers: dict[str, list[dict]] = {}
    # Read all tiers for the plan, ordered so each meter's tiers come back lowest first.
    for t in conn.execute(
        # Query the plan's price tiers (ordered query continues on the next line).
        "SELECT meter_id, from_unit, to_unit, price_per_1000_paise FROM price_tiers"
        # Filter to this plan; ordering keeps tiers contiguous in sequence.
        " WHERE plan_id = ? ORDER BY meter_id, from_unit", (plan_id,)):
        # Append this tier to its meter's list, creating the list on first use.
        tiers.setdefault(t["meter_id"], []).append(
            # Translate column names to the sample-data.json keys: from, to, per_1000.
            {"from": t["from_unit"], "to": t["to_unit"], "per_1000": t["price_per_1000_paise"]})
    # Return the plan dict: id, name, base fee in paise and tiers per meter.
    return {"id": row["id"], "name": row["name"], "base_fee_paise": row["base_fee_paise"], "tiers": tiers}


# Idempotent write of one usage event; the (tenant_id, event_id) UNIQUE key is the guard.
def record_event(conn: sqlite3.Connection, tenant_id: str, event_id: str, meter_id: str,
                 # Continuation of the signature: units used and the event's own UTC timestamp.
                 quantity: int, occurred_at: str) -> str:
    """Store one usage event exactly once.

    Returns ``"accepted"`` for a new event, ``"duplicate"`` when the same event was already stored
    (a harmless retry), or ``"conflict"`` when the event id was reused with different data — the
    API turns that into ``409 event_id_reused`` in Week 2.
    """
    # Insert the event; ON CONFLICT DO NOTHING makes a repeated event a no-op instead of an error.
    cur = conn.execute(
        # Columns include the derived billing period and the server receive time.
        "INSERT INTO usage_events (tenant_id, event_id, meter_id, quantity, occurred_at, period, received_at)"
        # One placeholder per column; ON CONFLICT on the idempotency key skips repeats.
        " VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (tenant_id, event_id) DO NOTHING",
        # Bind values; period comes from occurred_at and received_at from the server clock.
        (tenant_id, event_id, meter_id, quantity, occurred_at, period_of(occurred_at), utc_now()))
    # One row inserted means this was a brand-new event.
    if cur.rowcount == 1:
        # Tell the caller the event was stored and will be billed.
        return "accepted"
    # Not inserted: load the stored event to tell a harmless retry from a reused event id.
    old = conn.execute(
        # Fetch the stored event's identifying fields.
        "SELECT meter_id, quantity, occurred_at FROM usage_events WHERE tenant_id = ? AND event_id = ?",
        # Bind the same idempotency key.
        (tenant_id, event_id)).fetchone()
    # True when meter, quantity and timestamp all match the stored event.
    same = (old["meter_id"], old["quantity"], old["occurred_at"]) == (meter_id, quantity, occurred_at)
    # Identical resend is a duplicate (not billed again); different data under the same id is a conflict.
    return "duplicate" if same else "conflict"


# Sum usage per meter for one tenant and billing period (the input to pricing).
def monthly_usage(conn: sqlite3.Connection, tenant_id: str, period: str) -> dict[str, int]:
    """Total units per meter for one tenant and month, e.g. ``{"api_calls": 135400, ...}``."""
    # Aggregate stored events by meter for the tenant and month.
    rows = conn.execute(
        # Total quantity per meter.
        "SELECT meter_id, SUM(quantity) AS units FROM usage_events"
        # Scoped to one tenant and period, grouped by meter.
        " WHERE tenant_id = ? AND period = ? GROUP BY meter_id", (tenant_id, period))
    # Meter id to total units; meters with no events are absent.
    return {r["meter_id"]: r["units"] for r in rows}
