"""Create data/meterledger.db and load plans, tenants and usage events (PRD Week 1).

    python scripts/seed.py            # build a fresh database and print monthly totals per tenant
    python scripts/seed.py --keep     # load into the existing database instead of starting over

* Plans, tiers and tenants come from data/sample-data.json.
* Usage events come from data/cloud_api_usage_sample.csv (plus the JSON excerpt).
* Every event goes through app.db.record_event, so retried rows in the CSV are stored once.
* Each tenant gets a fresh API key. It is printed once here and only its SHA-256 hash is stored.
"""
# Make type hints lazy so `dict[str, str]` and `X | None` work uniformly on older Python versions.
from __future__ import annotations

# Standard-library imports only: CLI parsing, CSV reading, hashing, JSON, key generation, Counter.
import argparse
# Used to read data/cloud_api_usage_sample.csv row by row.
import csv
# SHA-256 is used to hash tenant API keys before storing them.
import hashlib
# Reads data/sample-data.json (plans, tiers, tenants).
import json
# secrets gives a cryptographically strong random API key.
import secrets
# sys.path is adjusted below so the `app` package can be imported when run as a script.
import sys
# Counter tallies per-outcome counts (accepted / duplicate / conflict).
from collections import Counter
# Path gives OS-independent file locations.
from pathlib import Path

# Repository root: this file lives in scripts/, so go up two levels from its resolved path.
ROOT = Path(__file__).resolve().parent.parent
# Put the repo root first on sys.path so `from app import ...` works without installing the package.
sys.path.insert(0, str(ROOT))

# Database layer (schema, record_event, load_plan); imported after the sys.path change, hence noqa E402.
from app import db  # noqa: E402
# Pricing helpers: tier validation, invoice estimate and rupee formatting, shared with the API.
from app.pricing import build_invoice, format_inr, validate_tiers  # noqa: E402

# Input files and the SQL used for the per-tenant monthly totals report.
SAMPLE_JSON = ROOT / "data" / "sample-data.json"
SAMPLE_CSV = ROOT / "data" / "cloud_api_usage_sample.csv"
TOTALS_SQL = ROOT / "scripts" / "monthly_totals.sql"


# Generate a fresh tenant API key; the `ml_` prefix makes keys recognisable in logs and secret scanners.
def new_api_key() -> str:
    # 24 random bytes, URL-safe base64 encoded: unguessable (about 192 bits of entropy).
    return "ml_" + secrets.token_urlsafe(24)


def load_catalog(conn, data: dict) -> dict[str, str]:
    """Insert meters, plans, tiers and tenants. Returns {tenant_id: raw_api_key}."""
    # One timestamp for every row created in this run.
    now = db.utc_now()
    # Meters are inserted idempotently (INSERT OR IGNORE) so --keep can be re-run safely.
    conn.executemany(
        "INSERT OR IGNORE INTO meters (id, name, unit, aggregation) VALUES (:id, :name, :unit, :aggregation)",
        data["meters"])
    # Each plan carries one tier list per meter.
    for plan in data["plans"]:
        # Reject bad tier definitions (gap, overlap, no open-ended last tier) before anything is stored.
        for meter, tiers in plan["tiers"].items():
            validate_tiers(tiers)
        # Insert the plan with its monthly base fee in paise (100 paise = Rs 1); currency is always INR.
        conn.execute(
            "INSERT OR IGNORE INTO plans (id, name, base_fee_paise, currency, active, created_at)"
            " VALUES (?, ?, ?, 'INR', 1, ?)", (plan["id"], plan["name"], plan["base_fee_paise"], now))
        # Then insert each meter's graduated price tiers: a unit range and a price per 1,000 units in paise.
        for meter, tiers in plan["tiers"].items():
            conn.executemany(
                "INSERT OR IGNORE INTO price_tiers (plan_id, meter_id, from_unit, to_unit, price_per_1000_paise)"
                " VALUES (?, ?, ?, ?, ?)",
                [(plan["id"], meter, t["from"], t["to"], t["per_1000"]) for t in tiers])
    # Raw API keys by tenant id; returned so the caller can print them once.
    keys: dict[str, str] = {}
    # Create each tenant from the sample file.
    for tenant in data["tenants"]:
        # Skip tenants that already exist (--keep run): their key was shown once and cannot be recovered.
        if conn.execute("SELECT 1 FROM tenants WHERE id = ?", (tenant["id"],)).fetchone():
            continue
        # New raw key for this tenant.
        key = new_api_key()
        # Store only the SHA-256 hash and an 8-character prefix for lookup and display, never the raw key.
        conn.execute(
            "INSERT INTO tenants (id, name, plan_id, api_key_hash, key_prefix, status, created_at)"
            " VALUES (?, ?, ?, ?, ?, 'active', ?)",
            (tenant["id"], tenant["name"], tenant["plan_id"],
             hashlib.sha256(key.encode()).hexdigest(), key[:8], now))
        # Remember the raw key so it can be printed once.
        keys[tenant["id"]] = key
    # Return {tenant_id: raw_key} for newly created tenants only.
    return keys


