# Tests for the pricing engine (app/pricing.py) and the idempotent event store (app/db.py).
# Covers PRD Section 15 cases C1-C6 plus the tier, rounding and formatting rules behind them.
# Run with `pytest`; no server is needed.
"""PRD Section 15 cases C1–C6, plus the rules the cases depend on."""
# json and Path load the sample plans from data/sample-data.json.
import json
from pathlib import Path

# pytest provides parametrize and the exception assertions used below.
import pytest

# The db module supplies the SQLite schema and record_event for the dedupe test (C6).
from app import db
# Pricing functions under test: tier pricing, per-line rounding, rupee formatting and tier validation.
from app.pricing import (TierError, build_invoice, format_inr, line_amount, price_tiers, tier_label,
                         validate_tiers)

# Load the same sample data the seed script uses, so tests price the real plans.
DATA = json.loads((Path(__file__).resolve().parent.parent / "data" / "sample-data.json").read_text())
# Index plans by id for easy lookup.
PLANS = {p["id"]: p for p in DATA["plans"]}
# The two plans used by most cases: Starter (Rs 499 base) and Free (no base fee).
STARTER, FREE = PLANS["starter"], PLANS["free"]


# ---------------------------------------------------------------- the six PRD cases

# C1: ShopKart on Starter, 135,400 API calls and 2,350 emails, must total Rs 3,065.00.
def test_c1_shopkart_starter_worked_example():
    # Build the invoice from the plan and the month's usage per meter.
    inv = build_invoice(STARTER, {"api_calls": 135_400, "emails_sent": 2_350})
    # Flatten each line to (meter, tier label, units, amount in paise) for comparison.
    lines = [(l["meter_id"], l["tier_label"], l["units"], l["amount_paise"]) for l in inv["lines"]]
    # The calls fill three graduated tiers (free, Rs 20 and Rs 15 per 1,000), then emails at Rs 100 per 1,000.
    assert lines == [
        ("api_calls", "1 to 10,000", 10_000, 0),
        ("api_calls", "10,001 to 100,000", 90_000, 180_000),
        ("api_calls", "100,001+", 35_400, 53_100),
        ("emails_sent", "1+", 2_350, 23_500),
    ]
    # Units across the API-call tiers add up to the usage: nothing lost or double-counted.
    assert sum(l["units"] for l in inv["lines"] if l["meter_id"] == "api_calls") == 135_400
    # Base fee of Rs 499 is 49,900 paise.
    assert inv["base_fee_paise"] == 49_900
    # Total paise: base fee plus all lines.
    assert inv["total_paise"] == 306_500
    # Display formatting: Indian rupee symbol, thousands separator and two decimals.
    assert format_inr(inv["total_paise"]) == "₹3,065.00"


# C2: TinyBot on Free with 8,200 calls stays entirely in the free tier and owes nothing.
def test_c2_tinybot_free_all_in_free_tier():
    # Usage below the free limit.
    inv = build_invoice(FREE, {"api_calls": 8_200, "emails_sent": 0})
    # Only one line is produced, with 8,200 units at 0 paise.
    assert [(l["tier_label"], l["units"], l["amount_paise"]) for l in inv["lines"]] == [("1 to 10,000", 8_200, 0)]
    # The Free plan has no base fee, so the total is 0 paise.
    assert inv["total_paise"] == 0
    # Zero renders as Rs 0.00.
    assert format_inr(inv["total_paise"]) == "₹0.00"


# C3: exactly 10,000 calls fills tier 1 completely; tier 2 gets nothing and produces no line.
def test_c3_exact_boundary_puts_nothing_in_tier_2():
    # Usage exactly on the tier boundary.
    inv = build_invoice(STARTER, {"api_calls": 10_000, "emails_sent": 0})
    # Only the first tier appears.
    assert [l["tier_label"] for l in inv["lines"]] == ["1 to 10,000"]  # tier 2 gets 0 units, no line
    # Total is just the base fee.
    assert inv["total_paise"] == 49_900
    # Rs 499.00.
    assert format_inr(inv["total_paise"]) == "₹499.00"


