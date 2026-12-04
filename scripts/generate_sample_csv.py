"""Generate data/cloud_api_usage_sample.csv, the simulated metering export the seed loads.

The PRD's dataset is a simulated AWS/GCP API-usage metering CSV, so this script builds one
deterministically (same seed → same file). It is already committed; rerun it only to change the data:

    python scripts/generate_sample_csv.py

Built-in checks:
* C1: ShopKart, September 2026 = 135,400 API calls and 2,350 emails  → ₹3,065.00 on Starter
* C2: TinyBot,  September 2026 =   8,200 API calls and 0 emails      → ₹0.00 on Free
* About 4% of rows are exact retries of an earlier row (same event_id). A month-end spreadsheet
  would count them twice; the seed must count them once.
"""
# Lazy type hints so built-in generics like list[int] work everywhere.
from __future__ import annotations

# calendar.monthrange gives the number of days in a month.
import calendar
# CSV writer for the output file.
import csv
# Seeded random generator makes the output reproducible.
import random
# Timezone-aware UTC datetimes for event timestamps.
from datetime import datetime, timedelta, timezone
# Path for the output location.
from pathlib import Path

# Output file: data/cloud_api_usage_sample.csv at the repo root, which the seed script loads.
OUT = Path(__file__).resolve().parent.parent / "data" / "cloud_api_usage_sample.csv"
# Fixed RNG seed so reruns produce byte-identical data.
SEED = 20260901
# Fraction of rows duplicated as client retries (about 4%).
RETRY_SHARE = 0.04

# tenant_id: (event-id prefix, {period: (api_calls, emails_sent)})
TARGETS = {
    # ShopKart (Starter plan): monthly API calls and emails; September must hit the C1 totals exactly.
    "t_shopkart":   ("shk", {"2026-07": (98_700, 1_920),   "2026-08": (117_250, 2_080), "2026-09": (135_400, 2_350)}),
    # TinyBot (Free plan): September 8,200 calls and no emails, the C2 case.
    "t_tinybot":    ("tnb", {"2026-07": (5_400, 0),        "2026-08": (6_900, 0),       "2026-09": (8_200, 0)}),
    # PayNest: high-volume tenant, reaching the top price tier.
    "t_paynest":    ("pyn", {"2026-07": (412_000, 6_800),  "2026-08": (468_500, 7_450), "2026-09": (521_300, 8_120)}),
    # QuickCab: mid-volume tenant.
    "t_quickcab":   ("qcb", {"2026-07": (64_200, 880),     "2026-08": (71_800, 940),    "2026-09": (69_500, 1_010)}),
    # MediMinder: small tenant; September 12,345 calls matches the C5 rounding case.
    "t_mediminder": ("mdm", {"2026-07": (11_900, 310),     "2026-08": (13_450, 365),    "2026-09": (12_345, 400)}),
    # Lumen Labs: large tenant.
    "t_lumenlabs":  ("lml", {"2026-07": (188_000, 3_900),  "2026-08": (204_600, 4_250), "2026-09": (231_750, 4_610)}),
}
# The PRD's sample-data.json excerpt: this exact event must exist in the CSV too.
# Fixed event that mirrors the PRD sample-data.json excerpt: (tenant, period, meter, quantity, time).
ANCHOR = ("t_shopkart", "2026-09", "api_calls", 500, datetime(2026, 9, 1, 4, 51, 10, tzinfo=timezone.utc))


# Split a total into random positive parts that sum exactly to it, so monthly totals stay exact.
def split(total: int, parts: int, rng: random.Random) -> list[int]:
    """Split ``total`` into ``parts`` positive integers that add up exactly."""
    # Nothing to split: a zero total produces no events.
    if total == 0:
        return []
    # Never more parts than units, and at least one part.
    parts = max(1, min(parts, total))
    # Random relative weights give uneven but realistic event sizes.
    weights = [rng.uniform(0.4, 1.6) for _ in range(parts)]
    # Normaliser so the weights add up to one.
    scale = sum(weights)
    # Proportional integer shares, each at least 1; rounding leaves a small remainder.
    out = [max(1, int(total * w / scale)) for w in weights]
    # Remainder (positive or negative) to distribute.
    diff = total - sum(out)
    # Rotating index so the remainder is spread across parts.
    i = 0
    # Loop until the parts sum exactly to the total.
    while diff != 0:
        # Pick the next part round-robin.
        j = i % parts
        # Too small: add one unit to this part.
        if diff > 0:
            # Add one unit and reduce the remainder (two statements on this line).
            out[j] += 1; diff -= 1
        # Too large: remove one unit, but never drop a part below 1.
        elif out[j] > 1:
            # Remove one unit and reduce the surplus (two statements on this line).
            out[j] -= 1; diff += 1
        # Advance to the next part.
        i += 1
    # Return the parts; their sum equals the requested total.
    return out


