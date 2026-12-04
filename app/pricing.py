"""MeterLedger pricing engine (PRD Sections 8 and 15).

Pure functions with no I/O, so they are easy to test and reuse from the API later.

Money rules
-----------
* Every amount is an ``int`` number of paise (100 paise = ₹1). No floats anywhere.
* Prices are per 1,000 units: ``price_per_1000_paise = 2000`` means ₹20 per 1,000 calls.
* Each tier line is rounded on its own, half up, to the nearest paisa:
  ``amount = (units * price_per_1000 + 500) // 1000``.

Tiers are *graduated*: units fill tier 1 first, the overflow goes to tier 2, and so on.
Every tier is billed at its own rate (unlike volume pricing, where one rate covers all units).
"""
# Defer annotation evaluation so the `X | None` type syntax works on older Python versions.
from __future__ import annotations

# Abstract collection types used only for type hints on tier/plan/usage arguments.
from typing import Mapping, Sequence

# The three billable meters; usage for any other meter id is rejected.
METERS = ("api_calls", "emails_sent", "pdf_links")

#: A tier as it appears in sample-data.json: {"from": 1, "to": 10000, "per_1000": 0}.
#: ``to`` is None for the last, open-ended tier.
# Type alias for one tier dict; the string annotation keeps `int | None` lazy.
Tier = Mapping[str, "int | None"]


# Dedicated error type so callers can tell a bad price list from other ValueErrors.
class TierError(ValueError):
    """Raised when a list of tiers breaks the PRD Section 8 rules."""


# Price one slice of units; the single place where paise rounding happens (PRD Section 15).
def line_amount(units: int, price_per_1000_paise: int) -> int:
    """Price ``units`` at a per-1,000 rate, rounded half up to a whole paisa."""
    # Negative usage or price is never valid input for billing.
    if units < 0 or price_per_1000_paise < 0:
        # Reject bad input loudly instead of producing a negative charge.
        raise ValueError("units and price must be >= 0")
    # Integer half-up rounding: adding 500 before //1000 rounds .5 paisa up with no floats.
    return (units * price_per_1000_paise + 500) // 1000


# Build the text label that is snapshotted onto each invoice line.
def tier_label(from_unit: int, to_unit: int | None) -> str:
    """Human label stored on invoice lines, e.g. ``"10,001 to 100,000"`` or ``"100,001+"``."""
    # Open-ended last tier prints as "100,001+".
    if to_unit is None:
        # Thousands-separated lower bound followed by a plus sign.
        return f"{from_unit:,}+"
    # Closed tier prints as "from to to" with thousands separators.
    return f"{from_unit:,} to {to_unit:,}"


# Enforce the PRD Section 8 tier rules before any pricing or storage happens.
def validate_tiers(tiers: Sequence[Tier]) -> None:
    """Check one meter's tiers: start at 1, contiguous, no gaps or overlaps, only the last open.

    Raises :class:`TierError` with a message that names the offending tier (1-based).
    """
    # Every priced meter needs at least one tier.
    if not tiers:
        # Fail with a message naming the problem.
        raise TierError("a meter needs at least one tier")
    # The first tier must start at unit 1; this tracks where the next tier must begin.
    expected_from = 1
    # Walk tiers in order with a 1-based index so errors read "tier 2: ...".
    for i, tier in enumerate(tiers, start=1):
        # Unpack the tier bounds and its per-1,000 price in paise.
        start, end, price = tier["from"], tier["to"], tier["per_1000"]
        # Reject non-integers; bool is excluded because True is an int in Python.
        if not isinstance(start, int) or isinstance(start, bool):
            # Report the offending tier number.
            raise TierError(f"tier {i}: 'from' must be a whole number")
        # Tiers must be contiguous: a start above the expected one is a gap, below it an overlap.
        if start != expected_from:
            # Classify the mismatch so the error message says gap or overlap.
            kind = "gap" if start > expected_from else "overlap"
            # Report the actual vs expected start for the owner to fix.
            raise TierError(f"tier {i}: starts at {start:,} but should start at {expected_from:,} ({kind})")
        # Price must be a whole number of paise, never a float, never negative.
        if not isinstance(price, int) or isinstance(price, bool) or price < 0:
            # Report the invalid price on this tier.
            raise TierError(f"tier {i}: price per 1,000 must be a whole number of paise >= 0")
        # True when this is the final tier in the list.
        is_last = i == len(tiers)
        # An open-ended tier (to = null) is only legal as the last one.
        if end is None:
            # A null upper bound in the middle would swallow all later tiers.
            if not is_last:
                # Report the misplaced open-ended tier.
                raise TierError(f"tier {i}: only the last tier may have no upper limit")
            # Valid open-ended last tier: all rules passed, stop checking.
            return
        # A closed tier needs an integer upper bound that is not below its start.
        if not isinstance(end, int) or isinstance(end, bool) or end < start:
            # Report the bad upper bound.
            raise TierError(f"tier {i}: 'to' must be a whole number >= 'from'")
        # A closed tier at the end would leave higher usage unpriced, so the last tier must be open.
        if is_last:
            # Report the missing open-ended last tier.
            raise TierError(f"tier {i}: the last tier must have no upper limit (to = null)")
        # The next tier must begin one unit after this tier ends (no gap, no overlap).
        expected_from = end + 1


