# Tests for scripts/seed.py: runs the real seed into a temp database and checks the results.
# Run with `pytest`; they guard the Week 1 checkpoint (C1/C2 totals, idempotent load, hashed keys).
"""Week 1 checkpoint: the seed loads the CSV once per event and the totals match C1 and C2."""
# hashlib recomputes the SHA-256 of printed keys to verify what was stored.
import hashlib
# sqlite3 provides IntegrityError for the unique-constraint check.
import sqlite3

# pytest for fixtures and raises.
import pytest

# Database helpers: connect, monthly_usage and load_plan.
from app import db
# Pricing functions to turn seeded usage into an invoice total.
from app.pricing import build_invoice, format_inr
# The seed script, imported as a module so main() can be called directly.
from scripts import seed


# Fixture: run the whole seed once per test against a throwaway database.
@pytest.fixture()
# tmp_path gives a temp folder, monkeypatch sets env vars safely, capsys captures printed output.
def seeded(tmp_path, monkeypatch, capsys):
    # Database file inside the temp folder.
    path = tmp_path / "seed.db"
    # Point the app at this file via METERLEDGER_DB, so the real data/ database is untouched.
    monkeypatch.setenv("METERLEDGER_DB", str(path))
    # Run the seed with no CLI arguments (a fresh database).
    seed.main([])
    # Capture everything the seed printed, including the one-time API keys.
    out = capsys.readouterr().out
    # Open a connection for the test to query.
    conn = db.connect(path)
    # Hand the connection and the printed output to the test.
    yield conn, out
    # Teardown: close the connection after the test.
    conn.close()


# C1 and C2 totals must come out of the seeded data exactly.
def test_seed_totals_match_c1_and_c2(seeded):
    # Unpack the connection and ignore the printed output.
    conn, _ = seeded
    # ShopKart's September usage per meter.
    shopkart = db.monthly_usage(conn, "t_shopkart", "2026-09")
    # 135,400 calls and 2,350 emails, deduplicated.
    assert shopkart == {"api_calls": 135_400, "emails_sent": 2_350}
    # Price it on the Starter plan from the database: Rs 3,065.00 (C1).
    assert format_inr(build_invoice(db.load_plan(conn, "starter"), shopkart)["total_paise"]) == "₹3,065.00"
    # TinyBot's September usage.
    tinybot = db.monthly_usage(conn, "t_tinybot", "2026-09")
    # 8,200 calls and no emails.
    assert tinybot == {"api_calls": 8_200}
    # Free plan total is Rs 0.00 (C2).
    assert format_inr(build_invoice(db.load_plan(conn, "free"), tinybot)["total_paise"]) == "₹0.00"


# Retried CSV rows must be stored once, and the database must enforce it.
def test_csv_retries_are_stored_once(seeded):
    # Unpack the connection and the printed output.
    conn, out = seeded
    # Count all rows and distinct (tenant, event_id) pairs; they must match.
    rows = conn.execute("SELECT COUNT(*), COUNT(DISTINCT tenant_id || '/' || event_id) FROM usage_events").fetchone()
    # Equal counts mean no event was stored twice.
    assert rows[0] == rows[1]
    # The seed summary reports skipped duplicates and zero conflicts.
    assert "duplicates skipped" in out and "conflicts 0" in out
    # Inserting an existing (tenant_id, event_id) directly must fail with an integrity error.
    with pytest.raises(sqlite3.IntegrityError):
        # Raw insert reusing event shk-2026-09-01-0001, which the seed already stored.
        conn.execute("INSERT INTO usage_events (tenant_id, event_id, meter_id, quantity, occurred_at, period,"
                     " received_at) VALUES ('t_shopkart', 'shk-2026-09-01-0001', 'api_calls', 1,"
                     " '2026-09-01T04:51:10Z', '2026-09', '2026-09-01T04:51:10Z')")


# Only SHA-256 hashes and prefixes are stored, never the raw API key.
def test_only_key_hashes_are_stored(seeded):
    # Unpack the connection and the printed output.
    conn, out = seeded
    # Check every tenant row.
    for row in conn.execute("SELECT id, api_key_hash, key_prefix FROM tenants"):
        # Find the raw key the seed printed for this tenant.
        printed = next(line.split()[1] for line in out.splitlines() if line.strip().startswith(row["id"] + " "))
        # The stored hash equals SHA-256 of the printed key.
        assert row["api_key_hash"] == hashlib.sha256(printed.encode()).hexdigest()
        # The stored prefix is the first 8 characters of the key.
        assert row["key_prefix"] == printed[:8]
        # The raw key does not appear inside the stored hash.
        assert printed not in row["api_key_hash"]


# Totals are printed for every tenant.
def test_totals_are_printed_per_tenant(seeded):
    # Only the output is needed.
    _, out = seeded
    # Check all six sample tenants appear in the report.
    for name in ("ShopKart", "TinyBot", "PayNest", "QuickCab", "MediMinder", "Lumen Labs"):
        # The tenant name must be in the output.
        assert name in out
    # ShopKart's invoice estimate (C1) appears in the report.
    assert "₹3,065.00" in out
