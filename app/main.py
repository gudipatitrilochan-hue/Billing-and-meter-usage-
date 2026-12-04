"""MeterLedger API server (FastAPI).

    uvicorn app.main:app --reload        # http://localhost:8000  (console at /, API docs at /docs)

Serves the console from app/static, the JSON API under /api, and stored PDFs at /p/{token}.
This first slice covers the PDF links feature and the routes its page needs: /me, /usage,
/usage/estimate, /pdfs. The rest of PRD Section 9 (events, batch, invoices) follows in Week 2–3.
"""
# Defer annotation evaluation so `X | None` hints work on older Python.
from __future__ import annotations

# Regex for validating the ?period=YYYY-MM query value.
import re
# Type of the per-request database connection.
import sqlite3
# Lets the startup/shutdown hook be written as one async generator.
from contextlib import asynccontextmanager
# Used to count the days in a month for the daily usage series.
from datetime import date
# Path of the static console folder.
from pathlib import Path
# Return type of the connection dependency.
from typing import Iterator

# FastAPI building blocks: app, dependency injection, headers, uploads.
from fastapi import Depends, FastAPI, File, Header, Request, UploadFile
# Lets request-validation errors be turned into the project's error format.
from fastapi.exceptions import RequestValidationError
# Explicit JSON responses and file streaming for stored PDFs.
from fastapi.responses import FileResponse, JSONResponse
# Serves the web console from app/static.
from fastapi.staticfiles import StaticFiles

# Database helpers and the PDF links feature.
from app import db, pdf_links
# Tenant/admin authentication helpers and their error type.
from app.auth import AuthError, is_admin, tenant_for_key
# The valid meter ids.
from app.pricing import METERS

# Folder holding the console HTML, CSS and JS.
STATIC = Path(__file__).with_name("static")
# Accepts only YYYY-MM with month 01 to 12.
PERIOD_RE = re.compile(r"^\d{4}-(0[1-9]|1[0-2])$")



# Marks lifespan as the app's startup/shutdown context.
@asynccontextmanager
# Runs once at server start: make sure the database and schema exist.
async def lifespan(_: FastAPI):
    # Resolve the database file location.
    path = db.db_path()
    # Create the data/ folder if missing.
    path.parent.mkdir(parents=True, exist_ok=True)
    # Open a connection; the with block commits the schema work.
    with db.connect(path) as conn:      # CREATE TABLE IF NOT EXISTS: safe on an existing database
        # Apply schema.sql.
        db.init_schema(conn)
    # Server runs here; nothing to clean up on shutdown.
    yield


# Create the app; the lifespan hook above runs the schema setup.
app = FastAPI(title="MeterLedger API", version="0.2.0", lifespan=lifespan,
              # Text shown in the /docs page: PDF links are billed at Rs 20 each.
              description="Usage metering and billing. PDF links are billed at ₹20 per PDF.")


# Application error that maps to a JSON error response with an HTTP status.
class ApiError(Exception):
    # Carry the HTTP status, a machine error code and a human detail.
    def __init__(self, status: int, error: str, detail: str):
        # Stored for the exception handler below.
        self.status, self.error, self.detail = status, error, detail


# Register one handler for all three error types below.
@app.exception_handler(ApiError)
# Authentication failures (401/403).
@app.exception_handler(AuthError)
# PDF upload failures (400/409/413/415).
@app.exception_handler(pdf_links.PdfError)
# Turn any of them into the standard body.
async def api_error(_: Request, exc):  # every error is {"error", "detail"} (PRD Section 12)
    # Same {error, detail} shape for every failure, with the error's own status.
    return JSONResponse({"error": exc.error, "detail": exc.detail}, status_code=exc.status)


# Override FastAPI's default 422 body.
@app.exception_handler(RequestValidationError)
# Report bad input in the project's error format.
async def validation_error(_: Request, exc: RequestValidationError):
    # Join each field problem as "field: message", skipping the leading location part.
    detail = "; ".join(f"{'.'.join(map(str, e['loc'][1:]))}: {e['msg']}" for e in exc.errors())
    # Respond 400 invalid_request instead of 422.
    return JSONResponse({"error": "invalid_request", "detail": detail}, status_code=400)


# Dependency: one database connection per request.
def get_conn() -> Iterator[sqlite3.Connection]:
    # any_thread=True because FastAPI may hop worker threads within one request.
    conn = db.connect(any_thread=True)
    # Make sure the connection is closed even if the handler fails.
    try:
        # Give the connection to the route.
        yield conn
    # Runs after the response, success or error.
    finally:
        # Release the connection; it is never shared between requests.
        conn.close()


# Dependency: authenticate the caller from the X-Api-Key header.
def current_tenant(conn: sqlite3.Connection = Depends(get_conn),
                   # Header is read from X-Api-Key (underscore maps to hyphen).
                   x_api_key: str | None = Header(default=None)) -> sqlite3.Row:
    # Return the tenant row or raise a 401/403 AuthError.
    return tenant_for_key(conn, x_api_key)