# C4: one unit past the 100,000 boundary lands in tier 3 and the line is rounded half up to 2 paise.
def test_c4_one_unit_over_boundary_rounds_half_up():
    # One unit into tier 3.
    inv = build_invoice(STARTER, {"api_calls": 100_001})
    # The last line is the tier-3 line.
    tier3 = inv["lines"][-1]
    # 1 unit at 1,500 paise per 1,000 gives 1.5 paise, rounded half up to 2 (integer maths).
    assert (tier3["tier_label"], tier3["units"], tier3["amount_paise"]) == ("100,001+", 1, 2)  # (1,500+500)//1,000
    # Total paise: base fee, tier-2 line and the tier-3 line.
    assert inv["total_paise"] == 229_902
    # Rs 2,299.02.
    assert format_inr(inv["total_paise"]) == "₹2,299.02"


# C5: Free plan with 12,345 calls; the paid tier's amount is rounded once per line.
def test_c5_free_plan_rounding():
    # No emails supplied, so only API calls are priced.
    inv = build_invoice(FREE, {"api_calls": 12_345})
    # The last line is the paid tier.
    paid = inv["lines"][-1]
    # 2,345 paid units at 2,500 paise per 1,000, rounded half up.
    assert (paid["units"], paid["amount_paise"]) == (2_345, 5_863)  # (5,862,500+500)//1,000
    # Rs 58.63.
    assert format_inr(inv["total_paise"]) == "₹58.63"


# C6: retried events must be counted once (idempotency on tenant_id and event_id).
def test_c6_retried_events_are_counted_once(tmp_path):
    # Fresh temporary SQLite database for this test.
    conn = db.connect(tmp_path / "c6.db")
    # Create the schema, including the unique (tenant_id, event_id) constraint.
    db.init_schema(conn)
    # Insert the minimum rows needed: a meter, a plan and a tenant (foreign keys).
    conn.execute("INSERT INTO meters VALUES ('api_calls', 'API calls', 'call', 'sum')")
    # Starter plan with a 49,900 paise base fee.
    conn.execute("INSERT INTO plans VALUES ('starter', 'Starter', 49900, 'INR', 1, '2026-09-01T00:00:00Z')")
    # Tenant row with a dummy key hash and prefix.
    conn.execute("INSERT INTO tenants VALUES ('t_shopkart', 'ShopKart', 'starter', 'hash', 'ml_xxxxx',"
                 " 'active', '2026-09-01T00:00:00Z')")
    # Helper that sends one usage event for ShopKart and returns the store's outcome.
    send = lambda eid, qty: db.record_event(conn, "t_shopkart", eid, "api_calls", qty, "2026-09-03T10:00:00Z")

    # The same event sent three times: stored once, then reported as duplicate twice.
    assert [send("e-1001", 500) for _ in range(3)] == ["accepted", "duplicate", "duplicate"]
    # A different event id is a new event and is accepted.
    assert send("e-1002", 300) == "accepted"
    # Same id with different quantity is a conflict: refused and the original is kept.
    assert send("e-1001", 999) == "conflict"  # same id, different data: refused, not overwritten

    # Sum stored usage for the month.
    usage = db.monthly_usage(conn, "t_shopkart", "2026-09")
    # 500 + 300 = 800 calls; the duplicates and the conflict were not counted.
    assert usage == {"api_calls": 800}  # not 1,800
    # Billing 800 calls stays within the free tier, so the bill is just the Rs 499 base fee.
    assert format_inr(build_invoice(STARTER, usage)["total_paise"]) == "₹499.00"


# ---------------------------------------------------------------- rules behind the cases

# Rounding rules for one line: units x price per 1,000, rounded half up, in paise.
@pytest.mark.parametrize("units, price, expected", [
    # Cases: zero units, 1.5 rounds up, 0.499 rounds down, 0.5 rounds up, a large exact line, and the C5 line.
    (0, 2000, 0), (1, 1500, 2), (1, 499, 0), (1, 500, 1), (90_000, 2000, 180_000), (2_345, 2500, 5_863),
])
# Parametrised check of line_amount against the expected paise.
def test_line_amount_rounds_each_line_half_up(units, price, expected):
    # Compare the computed amount with the expected value.
    assert line_amount(units, price) == expected


