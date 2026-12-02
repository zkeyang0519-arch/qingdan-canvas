// A chart is an opt-in, top-level assistant Markdown block. Quoted evidence,
// nested examples and other languages must keep their original representation.
export const markdownFence = /^ {0,3}(`{3,}|~{3,})(.*)$/;

export function closingFence(marker) {
  return new RegExp(`^ {0,3}${marker[0]}{${marker.length},}\\s*$`);
}

export function isReplyChartFence(match) {
  return !match[0].startsWith(" ") && match[2].trim() === "qingdan-chart";
}

function validText(value, limit) {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    value.length <= limit &&
    !/[\u0000-\u001f\u007f]/.test(value)
  );
}

export function parseReplyChart(code) {
  if (typeof code !== "string" || code.length > 32768) return null;
  let chart;
  try {
    chart = JSON.parse(code);
  } catch {
    return null;
  }
  if (
    !chart ||
    !["bar", "line"].includes(chart.type) ||
    !validText(chart.unit, 32) ||
    (chart.title !== undefined && !validText(chart.title, 200)) ||
    Object.keys(chart).some(
      (key) => !["type", "title", "unit", "rows"].includes(key),
    ) ||
    !Array.isArray(chart.rows) ||
    chart.rows.length < 2 ||
    chart.rows.length > 64
  )
    return null;
  const labels = new Set();
  for (const row of chart.rows) {
    if (!Array.isArray(row) || row.length !== 2) return null;
    const [label, value] = row;
    if (
      !validText(label, 128) ||
      labels.has(label.trim()) ||
      !Number.isFinite(value) ||
      (Number.isInteger(value) && !Number.isSafeInteger(value))
    )
      return null;
    labels.add(label.trim());
  }
  return chart;
}

export function replyChartPlainText(text) {
  if (typeof text !== "string" || !text.includes("qingdan-chart")) return text;
  // Preserve line endings and the contents of non-chart fences when copying.
  const parts = text.split(/(\r\n|\r|\n)/);
  for (let start = 0; start < parts.length; start += 2) {
    const match = parts[start].match(markdownFence);
    if (!match) continue;
    const close = closingFence(match[1]);
    let end = start + 2;
    while (end < parts.length && !close.test(parts[end])) end += 2;
    if (end >= parts.length) break;
    if (isReplyChartFence(match)) {
      const chart = parseReplyChart(parts.slice(start + 2, end).join(""));
      if (chart) {
        const lines = chart.rows.map(
          ([label, value]) => `${label}：${value} ${chart.unit}`,
        );
        if (chart.title) lines.unshift(chart.title);
        const replacement = lines.join(parts[start + 1]);
        parts.fill("", start, end + 1);
        parts[start] = replacement;
      }
    }
    start = end;
  }
  return parts.join("");
}