# Validate the optional ?period= and default to the current UTC month.
def check_period(period: str | None) -> str:
    # No period given: use the current month.
    if period is None:
        # Current UTC month as YYYY-MM.
        return db.period_of(db.utc_now())
    # Reject anything that is not YYYY-MM.
    if not PERIOD_RE.match(period):
        # Tell the client the expected format.
        raise ApiError(400, "bad_period", "period must look like 2026-09")
    # Valid period, returned unchanged.
    return period


# Public root URL of this request, used to build PDF links.
def base_url(request: Request) -> str:
    # Strip the trailing slash so paths append cleanly.
    return str(request.base_url).rstrip("/")


# ---------------------------------------------------------------- API

# GET /api/me: tell the console who is calling (admin or a tenant) and show their plan.
@app.get("/api/me", tags=["auth"])
# Route handler; both key headers are optional and checked below.
def me(conn: sqlite3.Connection = Depends(get_conn), x_api_key: str | None = Header(default=None),
       # Admin key header; only honoured when it matches ADMIN_KEY.
       x_admin_key: str | None = Header(default=None)):
    # A valid admin key short-circuits to the admin role.
    if x_admin_key and is_admin(x_admin_key):
        # Admins have no tenant profile.
        return {"role": "admin"}
    # Otherwise authenticate as a tenant (401/403 on failure).
    t = tenant_for_key(conn, x_api_key)
    # Load the tenant's plan for the profile card.
    plan = db.load_plan(conn, t["plan_id"])
    # Tenant profile; the raw key is never returned, only its prefix.
    return {"role": "tenant", "tenant": {
        # Basic tenant fields.
        "id": t["id"], "name": t["name"], "plan_id": t["plan_id"], "status": t["status"],
        # Key prefix plus a masked display form; the full key is unrecoverable (only a hash is stored).
        "created_at": t["created_at"], "key_prefix": t["key_prefix"], "key_masked": f"{t['key_prefix']}…",
        # Embed the plan and its tiers.
        "plan": plan}}


# GET /api/usage: this tenant's total units per meter for a month.
@app.get("/api/usage", tags=["usage"])
# Tenant comes from the API key, so a caller can only see its own usage.
def usage(period: str | None = None, tenant=Depends(current_tenant), conn=Depends(get_conn)):
    # Validated or default (current) period.
    p = check_period(period)
    # Sum events per meter for the tenant and month.
    totals = db.monthly_usage(conn, tenant["id"], p)
    # Always list all three meters, with 0 where there was no usage.
    return {"tenant_id": tenant["id"], "period": p, "meters": {m: totals.get(m, 0) for m in METERS}}


# GET /api/usage/estimate: month-to-date bill priced with the tenant's plan (not saved).
@app.get("/api/usage/estimate", tags=["usage"])
# Same tenant scoping and period rules as /api/usage.
def usage_estimate(period: str | None = None, tenant=Depends(current_tenant), conn=Depends(get_conn)):
    # Validated or default period.
    p = check_period(period)
    # Plan header for the response.
    plan = db.load_plan(conn, tenant["plan_id"])
    # Run graduated pricing over this month's usage.
    inv = pdf_links.estimate(conn, tenant, p)
    # Estimate body: usage, base fee and total in paise; saved=False because no invoice is created.
    return {"tenant_id": tenant["id"], "period": p, "plan_id": plan["id"], "plan_name": plan["name"],
            "usage": db.monthly_usage(conn, tenant["id"], p), "base_fee_paise": inv["base_fee_paise"],
            "total_paise": inv["total_paise"], "saved": False,
            # Trim each pricing line to the fields the console displays (loop variable l is the line).
            "lines": [{k: l[k] for k in ("meter_id", "tier_label", "units", "price_per_1000_paise", "amount_paise")}
                      for l in inv["lines"]]}