# With no usage there are no lines and the total equals the base fee.
def test_zero_usage_gives_no_lines_and_only_the_base_fee():
    # Exact shape of the invoice dict: plan id, base fee, no lines and total.
    assert build_invoice(STARTER, {}) == {"plan_id": "starter", "base_fee_paise": 49_900, "lines": [],
                                          "total_paise": 49_900}


# Usage fills tiers in order: each tier takes up to its capacity and the rest rolls over.
def test_units_fill_tiers_in_order_and_add_up():
    # 250,000 calls priced against the Starter API-call tiers.
    lines = price_tiers(250_000, STARTER["tiers"]["api_calls"])
    # Tier capacities 10,000 and 90,000 are full; the remaining 150,000 land in the open-ended tier.
    assert [l["units"] for l in lines] == [10_000, 90_000, 150_000]


# Tier labels are shown on invoices.
def test_tier_labels():
    # A bounded tier is shown as 'from to to'.
    assert tier_label(1, 10_000) == "1 to 10,000"
    # An open-ended tier is shown as 'from+'.
    assert tier_label(100_001, None) == "100,001+"


# Invalid tier tables must be rejected with a specific message each.
@pytest.mark.parametrize("tiers, message", [
    # Empty list.
    ([], "at least one tier"),
    # First tier must start at unit 1.
    ([{"from": 2, "to": None, "per_1000": 0}], "should start at 1"),
    # Tier starts at 150 after one ends at 100: a gap.
    ([{"from": 1, "to": 100, "per_1000": 0}, {"from": 150, "to": None, "per_1000": 5}], "gap"),
    # Tier starts at 90 while the previous ends at 100: an overlap.
    ([{"from": 1, "to": 100, "per_1000": 0}, {"from": 90, "to": None, "per_1000": 5}], "overlap"),
    # A tier with no upper limit that is not last.
    ([{"from": 1, "to": None, "per_1000": 0}, {"from": 2, "to": None, "per_1000": 5}], "only the last tier"),
    # The last tier must be open-ended.
    ([{"from": 1, "to": 100, "per_1000": 0}], "must have no upper limit"),
    # Negative price.
    ([{"from": 1, "to": None, "per_1000": -1}], "price per 1,000"),
    # Price must be a whole number of paise, not a fraction.
    ([{"from": 1, "to": None, "per_1000": 2.5}], "price per 1,000"),
])
# Each bad table raises TierError whose message mentions the problem.
def test_validate_tiers_rejects_bad_tiers(tiers, message):
    # Assert the error type and its message pattern.
    with pytest.raises(TierError, match=message):
        # Run the validator on the bad table.
        validate_tiers(tiers)


# Every plan shipped in the sample data has valid tiers.
def test_sample_plans_have_valid_tiers():
    # Loop through all plans.
    for plan in DATA["plans"]:
        # Each plan has one tier list per meter.
        for tiers in plan["tiers"].values():
            # Validation must not raise.
            validate_tiers(tiers)


# Usage on a meter the plan does not price is an error, not a silent zero.
def test_usage_for_an_unpriced_meter_is_an_error():
    # Expect ValueError mentioning the missing meter's tiers.
    with pytest.raises(ValueError, match="no tiers for meter"):
        # Plan that prices only API calls.
        build_invoice({"id": "x", "base_fee_paise": 0, "tiers": {"api_calls": FREE["tiers"]["api_calls"]}},
                      # Usage includes emails, which this plan has no tiers for.
                      {"emails_sent": 10})


# Units must be non-negative whole numbers; booleans are rejected too.
@pytest.mark.parametrize("bad", [-1, 1.5, True])
# Check that each invalid value is refused.
def test_units_must_be_whole_and_non_negative(bad):
    # Any ValueError is acceptable.
    with pytest.raises(ValueError):
        # Run the tier pricing with the bad units.
        price_tiers(bad, FREE["tiers"]["api_calls"])


# Currency formatting for paise: zero, a few paise, a typical bill, a large amount and a negative.
@pytest.mark.parametrize("paise, text", [(0, "₹0.00"), (5, "₹0.05"), (306_500, "₹3,065.00"),
                                         (12_345_678, "₹123,456.78"), (-250, "-₹2.50")])
# Check the formatted text.
def test_format_inr(paise, text):
    # Compare with the expected string.
    assert format_inr(paise) == text
