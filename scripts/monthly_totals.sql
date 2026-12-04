-- Monthly usage per tenant (PRD Week 1 checkpoint: "seed totals printed per tenant").
-- Run it directly with:  sqlite3 -header -column data/meterledger.db < scripts/monthly_totals.sql
SELECT
    -- Tenant display name.
    t.name                                                              AS tenant,
    -- Plan the tenant is on; used to price the estimate.
    t.plan_id                                                           AS plan,
    -- Billing period (YYYY-MM).
    e.period                                                            AS period,
    -- Pivot per meter: sum quantities of this meter only, 0 for other meters.
    SUM(CASE WHEN e.meter_id = 'api_calls'   THEN e.quantity ELSE 0 END) AS api_calls,
    SUM(CASE WHEN e.meter_id = 'emails_sent' THEN e.quantity ELSE 0 END) AS emails_sent,
    SUM(CASE WHEN e.meter_id = 'pdf_links'   THEN e.quantity ELSE 0 END) AS pdf_links,
    -- Number of stored usage events, after retries were removed by idempotency.
    COUNT(*)                                                            AS events
-- One row per stored usage event (each stored once per tenant_id, event_id).
FROM usage_events AS e
-- Attach the tenant so name and plan are available.
JOIN tenants AS t ON t.id = e.tenant_id
-- One output row per tenant and month.
GROUP BY t.id, e.period
-- Stable, readable order.
ORDER BY t.name, e.period;
