# Tests for the PDF links feature: Rs 20 per uploaded PDF in pricing, and the upload/link API.
# Pricing tests need no server; API tests drive the live FastAPI app through TestClient.
"""PDF links: upload a PDF, get a link, and ₹20 per PDF lands on the bill."""
# importlib loads scripts.seed lazily inside the fixture, after environment variables are set.
import importlib
# json parses the sample data.
import json
# Path locates data/sample-data.json.
from pathlib import Path

# pytest for fixtures and parametrize.
import pytest

# Pricing functions used by the pure pricing tests.
from app.pricing import build_invoice, format_inr

# Sample plans, as loaded by the seed.
DATA = json.loads((Path(__file__).resolve().parent.parent / "data" / "sample-data.json").read_text())
# Plans by id.
PLANS = {p["id"]: p for p in DATA["plans"]}
# Minimal valid PDF bytes: the header, a tiny catalog object and an end-of-file marker.
PDF = b"%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n"


# ---------------------------------------------------------------- pricing (no server)

# Every plan prices the pdf_links meter at a flat 2,000 paise (Rs 20) per PDF.
@pytest.mark.parametrize("plan", ["free", "starter", "growth"])
# One PDF versus none; the difference in total must be exactly 2,000 paise.
def test_every_plan_charges_20_rupees_per_pdf(plan):
    # Invoice with one PDF.
    one = build_invoice(PLANS[plan], {"pdf_links": 1})
    # Invoice with no usage, just the base fee.
    none = build_invoice(PLANS[plan], {})
    # Difference is the PDF charge.
    assert one["total_paise"] - none["total_paise"] == 2_000


# C7: three PDFs on Starter add Rs 60 to the Rs 499 base fee.
def test_c7_three_pdfs_on_starter():
    # Starter invoice for 3 PDFs.
    inv = build_invoice(PLANS["starter"], {"pdf_links": 3})
    # One line: meter, 3 units, 6,000 paise.
    assert [(l["meter_id"], l["units"], l["amount_paise"]) for l in inv["lines"]] == [("pdf_links", 3, 6_000)]
    # Rs 559.00 total.
    assert format_inr(inv["total_paise"]) == "₹559.00"            # ₹499 base + 3 × ₹20


# PDF charges are added on top of the C1 usage bill.
def test_pdfs_add_on_top_of_the_c1_bill():
    # C1 usage plus 3 PDFs.
    inv = build_invoice(PLANS["starter"], {"api_calls": 135_400, "emails_sent": 2_350, "pdf_links": 3})
    # Rs 3,065 plus Rs 60 equals Rs 3,125.
    assert format_inr(inv["total_paise"]) == "₹3,125.00"          # C1 ₹3,065 + ₹60


# ---------------------------------------------------------------- the API

# Fixture that gives each test a seeded database, its own uploads folder and an authenticated test client.
@pytest.fixture()
# tmp_path isolates files; monkeypatch isolates environment variables.
def api(tmp_path, monkeypatch):
    """A seeded database and an empty uploads folder, both in tmp_path."""
    # Imported inside the fixture so the pure pricing tests above do not need fastapi installed.
    from fastapi.testclient import TestClient

    # Use a temporary database file.
    monkeypatch.setenv("METERLEDGER_DB", str(tmp_path / "test.db"))
    # Store uploaded PDFs in a temporary folder.
    monkeypatch.setenv("METERLEDGER_UPLOADS", str(tmp_path / "uploads"))
    # Admin key for the app's admin endpoints under test.
    monkeypatch.setenv("ADMIN_KEY", "admin-test-key")
    # Import scripts.seed at run time, once the environment is configured.
    seed = importlib.import_module("scripts.seed")
    # Database helpers.
    from app import db
    # Open a connection to the temp database.
    with db.connect() as conn:
        # Create the schema.
        db.init_schema(conn)
        # Load plans and tenants; returns the raw API keys by tenant id.
        keys = seed.load_catalog(conn, DATA)
    # Import the FastAPI app after the environment variables are set.
    from app.main import app
    # TestClient as a context manager runs the app's startup and shutdown hooks.
    with TestClient(app) as client:
        # Attach the tenant API keys to the client so tests can authenticate.
        client.keys = keys
        # Attach the uploads folder so tests can inspect stored files.
        client.uploads = tmp_path / "uploads"
        # Give the client to the test.
        yield client


# Helper: POST a PDF to /api/pdfs with the tenant's API key.
def upload(api, key, data=PDF, name="report.pdf", idem=None):
    # Authenticate with the X-Api-Key header.
    headers = {"X-Api-Key": key}
    # Add an Idempotency-Key header only when given, to simulate a client retry.
    if idem:
        # Set the idempotency key header.
        headers["Idempotency-Key"] = idem
    # Send the file as multipart form data under the field name 'file'.
    return api.post("/api/pdfs", headers=headers, files={"file": (name, data, "application/pdf")})


