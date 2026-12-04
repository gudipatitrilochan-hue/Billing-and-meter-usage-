-- MeterLedger schema (PRD Section 8). SQLite 3.
-- Money is always INTEGER paise. Timestamps are UTC ISO-8601 text ("2026-09-01T04:51:10Z").
-- Billing periods are UTC calendar months written "YYYY-MM".

-- SQLite enforces foreign keys only when this is switched on for the connection.
PRAGMA foreign_keys = ON;

-- Seeded, read-only in the MVP.
-- Meters: the three billable usage types.
CREATE TABLE IF NOT EXISTS meters (
    -- Meter id, limited to the three known meters.
    id          TEXT PRIMARY KEY CHECK (id IN ('api_calls', 'emails_sent', 'pdf_links')),
    -- Display name.
    name        TEXT NOT NULL,
    -- Unit noun for the meter.
    unit        TEXT NOT NULL,                      -- 'call' | 'email' | 'pdf'
    -- Only summing is supported in the MVP.
    aggregation TEXT NOT NULL DEFAULT 'sum' CHECK (aggregation = 'sum')
);

-- Plans: a monthly base fee plus per-meter tiers (price_tiers).
CREATE TABLE IF NOT EXISTS plans (
    -- Plan id, e.g. starter.
    id             TEXT PRIMARY KEY,
    -- Plan display name.
    name           TEXT NOT NULL,
    -- Monthly base fee in integer paise; never negative.
    base_fee_paise INTEGER NOT NULL CHECK (base_fee_paise >= 0),
    -- Always INR.
    currency       TEXT NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
    -- 1 = offered on the public price list, 0 = hidden.
    active         INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    -- UTC creation time.
    created_at     TEXT NOT NULL
);

-- Per plan and meter: first tier starts at 1, tiers are contiguous with no gaps or overlaps,
-- and only the last tier has to_unit = NULL. app/pricing.py:validate_tiers enforces the
-- contiguity rules before rows are written; the constraints below catch the rest.
-- Price tiers: one graduated band per plan and meter.
CREATE TABLE IF NOT EXISTS price_tiers (
    -- Surrogate row id.
    id                   INTEGER PRIMARY KEY,
    -- Owning plan.
    plan_id              TEXT NOT NULL REFERENCES plans(id),
    -- Meter the tier prices.
    meter_id             TEXT NOT NULL REFERENCES meters(id),
    -- First unit of the band (1-based).
    from_unit            INTEGER NOT NULL CHECK (from_unit >= 1),
    -- Last unit of the band; NULL means open-ended (last tier only).
    to_unit              INTEGER CHECK (to_unit IS NULL OR to_unit >= from_unit),
    -- Rate in paise per 1,000 units.
    price_per_1000_paise INTEGER NOT NULL CHECK (price_per_1000_paise >= 0),
    -- No two tiers can start at the same unit for a plan and meter.
    UNIQUE (plan_id, meter_id, from_unit)
);

-- The raw API key is shown once at creation and never stored; only its SHA-256 hash is kept.
-- Tenants: the customers who send usage and receive invoices.
CREATE TABLE IF NOT EXISTS tenants (
    -- Tenant id.
    id           TEXT PRIMARY KEY,
    -- Tenant display name.
    name         TEXT NOT NULL,
    -- Plan the tenant is billed on.
    plan_id      TEXT NOT NULL REFERENCES plans(id),
    -- SHA-256 of the API key; UNIQUE so a key maps to exactly one tenant.
    api_key_hash TEXT NOT NULL UNIQUE,
    -- Short prefix so the owner can recognise a key without storing it.
    key_prefix   TEXT NOT NULL,                     -- first 8 chars, for display only
    -- Suspended tenants are rejected with 403.
    status       TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
    -- UTC creation time.
    created_at   TEXT NOT NULL
);

-- UNIQUE(tenant_id, event_id) is the idempotency guarantee: a retried event can never be
-- stored (or billed) twice.
-- Usage events: one row per metered action, the raw input to billing.
CREATE TABLE IF NOT EXISTS usage_events (
    -- Surrogate row id.
    id          INTEGER PRIMARY KEY,
    -- Tenant that sent the event.
    tenant_id   TEXT NOT NULL REFERENCES tenants(id),
    -- Client-chosen event id, 1 to 128 characters.
    event_id    TEXT NOT NULL CHECK (length(event_id) BETWEEN 1 AND 128),
    -- Which meter the event counts toward.
    meter_id    TEXT NOT NULL REFERENCES meters(id),
    -- Units used; must be positive.
    quantity    INTEGER NOT NULL CHECK (quantity > 0),
    -- When the usage happened (UTC, from the client).
    occurred_at TEXT NOT NULL,
    -- Billing month YYYY-MM derived from occurred_at; GLOB checks the shape.
    period      TEXT NOT NULL CHECK (period GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]'),
    -- When the server stored the event.
    received_at TEXT NOT NULL,
    -- Enforces idempotency at the database level.
    UNIQUE (tenant_id, event_id)
);
-- Index for the monthly totals query (tenant, month, meter).
CREATE INDEX IF NOT EXISTS ix_usage_tenant_period_meter
    -- Index columns match the WHERE and GROUP BY of monthly usage.
    ON usage_events (tenant_id, period, meter_id);

