// Chart.js helpers that read colours from theme tokens and redraw on theme change.
// Reads theme colours from CSS tokens.
import { token } from "./theme.js";
// Skip animations when reduced motion is on.
import { reduced } from "./motion.js";

// Chart.js global loaded from a script tag.
const Chart = window.Chart;
// All live charts, so they can be rebuilt on theme change.
const charts = new Set();

// When the theme or mode changes, rebuild each chart so colours match.
window.addEventListener("ml:themechange", () => {
  // Call the chart's rebuild hook if it has one.
  for (const c of charts) { if (c._ml) { c._ml.rebuild(); } }
});

// Build an rgba() colour from an 'r, g, b' token triplet and an alpha.
function rgba(triplet, a) { return `rgba(${triplet}, ${a})`; }

// Shared Chart.js options; onPanel picks colours for the dark panel, money formats tooltip values.
function baseOptions({ onPanel = false, money = null } = {}) {
  // Axis text colour for the current surface.
  const ink2 = onPanel ? token("--panel-ink-2") : token("--ink-2");
  // Grid line colour: faint white on the dark panel, theme line colour otherwise.
  const grid = onPanel ? "rgba(255,255,255,.06)" : token("--line");
  return {
    // Resize with the container.
    responsive: true,
    // Let CSS control the height.
    maintainAspectRatio: false,
    // No animation for reduced motion, otherwise a 900 ms ease-out.
    animation: reduced ? false : { duration: 900, easing: "easeOutQuart" },
    // Tooltip follows the x position, not just the exact point.
    interaction: { mode: "index", intersect: false },
    plugins: {
      // Hide the legend; charts have one series.
      legend: { display: false },
      tooltip: {
        // Tooltip colours from theme tokens.
        backgroundColor: token("--panel"), titleColor: token("--panel-ink"), bodyColor: token("--panel-ink"),
        // Tooltip border and shape.
        borderColor: "rgba(255,255,255,.1)", borderWidth: 1, padding: 10, cornerRadius: 10, displayColors: false,
        // Tooltip fonts.
        titleFont: { family: "Inter", weight: "600" }, bodyFont: { family: "Inter" },
        // Optional money formatter for tooltip values.
        callbacks: money ? { label: (ctx) => money(ctx.parsed.y) } : {},
      },
    },
    scales: {
      // X axis: no grid, tidy ticks that skip when crowded.
      x: { grid: { display: false }, border: { display: false }, ticks: { color: ink2, font: { family: "Inter", size: 11 }, maxRotation: 0, autoSkipPadding: 14 } },
      // Y axis starts at zero, at most 5 ticks, labels shortened (1.2K).
      y: { grid: { color: grid }, border: { display: false }, beginAtZero: true, ticks: { color: ink2, font: { family: "Inter", size: 11 }, maxTicksLimit: 5, callback: (v) => compact(v) } },
    },
  };
}

// Compact number for axis labels, e.g. 12,500 becomes 12.5K.
export function compact(v) {
  // Intl compact notation with one decimal.
  return new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(v);
}

/** Smooth gradient area chart (overview hero, on the dark panel). */
// Line chart with a gradient fill under the line.
export function areaChart(canvas, labels, data, { onPanel = true, label = "" } = {}) {
  // Current Chart.js instance.
  let chart;
  // Build function, also used for rebuild on theme change.
  const build = () => {
    // Destroy the old chart before redrawing.
    if (chart) chart.destroy();
    // Glow colour triplet from theme.
    const glow = token("--glow");
    // Canvas 2D context for the gradient.
    const ctx = canvas.getContext("2d");
    // Gradient height: container height or 180 px.
    const h = canvas.parentElement.clientHeight || 180;
    // Vertical gradient.
    const grad = ctx.createLinearGradient(0, 0, 0, h);
    // Top of fill: glow at 45% opacity.
    grad.addColorStop(0, rgba(glow, 0.45));
    // Bottom fades to transparent.
    grad.addColorStop(1, rgba(glow, 0));
    // Create the chart.
    chart = new Chart(canvas, {
      // Line chart.
      type: "line",
      // One dataset: filled smooth line in the accent colour with hover dots.
      data: { labels, datasets: [{ label, data, fill: true, backgroundColor: grad, borderColor: token("--accent"), borderWidth: 2, tension: 0.38, pointRadius: 0, pointHoverRadius: 5, pointHoverBackgroundColor: token("--accent"), pointHoverBorderColor: "#fff", pointHoverBorderWidth: 2 }] },
      // Shared options.
      options: baseOptions({ onPanel }),
    });
    // Store rebuild hook for the theme listener.
    chart._ml = { rebuild: build };
    // Track chart for theme updates.
    charts.add(chart);
    // Return the chart.
    return chart;
  };
  // Draw once.
  build();
  // Controller: read chart, replace data, or remove it and stop theme updates.
  return { get chart() { return chart; }, update(l, d) { chart.data.labels = l; chart.data.datasets[0].data = d; chart.update(); }, destroy() { charts.delete(chart); chart.destroy(); } };
}

/** Daily usage bars, today highlighted with the accent. */
// Bar chart for daily usage; highlight is the index of today's bar.
export function barChart(canvas, labels, data, { highlight = -1, limitLine = null } = {}) {
  // Current Chart.js instance.
  let chart;
  // Build function reused on update and theme change.
  const build = () => {
    // Destroy the old chart first.
    if (chart) chart.destroy();
    // Colour for non-empty bars.
    const ink = token("--ink");
    // Highlight colour.
    const accent = token("--accent");
    // Colour for zero days.
    const muted = token("--surface-3");
    // Create the chart.
    chart = new Chart(canvas, {
      // Bar type.
      type: "bar",
      // Bar colours: highlighted bar in accent, non-zero in ink, zero days muted; rounded bars.
      data: { labels, datasets: [{ data, backgroundColor: data.map((v, i) => (i === highlight ? accent : v ? ink : muted)), borderRadius: 6, borderSkipped: false, maxBarThickness: 22, hoverBackgroundColor: accent }] },
      // Shared options.
      options: baseOptions(),
    });
    // Store rebuild hook.
    chart._ml = { rebuild: build };
    // Track chart.
    charts.add(chart);
  };
  // Draw once.
  build();
  return {
    // Replace data and highlight, then rebuild to recolour the bars.
    update(l, d, hi = -1) { labels = l; data = d; highlight = hi; build(); },
    // Remove the chart and stop tracking it.
    destroy() { charts.delete(chart); chart.destroy(); },
  };
}
