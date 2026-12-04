// Header: sessionStorage wrapper holding the signed-in key; imported by api.js and auth.js.
// The signed-in key lives in sessionStorage only (PRD Section 11) and is removed on sign out.
// Storage key under which the session JSON is kept.
const KEY = "ml_session";

// Read the current session object, or null when signed out.
export function getSession() {
  // Parse stored JSON; corrupt data or blocked storage is treated as signed out.
  try { return JSON.parse(sessionStorage.getItem(KEY) || "null"); } catch (e) { return null; }
}
// Persist a session object for this tab.
export function setSession(s) {
  // Store as JSON; ignore storage errors (e.g. quota or privacy mode).
  try { sessionStorage.setItem(KEY, JSON.stringify(s)); } catch (e) {}
}
// Forget the session (sign out).
export function clearSession() {
  // Remove the stored key; ignore storage errors.
  try { sessionStorage.removeItem(KEY); } catch (e) {}
}