# Graduated pricing: fill each tier in order and price each slice at that tier's own rate.
def price_tiers(units: int, tiers: Sequence[Tier]) -> list[dict]:
    """Split ``units`` across graduated ``tiers`` and price each slice.

    Returns one line per tier that received units (a tier with 0 units gets no line):
    ``{"tier_label", "from_unit", "to_unit", "units", "price_per_1000_paise", "amount_paise"}``.
    """
    # Usage must be a non-negative whole number of units.
    if not isinstance(units, int) or isinstance(units, bool) or units < 0:
        # Reject invalid usage input.
        raise ValueError("units must be a whole number >= 0")
    # Never price against a malformed price list.
    validate_tiers(tiers)
    # Accumulates one invoice line per tier that received units.
    lines: list[dict] = []
    # Units not yet assigned to a tier.
    remaining = units
    # Visit tiers from lowest to highest.
    for tier in tiers:
        # All units are placed; higher tiers get no line.
        if remaining == 0:
            # Stop early so unused tiers produce no zero-unit lines.
            break
        # Unpack this tier's bounds and price.
        start, end, price = tier["from"], tier["to"], tier["per_1000"]
        # How many units this tier can hold; the open-ended last tier takes everything left.
        capacity = remaining if end is None else end - start + 1
        # Units that land in this tier: the smaller of what is left and its capacity.
        take = min(remaining, capacity)
        # Record this slice as one invoice line (the dict keys follow the docstring).
        lines.append({
            # Label shown on the invoice line.
            "tier_label": tier_label(start, end),
            # Tier lower bound.
            "from_unit": start,
            # Tier upper bound, None when open-ended.
            "to_unit": end,
            # Units billed in this tier.
            "units": take,
            # Tier rate, in paise per 1,000 units.
            "price_per_1000_paise": price,
            # Slice price, rounded half up on its own line.
            "amount_paise": line_amount(take, price),
        })
        # Carry the overflow to the next tier.
        remaining -= take
    # Return the per-tier lines for the invoice builder.
    return lines


# Price a tenant's month: base fee plus the graduated lines for every meter.
def build_invoice(plan: Mapping, usage: Mapping[str, int]) -> dict:
    """Price one tenant's monthly usage on ``plan``.

    ``plan`` uses the sample-data.json shape::

        {"id": "starter", "base_fee_paise": 49900,
         "tiers": {"api_calls": [{"from": 1, "to": 10000, "per_1000": 0}, ...], ...}}

    ``usage`` maps meter id to total units, e.g. ``{"api_calls": 135400, "emails_sent": 2350}``.
    Meters missing from ``usage`` count as 0. Usage for a meter the plan does not price is an error,
    so nothing is ever silently left off an invoice.
    """
    # Monthly base fee in paise (defaults to 0 if the plan has none).
    base = plan.get("base_fee_paise", 0)
    # The base fee must be a non-negative whole number of paise.
    if not isinstance(base, int) or isinstance(base, bool) or base < 0:
        # Reject a malformed plan.
        raise ValueError("base_fee_paise must be a whole number of paise >= 0")
    # The plan's price list keyed by meter id.
    tiers_by_meter = plan["tiers"]
    # Meters with non-zero usage that the plan has no tiers for.
    unknown = [m for m, units in usage.items() if units and m not in tiers_by_meter]
    # Usage must never be silently dropped from an invoice.
    if unknown:
        # Name the plan and the unpriced meters, sorted for stable messages.
        raise ValueError(f"plan {plan.get('id')!r} has no tiers for meter(s): {', '.join(sorted(unknown))}")

    # Flat list of invoice lines across all meters.
    lines: list[dict] = []
    # Price each meter the plan covers; missing usage counts as 0.
    for meter, tiers in tiers_by_meter.items():
        # Price this meter's usage across its graduated tiers.
        for line in price_tiers(usage.get(meter, 0), tiers):
            # Tag each tier line with its meter id.
            lines.append({"meter_id": meter, **line})
    # Invoice total in paise: base fee plus the sum of all line amounts.
    total = base + sum(line["amount_paise"] for line in lines)
    # Return the invoice as a plain dict ready to store or render.
    return {"plan_id": plan.get("id"), "base_fee_paise": base, "lines": lines, "total_paise": total}


# Display helper only; stored money stays as integer paise.
def format_inr(paise: int) -> str:
    """``306500`` → ``"₹3,065.00"`` (Western digit grouping, as used throughout the PRD)."""
    # Keep a leading minus for negative amounts.
    sign = "-" if paise < 0 else ""
    # Split paise into whole rupees and the remaining paise.
    rupees, p = divmod(abs(paise), 100)
    # Format as the rupee sign, comma-grouped rupees and two-digit paise.
    return f"{sign}₹{rupees:,}.{p:02d}"

