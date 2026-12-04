// Frontend-phase dev server: serves app/static on http://localhost:5173 (no dependencies).
// Backend phase replaces this with `uvicorn app.main:app`, which serves the same folder.
// Node's built-in HTTP server: no npm dependencies needed.
import { createServer } from "node:http";
// readFile serves the file body; stat throws if the file is missing (becomes a 404).
import { readFile, stat } from "node:fs/promises";
// Path helpers: file extension lookup, joining and normalising (collapses `..`) paths.
import { extname, join, normalize, dirname } from "node:path";
// Converts this module's file:// URL to a filesystem path (ES modules have no __dirname).
import { fileURLToPath } from "node:url";

// Static root: app/static, resolved relative to this script so it works from any current directory.
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "app", "static");
// Port from the PORT env var, defaulting to 5173.
const PORT = Number(process.env.PORT) || 5173;
// Content-Type per file extension so browsers run scripts and apply styles.
const TYPES = {
  // Web assets: HTML, JS and CSS, all served as UTF-8.
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  // Data and image types, plus CSV for downloads.
  ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".csv": "text/csv",
};

// Create the server; every request runs this async handler.
createServer(async (req, res) => {
  // Any error (missing file, bad URL encoding) falls through to the 404 branch below.
  try {
    // Decode the URL path; the dummy base lets `new URL` parse a relative request URL and the query string is dropped.
    let path = decodeURIComponent(new URL(req.url, "http://x").pathname);
    // A directory request serves its index.html.
    if (path.endsWith("/")) path += "index.html";
    // Resolve the requested file inside ROOT and normalise away `..` segments.
    const file = normalize(join(ROOT, path));
    // Path-traversal guard: refuse anything that resolves outside app/static.
    if (!file.startsWith(ROOT)) { res.writeHead(403).end("Forbidden"); return; }
    // The /api/ routes belong to the FastAPI backend, which this dev server does not run.
    if (path.startsWith("/api/")) {
      // Answer 503 with a JSON body so the frontend can show a clear message.
      res.writeHead(503, { "Content-Type": "application/json" });
      // Error code and message tell the developer to use the mock API (the frontend default).
      res.end(JSON.stringify({ error: "no_backend", detail: "The FastAPI backend isn't running yet. Use the mock API (default)." }));
      // Return so no static file lookup happens for API paths.
      return;
    }
    // Throws if the file does not exist, which sends the request to the catch block (404).
    await stat(file);
    // Send 200 with a known content type, or a generic binary type; no-store makes edits show up on refresh.
    res.writeHead(200, { "Content-Type": TYPES[extname(file)] || "application/octet-stream", "Cache-Control": "no-store" });
    // Stream the file contents as the response body.
    res.end(await readFile(file));
    // Log successful requests: method, path and status.
    console.log(req.method, path, 200);
  // Missing file or any failure: respond 404 with plain text.
  } catch (e) {
    res.writeHead(404, { "Content-Type": "text/plain" }).end("Not found");
    // Log the failed request.
    console.log(req.method, req.url, 404);
  }
// Listen on loopback only (127.0.0.1) so the dev server is not reachable from the network; print the URL.
}).listen(PORT, "127.0.0.1", () => console.log(`MeterLedger frontend → http://localhost:${PORT}`));
