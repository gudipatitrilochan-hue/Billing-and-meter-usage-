// PDF links — upload a PDF, get a link to share; each PDF adds ₹20 to this month's bill.
// The upload is one usage event on the pdf_links meter, so the charge shows on the estimate
// and the invoice like any other line. A retry with the same Idempotency-Key is never charged twice.
// Role guard: redirects non-tenants away from this page.
import { requireRole } from "../auth.js";
// API client: JSON calls, the multipart PDF upload helper, and the typed error class.
import { api, uploadPdf, ApiError } from "../api.js";
// Shared UI helpers: page shell, DOM builder, selectors, icons, loading state, toasts, empty state, period helpers, clipboard.
import { mountShell, el, qs, icon, load, toast, errorToast, emptyState, periodLabel, currentPeriod, copyText } from "../ui.js";
// Motion helpers for count-up numbers, staggered reveal, split-word title, pop and shake feedback.
import { countUp, reveal, splitWords, pop, shake } from "../motion.js";
// App config; API_MODE tells mock from live and API_BASE is the live server path.
import { CONFIG } from "../config.js";
// Money formatters: paise to rupees (100 paise = Rs 1) and integer grouping.
import { formatINR, formatInt } from "../pricing.js";

// Only signed-in tenants may use this page.
requireRole(["tenant"]);
// Render the tenant top bar with the PDF links tab active.
mountShell({ page: "pdfs" });
// Current billing month, 'YYYY-MM'; uploads are charged to it.
const period = currentPeriod();
// Upload size limit: 10 MB (the same limit the backend enforces).
const MAX = 10 * 1024 * 1024;
// Hidden file input behind the drop zone.
const fileInput = qs("#f-file");
// Drag-and-drop target.
const drop = qs("#f-drop");
// Upload button, enabled only when a valid file is chosen.
const submit = qs("#f-submit");
// The file the user picked, or null.
let chosen = null;
let pendingKey = null;   // reused if the same upload is retried after a network error

// Show the page eyebrow with the current month.
qs("#f-period").textContent = `PDF links · ${periodLabel(period)}`;
// Animate the page title word by word, starting 0.15s in.
splitWords(qs("#f-title"), 0.15);

