// Theme registry. Add your own theme here + a matching [data-theme] block in css/themes.css.
// Available themes: id used in data-theme, display name and swatch colour for the picker.
export const THEMES = [
  { id: "mint", name: "Mint", swatch: "#22c55e" },
  { id: "iris", name: "Iris", swatch: "#8b5cf6" },
  { id: "amber", name: "Amber", swatch: "#f59e0b" },
  { id: "ocean", name: "Ocean", swatch: "#0ea5e9" },
];

// The <html> element holding the theme attributes.
const root = document.documentElement;

// Current theme and mode as read from the DOM, with defaults.
export function getTheme() {
  // Defaults to the mint theme in light mode when attributes are missing.
  return { theme: root.getAttribute("data-theme") || "mint", mode: root.getAttribute("data-mode") || "light" };
}

// Persist the preference so boot.js can restore it on the next page load.
function save(t) {
  // Store as JSON and ignore storage errors.
  try { localStorage.setItem("ml_theme", JSON.stringify(t)); } catch (e) {}
}

/**
 * Apply a theme with a circular reveal that grows from the click point
 * (View Transitions API), falling back to an instant swap.
 */
// Change theme and/or mode; 'next' holds only the fields being changed.
export function setTheme(next, origin) {
  // Current state.
  const cur = getTheme();
  // Merge the requested change over the current state.
  const t = { ...cur, ...next };
  // No-op when nothing would change.
  if (t.theme === cur.theme && t.mode === cur.mode) return;
  // Function that does the actual DOM and storage update.
  const apply = () => {
    // Update the theme attribute that CSS themes key on.
    root.setAttribute("data-theme", t.theme);
    // Update the light/dark attribute.
    root.setAttribute("data-mode", t.mode);
    // Save the new preference.
    save(t);
    // Notify charts and other listeners that colours changed.
    window.dispatchEvent(new CustomEvent("ml:themechange", { detail: t }));
  };
  // Apply immediately (the origin argument is currently unused).
  apply();
}

/** Read a CSS token (for Chart.js colours). */
// Read a CSS custom property's resolved value (for Chart.js, which cannot use var()).
export function token(name) {
  // Computed style of the root, trimmed of whitespace.
  return getComputedStyle(root).getPropertyValue(name).trim();
}