# A successful upload returns 201 and a link that serves the PDF back.
def test_upload_returns_a_link_that_opens_the_pdf(api):
    # Upload as ShopKart.
    r = upload(api, api.keys["t_shopkart"])
    # 201 Created.
    assert r.status_code == 201
    # Parse the JSON response.
    body = r.json()
    # The upload is accepted and charged 2,000 paise (Rs 20).
    assert body["status"] == "accepted" and body["charged_paise"] == 2_000
    # The link points at the /p/ route, and the filename is kept.
    assert body["link"].startswith("http://testserver/p/") and body["filename"] == "report.pdf"
    # Open the link path on the test server.
    opened = api.get(body["link"].replace("http://testserver", ""))
    # The link works.
    assert opened.status_code == 200
    # Served with the PDF content type.
    assert opened.headers["content-type"] == "application/pdf"
    # The bytes match what was uploaded.
    assert opened.content == PDF


# Each PDF raises the estimate by Rs 20.
def test_each_pdf_adds_20_rupees_to_the_estimate(api):
    # TinyBot is on Free with no other usage.
    key = api.keys["t_tinybot"]                                     # Free plan, no other usage
    # Upload three different PDFs.
    for i in range(3):
        # Upload one PDF.
        upload(api, key, name=f"doc{i}.pdf")
    # Fetch the invoice estimate.
    est = api.get("/api/usage/estimate", headers={"X-Api-Key": key}).json()
    # Total is 3 x Rs 20 in paise.
    assert est["total_paise"] == 6_000
    # The only line is the pdf_links meter with 3 units.
    assert [(l["meter_id"], l["units"], l["amount_paise"]) for l in est["lines"]] == [("pdf_links", 3, 6_000)]
    # The usage endpoint reports 3 PDFs.
    assert api.get("/api/usage", headers={"X-Api-Key": key}).json()["meters"]["pdf_links"] == 3
    # The PDF list has three entries.
    assert len(api.get("/api/pdfs", headers={"X-Api-Key": key}).json()) == 3


# A retried upload with the same Idempotency-Key is charged only once.
def test_a_retried_upload_is_charged_once(api):
    # ShopKart's API key.
    key = api.keys["t_shopkart"]
    # First upload creates the PDF (201).
    first = upload(api, key, idem="upload-0001")
    # Second upload repeats the same key.
    again = upload(api, key, idem="upload-0001")
    # First is 201 Created; the repeat is 200 OK, not a new resource.
    assert (first.status_code, again.status_code) == (201, 200)
    # The repeat reports a duplicate and no new charge.
    assert again.json()["status"] == "duplicate" and again.json()["charged_paise"] == 0
    # It returns the same link as the first upload.
    assert again.json()["link"] == first.json()["link"]
    # Usage shows only one PDF.
    assert api.get("/api/usage", headers={"X-Api-Key": key}).json()["meters"]["pdf_links"] == 1
    # Only one file is stored on disk.
    assert len(list(api.uploads.glob("*.pdf"))) == 1


# Invalid uploads are rejected and never charged.
def test_non_pdf_too_big_and_empty_files_are_rejected_and_not_charged(api):
    # ShopKart's API key.
    key = api.keys["t_shopkart"]
    # Wrong content (not a PDF) is refused.
    assert upload(api, key, data=b"hello", name="a.txt").json()["error"] == "not_a_pdf"
    # Empty file is refused.
    assert upload(api, key, data=b"", name="empty.pdf").json()["error"] == "empty_file"
    # A PDF over 10 MiB is too large.
    big = upload(api, key, data=PDF + b"0" * (10 * 1024 * 1024))
    # 413 Payload Too Large with the file_too_large error code.
    assert (big.status_code, big.json()["error"]) == (413, "file_too_large")
    # No PDFs were charged.
    assert api.get("/api/usage", headers={"X-Api-Key": key}).json()["meters"]["pdf_links"] == 0
    # No files were saved.
    assert not list(api.uploads.glob("*"))


# API keys are required, and tenants only see their own PDFs.
def test_keys_are_required_and_tenants_only_see_their_own_pdfs(api):
    # No key gives the missing_key error.
    assert api.post("/api/pdfs", files={"file": ("a.pdf", PDF, "application/pdf")}).json()["error"] == "missing_key"
    # A wrong key gives 401 Unauthorized.
    assert upload(api, "ml_wrong").status_code == 401
    # ShopKart uploads one PDF.
    upload(api, api.keys["t_shopkart"])
    # TinyBot's list is empty: tenant isolation.
    assert api.get("/api/pdfs", headers={"X-Api-Key": api.keys["t_tinybot"]}).json() == []


# Unknown or malformed link tokens return 404.
def test_unknown_and_malformed_links_are_404(api):
    # A well-formed token that does not exist.
    assert api.get("/p/doesnotexist_doesnotexist").status_code == 404
    # Path traversal attempt (encoded ../) must not read files outside the uploads folder.
    assert api.get("/p/..%2F..%2Fapp%2Fmain.py").status_code == 404


# Dangerous filenames are sanitised.
def test_unsafe_filenames_are_cleaned(api):
    # Upload with a path-traversal and HTML-like filename.
    body = upload(api, api.keys["t_shopkart"], name="../../etc/<passwd>").json()
    # Unsafe characters become underscores and .pdf is ensured.
    assert body["filename"] == "_passwd_.pdf"