// New idempotency key per upload attempt; randomUUID where available, with a timestamp fallback for old browsers.
const newKey = () => "up-" + (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(36).slice(2));
// Friendly file size: MB with one decimal, else whole KB (minimum 1 KB).
const sizeText = (b) => (b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
// Format an ISO timestamp for Indian locale, e.g. '4 Dec, 02:30 pm'.
const when = (iso) => new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

// Refresh the charge summary cards from the server's usage estimate for this month.
async function refreshSummary() {
  // Fetch this month's estimate (the same numbers the invoice will use).
  const est = await api("/usage/estimate", { query: { period } });
  // Keep only the pdf_links meter lines.
  const pdfLine = est.lines.filter((l) => l.meter_id === "pdf_links");
  // Total PDFs uploaded this month (sum of units across tier lines).
  const count = pdfLine.reduce((s, l) => s + l.units, 0);
  // Total PDF charges in paise (sum of line amounts).
  const charges = pdfLine.reduce((s, l) => s + l.amount_paise, 0);
  // Animate the charges card up to the new value, formatted as rupees.
  countUp(qs("#f-charges"), charges, formatINR, { duration: 1.2 });
  // Animate the PDF count card.
  countUp(qs("#f-count"), count, formatInt, { duration: 1 });
  // Show the full bill estimate for the month.
  qs("#f-total").textContent = formatINR(est.total_paise);
  // Show the plan name and month in the summary card.
  qs("#f-plan").textContent = `${est.plan_name} plan, ${periodLabel(period)}`;
  // Sentence under the summary: a computed breakdown when PDFs exist,
  qs("#f-sub").textContent = count
    ? `${formatInt(count)} PDF${count === 1 ? "" : "s"} this month × ₹20 = ${formatINR(charges)}, already on your ${periodLabel(period)} bill.`
    // otherwise the standing price explanation.
    : "Each PDF you upload costs ₹20 and is added to this month's bill.";
}

// Copy and Open buttons for one PDF link.
function linkActions(link) {
  // Button row wrapper with wrapping on small screens.
  return el("div", { class: "d-flex gap-2 flex-wrap" },
    // Copy button: copies the link and shows a toast.
    el("button", { class: "btn ml-btn ml-btn--ghost ml-btn--sm", type: "button", onclick: () => copyText(link, "Link copied") }, icon("copy", 14), "Copy link"),
    // Open link in a new tab; noopener stops the new page controlling this one.
    el("a", { class: "btn ml-btn ml-btn--ghost ml-btn--sm", href: link, target: "_blank", rel: "noopener" }, icon("link", 14), "Open"));
}

// Load the tenant's PDF list into the container.
async function loadList(box) {
  // Fetch the tenant's own PDF links (tenant-scoped on the server).
  const rows = await api("/pdfs");
  // Update the subtitle with the count and the Rs 20 rule.
  qs("#f-list-sub").textContent = rows.length ? `${formatInt(rows.length)} link${rows.length === 1 ? "" : "s"}, newest first. Each was ₹20 in the month it was uploaded.` : "Newest first.";
  // Nothing uploaded yet.
  if (!rows.length) {
    // Show an empty state in place of the table.
    box.replaceChildren(emptyState({ title: "No PDF links yet", body: "Upload your first PDF above. You'll get a link you can share right away." }));
    // Stop here; no table is needed.
    return;
  }
  // Build one table row per PDF.
  const trs = rows.map((r) => el("tr", {},
    // File name cell with an icon; text goes through textContent so a hostile filename cannot inject HTML.
    el("td", { "data-label": "File" }, el("span", { class: "ml-filecell" }, icon("file", 16), el("strong", { text: r.filename }))),
    // Size cell, right-aligned numeric.
    el("td", { class: "r ml-num", "data-label": "Size", text: sizeText(r.size_bytes) }),
    // Upload time cell.
    el("td", { "data-label": "Uploaded", text: when(r.created_at) }),
    // Flat Rs 20 charge per PDF.
    el("td", { class: "r ml-num", "data-label": "Charge", text: "₹20.00" }),
    // Link cell with copy and open actions.
    el("td", { class: "r", "data-label": "Link" }, linkActions(r.link))));
  // Wrap a responsive table (collapses to cards on mobile) with a hidden caption for screen readers,
  box.replaceChildren(el("div", { class: "ml-tablewrap" }, el("table", { class: "ml-table ml-table--cards" },
    el("caption", { class: "visually-hidden", text: "My PDF links" }),
    // header row with right-aligned numeric columns,
    el("thead", {}, el("tr", {}, ...["File", "Size", "Uploaded", "Charge", "Link"].map((h, i) => el("th", { scope: "col", class: i === 1 || i >= 3 ? "r" : "", text: h })))),
    // and the body rows.
    el("tbody", {}, ...trs))));
  // Fade the rows in with a short stagger.
  reveal(trs, { stagger: 0.04 });
}

// Validate and select a file (from the picker or a drop).
function choose(file) {
  // Clear any previous result block.
  qs("#f-result").replaceChildren();
  // No file: go back to the empty state.
  if (!file) return reset();
  // Reject non-PDFs (by extension or MIME type),
  const problem = !/\.pdf$/i.test(file.name) && file.type !== "application/pdf" ? "That isn't a PDF. Choose a .pdf file."
    // files over the 10 MB limit,
    : file.size > MAX ? `That file is ${sizeText(file.size)}. The limit is 10 MB.`
    // and empty files; otherwise no problem.
    : !file.size ? "That file is empty." : null;
  // On a problem: reset, tell the user and shake the drop zone.
  if (problem) { reset(); toast(problem, { type: "error" }); shake(drop); return; }
  // Accept the file.
  chosen = file;
  // A fresh idempotency key for this file; reused on retry so a lost response never charges twice.
  pendingKey = newKey();
  // Mark the drop zone as holding a file.
  drop.classList.add("has-file");
  // Show the file name.
  qs("#f-drop-title").textContent = file.name;
  // Show its size and readiness.
  qs("#f-drop-meta").textContent = `${sizeText(file.size)} · ready to upload`;
  // Enable the upload button.
  submit.disabled = false;
  // Show the clear button.
  qs("#f-clear").hidden = false;
  // Small pop animation as feedback.
  pop(drop);
}

// Return the form to its empty state.
function reset() {
  // Forget the file.
  chosen = null;
  // Forget the key too, so the next file gets a new one.
  pendingKey = null;
  // Clear the native input so picking the same file again fires 'change'.
  fileInput.value = "";
  // Remove the has-file styling.
  drop.classList.remove("has-file");
  // Restore the prompt; innerHTML is safe because it is a fixed string with no user data.
  qs("#f-drop-title").innerHTML = "Drop a PDF here or <u>choose a file</u>";
  // Restore the price reminder.
  qs("#f-drop-meta").textContent = "₹20 will be added to your bill when you upload";
  // Disable upload again.
  submit.disabled = true;
  // Hide the clear button.
  qs("#f-clear").hidden = true;
}

// Picking a file with the dialog validates it.
fileInput.addEventListener("change", () => choose(fileInput.files[0]));
// Clear button resets, then reopens the file picker.
qs("#f-clear").addEventListener("click", () => { reset(); fileInput.click(); });
// Dragging over the zone: stop the browser opening the file and show the highlight.
["dragenter", "dragover"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add("is-over"); }));
// Leaving or dropping: remove the highlight.
["dragleave", "drop"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove("is-over"); }));
// On drop, validate the first dropped file.
drop.addEventListener("drop", (e) => choose(e.dataTransfer.files[0]));