def load_events(conn, data: dict) -> Counter:
    # Counts of record_event results plus the total number of rows read.
    outcomes: Counter = Counter()
    # Start with the small JSON events excerpt (the PRD's anchor event), if present.
    rows = list(data.get("events", []))
    # Open the CSV with newline='' (csv module requirement) and explicit UTF-8.
    with SAMPLE_CSV.open(newline="", encoding="utf-8") as f:
        # Append every CSV row (dicts keyed by header) to the same list.
        rows.extend(csv.DictReader(f))
    # Feed each row through the same idempotent path the live API uses.
    for row in rows:
        # record_event stores an event once per (tenant_id, event_id): returns accepted, duplicate or conflict.
        result = db.record_event(conn, row["tenant_id"], row["event_id"], row["meter"],
                                 int(row["quantity"]), row["timestamp"])
        # Tally the outcome so the summary can show how many retries were skipped.
        outcomes[result] += 1
    # Total rows read, stored under a key that is not an outcome name.
    outcomes["rows"] = len(rows)
    # Return the tally for the summary line.
    return outcomes


def print_totals(conn) -> None:
    # Run the monthly totals query: usage per tenant, plan and period.
    rows = conn.execute(TOTALS_SQL.read_text(encoding="utf-8")).fetchall()
    # Header row with fixed column widths (right-aligned numeric columns).
    head = f"{'Tenant':<12} {'Plan':<8} {'Period':<8} {'API calls':>10} {'Emails':>8} {'PDFs':>5} {'Events':>7} {'Invoice estimate':>17}"
    # Print the header.
    print(head)
    # Underline as wide as the header.
    print("-" * len(head))
    # Cache of plans already loaded, keyed by plan id, so each plan is read from the DB once.
    plans: dict[str, dict] = {}
    # One output row per (tenant, month).
    for r in rows:
        # Load the plan and its tiers on first use, then reuse it.
        plan = plans.setdefault(r["plan"], db.load_plan(conn, r["plan"]))
        # Price that month's usage with the same graduated-tier logic as real invoices; gives the estimate.
        est = build_invoice(plan, {"api_calls": r["api_calls"], "emails_sent": r["emails_sent"],
                                    "pdf_links": r["pdf_links"]})
        # Print one aligned row; thousands separators on counts, and the estimate formatted as rupees from paise.
        print(f"{r['tenant']:<12} {r['plan']:<8} {r['period']:<8} {r['api_calls']:>10,} "
              f"{r['emails_sent']:>8,} {r['pdf_links']:>5,} {r['events']:>7,} {format_inr(est['total_paise']):>17}")


def main(argv: list[str] | None = None) -> None:
    # Describe the CLI using the first line of the module docstring.
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    # --keep loads into the existing database instead of rebuilding it.
    parser.add_argument("--keep", action="store_true", help="keep the existing database")
    # Parse the given argv (None means sys.argv); tests pass an explicit list.
    args = parser.parse_args(argv)

    # Resolve the SQLite file location (METERLEDGER_DB override or the default under data/).
    path = db.db_path()
    # Make sure the data folder exists.
    path.parent.mkdir(parents=True, exist_ok=True)
    # Start from scratch unless --keep was given: delete the old database file.
    if not args.keep and path.exists():
        path.unlink()
    # Load plans, tiers, tenants and meters from the sample JSON.
    data = json.loads(SAMPLE_JSON.read_text(encoding="utf-8"))
    # Open a connection that is closed (and committed) when the block ends.
    with db.connect(path) as conn:
        # Create tables and constraints if absent, including the unique (tenant_id, event_id) key.
        db.init_schema(conn)
        # Insert the catalogue and capture the one-time raw API keys.
        keys = load_catalog(conn, data)
        # Load every event row through the idempotent recording path.
        outcomes = load_events(conn, data)
        # Count rows actually stored, to compare with rows read.
        stored = conn.execute("SELECT COUNT(*) FROM usage_events").fetchone()[0]

        # Show the DB path relative to the repo when possible.
        print(f"Database: {path.relative_to(ROOT) if path.is_relative_to(ROOT) else path}\n")
        # Only print keys if new tenants were created in this run.
        if keys:
            # Keys are shown once because only their hashes are stored.
            print("Tenant API keys (shown once; only the SHA-256 hash is stored):")
            # One line per tenant.
            for tenant_id, key in keys.items():
                print(f"  {tenant_id:<14} {key}")
            # Blank line before the summary.
            print()
        # Summary: rows read vs accepted, duplicate retries skipped, conflicts (same id, different data), rows stored.
        print(f"Events read {outcomes['rows']:,} · accepted {outcomes['accepted']:,} · "
              f"duplicates skipped {outcomes['duplicate']:,} · conflicts {outcomes['conflict']:,} · "
              f"rows in usage_events {stored:,}\n")
        # Print the per-tenant monthly totals and invoice estimates.
        print_totals(conn)


# Run only when executed as a script, not when imported by tests.
if __name__ == "__main__":
    # Entry point.
    main()