# GET /api/usage/daily: one value per calendar day of the month, for the usage chart.
@app.get("/api/usage/daily", tags=["usage"])
# Takes a period and a meter id.
def usage_daily(period: str | None = None, meter: str = "api_calls", tenant=Depends(current_tenant),
                # Database connection for this request.
                conn=Depends(get_conn)):
    # Validated or default period.
    p = check_period(period)
    # Only the three known meters can be charted.
    if meter not in METERS:
        # List the valid meter ids in the error.
        raise ApiError(400, "unknown_meter", f"meter must be one of {', '.join(METERS)}")
    # Map day (YYYY-MM-DD) to total quantity for this tenant, month and meter.
    totals = dict(conn.execute(
        # Take the date part of occurred_at and sum quantity per day.
        "SELECT substr(occurred_at, 1, 10), SUM(quantity) FROM usage_events"
        # Scoped to the tenant, period and meter; grouped by the first column (the day).
        " WHERE tenant_id = ? AND period = ? AND meter_id = ? GROUP BY 1", (tenant["id"], p, meter)).fetchall())
    # Split the period into numbers.
    year, month = map(int, p.split("-"))
    # Days in the month: first of next month minus first of this one (month % 12 handles December).
    days = (date(year + month // 12, month % 12 + 1, 1) - date(year, month, 1)).days
    # Fill every day, with 0 where no events were recorded.
    return [{"day": f"{p}-{d:02d}", "quantity": totals.get(f"{p}-{d:02d}", 0)} for d in range(1, days + 1)]


# GET /api/plans: the public price list, no key required.
@app.get("/api/plans", tags=["plans"], summary="The price list (public)")
# Only a connection is needed; no tenant.
def list_plans(conn=Depends(get_conn)):
    # Active plan ids ordered cheapest base fee first.
    ids = [r["id"] for r in conn.execute("SELECT id FROM plans WHERE active = 1 ORDER BY base_fee_paise")]
    # Each plan with its tiers, plus constant currency/active/locked fields.
    return [{**db.load_plan(conn, i), "currency": "INR", "active": True, "locked": False} for i in ids]


# GET /api/invoices: this tenant's invoices (empty until Week 3 generates them).
@app.get("/api/invoices", tags=["invoices"], summary="My invoices (generated from Week 3)")
# Tenant-scoped through the API key.
def list_invoices(tenant=Depends(current_tenant), conn=Depends(get_conn)):
    # Invoice headers for the tenant, newest period first.
    rows = conn.execute("SELECT id, number, tenant_id, period, plan_id, status, base_fee_paise, total_paise,"
                        # Rest of the query: filter by tenant and sort by period descending.
                        " created_at FROM invoices WHERE tenant_id = ? ORDER BY period DESC", (tenant["id"],))
    # Convert rows to plain dicts for JSON.
    return [dict(r) for r in rows]


# POST /api/pdfs: upload a PDF, get a link and add Rs 20 to this month's bill (201 on success).
@app.post("/api/pdfs", tags=["pdf links"], status_code=201,
          # Title shown in the /docs page.
          summary="Upload a PDF, get a link, and add ₹20 to this month's bill")
# Async because reading the multipart upload is awaited.
async def upload_pdf(request: Request, file: UploadFile = File(...), tenant=Depends(current_tenant),
                     # Database connection; Idempotency-Key header makes retries safe.
                     conn=Depends(get_conn), idempotency_key: str | None = Header(default=None)):
    # Read at most one byte over the limit so oversize files are detected without loading them fully.
    data = await file.read(pdf_links.MAX_PDF_BYTES + 1)
    # Validate, store, bill once and get the HTTP status (201 new, 200 retry) and body.
    status, body = pdf_links.create(conn, tenant, file.filename, data, idempotency_key, base_url(request))
    # Send the body with that status.
    return JSONResponse(body, status_code=status)


# GET /api/pdfs: list this tenant's PDF links, optionally for one month.
@app.get("/api/pdfs", tags=["pdf links"], summary="List my PDF links")
# Needs the request to build absolute links.
def list_pdfs(request: Request, period: str | None = None, tenant=Depends(current_tenant), conn=Depends(get_conn)):
    # Validate only when a period was supplied; None means all months.
    p = check_period(period) if period else None
    # Newest first, scoped to the authenticated tenant.
    return pdf_links.list_for(conn, tenant["id"], p, base_url(request))


# ---------------------------------------------------------------- public link

# GET /p/{token}: public link that opens a stored PDF; the unguessable token is the access control.
@app.get("/p/{token}", tags=["pdf links"], summary="Open a shared PDF")
# No API key: anyone with the link can open the file.
def open_pdf(token: str, conn=Depends(get_conn)):
    # File path for the token, or None if the token is malformed.
    path = pdf_links.file_for(token)
    # Look up the stored filename, skipped for malformed tokens.
    row = conn.execute("SELECT filename FROM pdf_links WHERE token = ?", (token,)).fetchone() if path else None
    # Unknown token or missing file: same 404 for both, so nothing is revealed.
    if row is None or not path.exists():
        # Report an unknown link.
        raise ApiError(404, "not_found", "This link doesn't exist")
    # Stream the PDF inline (shown in the browser) with its original filename.
    return FileResponse(path, media_type="application/pdf", content_disposition_type="inline",
                        # Filename for the Content-Disposition header.
                        filename=row["filename"],
                        # nosniff stops browsers guessing a type; private cache keeps it out of shared caches for 1 hour.
                        headers={"X-Content-Type-Options": "nosniff", "Cache-Control": "private, max-age=3600"})


# Catch-all for API paths not yet built (PRD Week 2-3); registered after real routes so they win.
@app.api_route("/api/{rest:path}", methods=["GET", "POST", "PATCH", "PUT", "DELETE"], include_in_schema=False)
# Always answers 404 in the standard error format.
def not_built_yet(rest: str):
    # Explain that the endpoint does not exist yet.
    raise ApiError(404, "not_found", f"/api/{rest} isn't on the server yet (PRD Week 2–3)")


# The console. Mounted last so the API routes above win.
# Serve the console (index.html at /) from app/static; mounted last so /api and /p routes match first.
app.mount("/", StaticFiles(directory=STATIC, html=True), name="static")