def random_time(period: str, rng: random.Random) -> datetime:
    # Parse 'YYYY-MM' into integer year and month.
    year, month = map(int, period.split("-"))
    # Number of days in that month.
    days = calendar.monthrange(year, month)[1]
    # First instant of the month in UTC.
    start = datetime(year, month, 1, tzinfo=timezone.utc)
    # Add a random number of seconds within the month, so the event always falls inside the period.
    return start + timedelta(seconds=rng.randrange(days * 86_400))


def main() -> None:
    # New seeded generator, so output is deterministic.
    rng = random.Random(SEED)
    # All event rows, before retries are added.
    rows: list[dict] = []
    # Loop over tenants, with their event-id prefix and monthly targets.
    for tenant_id, (prefix, months) in TARGETS.items():
        # Loop over each month's target API calls and emails.
        for period, (calls, emails) in months.items():
            # Events for this tenant-month as (time, meter, quantity).
            events: list[tuple[datetime, str, int]] = []
            # True for the one tenant-month that contains the PRD anchor event.
            anchored = (tenant_id, period) == ANCHOR[:2]
            # Reserve the anchor's quantity so the monthly total still comes out exact.
            call_total = calls - ANCHOR[3] if anchored else calls
            # Generate events per meter; the average event size sets how many events are created.
            for meter, total, per_event in (("api_calls", call_total, 2_500), ("emails_sent", emails, 45)):
                # Split the meter total into event quantities, at least 6 events.
                for qty in split(total, max(6, total // per_event), rng):
                    # Random time within the month.
                    t = random_time(period, rng)
                    # Keep generated events after the anchor so the anchor stays the earliest event of the month.
                    if anchored and t <= ANCHOR[4] + timedelta(seconds=1):
                        # Move the time to a random point between 1 minute and 1 day after the anchor.
                        t = ANCHOR[4] + timedelta(seconds=rng.randrange(60, 86_400))
                    # Record the generated event.
                    events.append((t, meter, qty))
            # Add the anchor event itself, exactly as in sample-data.json.
            if anchored:
                # Anchor tuple fields: meter and quantity, and the time.
                events.append((ANCHOR[4], ANCHOR[2], ANCHOR[3]))
            # Chronological order so event-ids are assigned in time order.
            events.sort()
            # Per-day counter used to build unique event ids.
            seq_by_day: dict[str, int] = {}
            # Walk the events in time order.
            for t, meter, qty in events:
                # Calendar day used in the event id.
                day = t.strftime("%Y-%m-%d")
                # Next sequence number for that day.
                seq_by_day[day] = seq_by_day.get(day, 0) + 1
                # Build the CSV row.
                rows.append({
                    "tenant_id": tenant_id,
                    # Event id: prefix, date and a per-day sequence, unique per tenant.
                    "event_id": f"{prefix}-{day}-{seq_by_day[day]:04d}",
                    "meter": meter,
                    "quantity": qty,
                    "timestamp": t.strftime("%Y-%m-%dT%H:%M:%SZ"),
                })

    # Retries: the client timed out and sent the very same event again.
    # Duplicate a random 4% of rows verbatim (same event_id): retries the seed must store only once.
    retries = [dict(r) for r in rng.sample(rows, int(len(rows) * RETRY_SHARE))]
    # Append the retries to the row list.
    rows.extend(retries)
    # Sort by time, then tenant and event id, so retries appear naturally mixed in the file.
    rows.sort(key=lambda r: (r["timestamp"], r["tenant_id"], r["event_id"]))

    # Ensure the data folder exists.
    OUT.parent.mkdir(parents=True, exist_ok=True)
    # Write the file with newline='' (csv requirement) in UTF-8.
    with OUT.open("w", newline="", encoding="utf-8") as f:
        # Header columns match what scripts/seed.py reads.
        writer = csv.DictWriter(f, fieldnames=["tenant_id", "event_id", "meter", "quantity", "timestamp"])
        # Write the column names.
        writer.writeheader()
        # Write all rows.
        writer.writerows(rows)
    # Report how many rows were written and how many were retries.
    print(f"wrote {len(rows):,} rows ({len(retries):,} retries) to {OUT.relative_to(OUT.parent.parent)}")


# Run only as a script.
if __name__ == "__main__":
    # Entry point.
    main()