-- Week 3 fills these in; the tables exist from Week 1 so the schema is complete.
-- Invoices: one header row per tenant and month.
CREATE TABLE IF NOT EXISTS invoices (
    -- Surrogate row id.
    id             INTEGER PRIMARY KEY,
    -- Human invoice number; UNIQUE, and NULL while still a draft.
    number         TEXT UNIQUE,                     -- INV-YYYYMM-NNNN, assigned only on finalize
    -- Invoiced tenant.
    tenant_id      TEXT NOT NULL REFERENCES tenants(id),
    -- Billing month YYYY-MM.
    period         TEXT NOT NULL,
    -- Plan used to price the invoice.
    plan_id        TEXT NOT NULL REFERENCES plans(id),
    -- Lifecycle: draft, finalized, paid or void.
    status         TEXT NOT NULL DEFAULT 'draft'
                   -- Restrict status to those four values.
                   CHECK (status IN ('draft', 'finalized', 'paid', 'void')),
    -- Base fee charged, in paise.
    base_fee_paise INTEGER NOT NULL CHECK (base_fee_paise >= 0),
    -- Invoice total in paise, base fee plus usage lines.
    total_paise    INTEGER NOT NULL CHECK (total_paise >= 0),
    -- UTC creation time.
    created_at     TEXT NOT NULL,
    -- Set when the invoice is finalized (locks the period).
    finalized_at   TEXT,
    -- Set when payment is recorded.
    paid_at        TEXT,
    -- Why the invoice was voided.
    void_reason    TEXT
);
-- One live invoice per tenant per month; a voided one may be replaced.
-- Partial unique index: one non-void invoice per tenant and month.
CREATE UNIQUE INDEX IF NOT EXISTS ux_invoices_tenant_period_live
    -- Voided rows are excluded so a replacement can be issued.
    ON invoices (tenant_id, period) WHERE status <> 'void';

-- Lines are a snapshot: later plan edits never change them.
-- Invoice lines: one priced tier slice per row.
CREATE TABLE IF NOT EXISTS invoice_lines (
    -- Surrogate row id.
    id                   INTEGER PRIMARY KEY,
    -- Parent invoice; lines are deleted with it (ON DELETE CASCADE).
    invoice_id           INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
    -- Meter id copied as text (snapshot, no foreign key).
    meter_id             TEXT NOT NULL,
    -- Tier label copied at invoice time.
    tier_label           TEXT NOT NULL,             -- e.g. '10,001 to 100,000'
    -- Units billed in this tier.
    units                INTEGER NOT NULL CHECK (units >= 0),
    -- Tier rate copied at invoice time, paise per 1,000.
    price_per_1000_paise INTEGER NOT NULL CHECK (price_per_1000_paise >= 0),
    -- Line amount in paise, rounded half up per line.
    amount_paise         INTEGER NOT NULL CHECK (amount_paise >= 0)
);

-- PDF links: a tenant uploads a PDF, the server stores the file and returns a link that opens it.
-- Each upload is also one usage event on the pdf_links meter (priced ₹20 per PDF in every plan),
-- so the charge flows through the same idempotent usage_events table and pricing engine.
-- event_id is "pdf-" + the client's Idempotency-Key (or the token), so a retried upload is never billed twice.
-- PDF links table: metadata for each stored PDF (the file itself lives on disk).
CREATE TABLE IF NOT EXISTS pdf_links (
    -- Link token, the primary key; the length check rejects short guessable values.
    token       TEXT PRIMARY KEY CHECK (length(token) >= 16),   -- unguessable, used in the link /p/{token}
    -- Owning tenant.
    tenant_id   TEXT NOT NULL REFERENCES tenants(id),
    -- Matching usage event id (pdf- plus idempotency key or token).
    event_id    TEXT NOT NULL,
    -- Sanitized download name.
    filename    TEXT NOT NULL,
    -- File size; empty files are rejected.
    size_bytes  INTEGER NOT NULL CHECK (size_bytes > 0),
    -- SHA-256 of the file content for integrity.
    sha256      TEXT NOT NULL,
    -- UTC upload time.
    created_at  TEXT NOT NULL,
    -- One PDF per tenant and event id, so a retried upload cannot create a second row.
    UNIQUE (tenant_id, event_id)
);
-- Index for listing a tenant's PDFs newest first.
CREATE INDEX IF NOT EXISTS ix_pdf_links_tenant ON pdf_links (tenant_id, created_at);
