/* Runs synchronously in <head> before first paint:
   applies the saved theme + light/dark mode (no flash of the wrong theme). */
// IIFE keeps the variables out of the global scope.
(function () {
  // The <html> element, which carries the theme attributes that CSS reads.
  var root = document.documentElement;
  // Saved preference placeholder.
  var pref = null;
  // Read the saved {theme, mode}; ignore missing or corrupt storage.
  try { pref = JSON.parse(localStorage.getItem("ml_theme") || "null"); } catch (e) {}
  // Saved light/dark mode, if any.
  var mode = pref && pref.mode;
  // No valid saved mode: fall back to the operating system setting.
  if (mode !== "light" && mode !== "dark") {
    // Use dark when the OS prefers dark and matchMedia is available, otherwise light.
    mode = window.matchMedia && matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  // Set light/dark mode for CSS ([data-mode]) before the first paint.
  root.setAttribute("data-mode", mode);
  // Set the colour theme ([data-theme]); default is 'mint'.
  root.setAttribute("data-theme", (pref && pref.theme) || "mint");
})();