// Upload form submit handler.
qs("#f-form").addEventListener("submit", async (e) => {
  // Stop the browser's own form submit.
  e.preventDefault();
  // Ignore submit with no file.
  if (!chosen) return;
  // Remember the button text to restore later.
  const label = submit.textContent;
  // Disable the button to block double submits.
  submit.disabled = true;
  // Show progress text.
  submit.textContent = "Uploading…";
  // Start the guarded upload.
  try {
    // Upload with the stored idempotency key (sent as the Idempotency-Key header).
    const res = await uploadPdf(chosen, pendingKey);
    // A duplicate response means the same link is returned and no extra charge; otherwise show the amount added.
    const charged = res.status === "duplicate" ? "Already uploaded: same link, not charged again." : `${formatINR(res.charged_paise)} added to your ${periodLabel(res.period)} bill.`;
    // Result panel with a success header,
    const out = el("div", { class: "ml-linkout" },
      el("div", { class: "d-flex align-items-center gap-2" }, icon("check", 18), el("strong", { text: `Link ready for ${res.filename}` })),
      // the link with copy/open actions,
      el("div", { class: "ml-linkout__row" }, el("code", { text: res.link }), linkActions(res.link)),
      // and a note on the charge (plus a mock-API warning that the link lasts until reload).
      el("small", { class: "ml-muted", text: charged + (CONFIG.API_MODE === "mock" ? " (Mock API: this link works in this browser until you reload.)" : "") }));
    // Show the result.
    qs("#f-result").replaceChildren(out);
    // Pop animation for the result.
    pop(out);
    // Success toast.
    toast(charged, { type: "success", title: "PDF link created" });
    // Clear the form for the next upload.
    reset();
    // Reload the summary cards and the list in parallel; the new PDF is one usage event on the pdf_links meter.
    await Promise.all([refreshSummary(), loadList(qs("#f-list"))]);
  // On failure.
  } catch (err) {
    // Let the user try again.
    submit.disabled = false;
    // A 4xx rejection means the key was used for a rejected request, so issue a new key; network errors keep the same key so a retry is safe.
    if (err instanceof ApiError && err.status >= 400 && err.status < 500) pendingKey = newKey(); // rejected, not lost
    // Show the error message.
    errorToast(err);
  // Always runs afterwards.
  } finally {
    // Restore the button text.
    submit.textContent = label;
    // Keep the button disabled if no file remains selected.
    if (!chosen) submit.disabled = true;
  }
});

// API root shown in the example curl; the mock API lives under /api on this origin.
const base = location.origin + (CONFIG.API_MODE === "mock" ? "/api" : CONFIG.API_BASE);
// Fill the sample curl command (API key header, Idempotency-Key header, multipart file).
qs("#f-curl").textContent = `curl -X POST ${base}/pdfs \\\n  -H "X-Api-Key: $METERLEDGER_KEY" \\\n  -H "Idempotency-Key: invoice-0042" \\\n  -F "file=@report.pdf"`;

// Load the summary first (top-level await).
try {
  // Wait for the estimate.
  await refreshSummary();
// On failure,
} catch (err) {
  // show an error toast with a reload retry, except for 401 which errorToast/sign-out already handles.
  if (err.status !== 401) errorToast(err, () => location.reload());
}
// Load the PDF list with a skeleton; errors are already drawn in the container, so swallow the rejection.
load(qs("#f-list"), () => loadList(qs("#f-list")), { rows: 3 }).catch(() => {});
