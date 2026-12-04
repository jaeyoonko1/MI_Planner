const palette = [
  "#4b82ff", "#13a696", "#9567e4", "#d88821", "#d65587", "#519aac",
  "#7f932c", "#a27658", "#5873bc", "#419359", "#db5960", "#9a589d",
];
const formatNumber = new Intl.NumberFormat("ko-KR", { maximumSignificantDigits: 5 });
const formatExponent = new Intl.NumberFormat("ko-KR", { notation: "scientific", maximumSignificantDigits: 4 });
const formatTick = value => Math.abs(value) >= 1e6 || (value !== 0 && Math.abs(value) < 1e-3)
  ? formatExponent.format(value) : formatNumber.format(value);
export function excelChartColor(index) {
  return palette[index] ?? `hsl(${(index * 137.508) % 360} 64% 52%)`;
}

function scale(values, includeZero = false) {
  let min = includeZero ? 0 : Infinity;
  let max = includeZero ? 0 : -Infinity;
  for (const value of values) {
    min = Math.min(value, min);
    max = Math.max(value, max);
  }
  const magnitude = Math.max(Math.abs(min), Math.abs(max)) || 1;
  let low = min / magnitude;
  let high = max / magnitude;
  if (low === high) {
    low = Math.max(-1, low - 0.25);
    high = Math.min(1, high + 0.25);
  }
  const ticks = Array.from({ length: 5 }, (_, index) => {
    const position = index / 4;
    const value = (low + (high - low) * position) * magnitude;
    return { position, value, label: formatTick(value) };
  });
  if (new Set(ticks.map(tick => tick.label)).size < new Set(ticks.map(tick => tick.value)).size) {
    for (const tick of ticks) tick.label = String(tick.value);
  }
  return { at: value => (value / magnitude - low) / (high - low), ticks };
}

export function excelChartGeometry(kind, { rows, series }) {
  const ys = [];
  const xs = [];
  for (const row of rows) {
    if (kind === "scatter" && row.x === null) continue;
    const values = row.y.filter(value => value !== null);
    if (!values.length) continue;
    if (kind === "scatter") xs.push(row.x);
    ys.push(...values);
  }
  if (!ys.length) return null;
  const y = scale(ys, kind === "bar");
  const x = kind === "scatter" ? scale(xs) : null;
  const categoryAt = index => (index + 0.5) / rows.length;
  const labelCount = Math.min(6, rows.length);
  const xTicks = x?.ticks ?? Array.from({ length: labelCount }, (_, tick) => {
    const index = Math.round(tick * (rows.length - 1) / Math.max(1, labelCount - 1));
    return { position: categoryAt(index), label: rows[index].x ?? "" };
  });
  return {
    count: ys.length, xTicks, yTicks: y.ticks, baseline: kind === "bar" ? y.at(0) : null,
    barWidth: 0.76 / rows.length / series.length,
    groups: series.map((_, column) => rows.map((row, index) => {
      const value = row.y[column];
      if (value === null || (x && row.x === null)) return null;
      return { x: x ? x.at(row.x) : categoryAt(index), y: y.at(value) };
    })),
  };
}

export function drawExcelChart(canvas, kind, geometry) {
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (width < 72 || height < 48) return;
  const ratio = Math.min(devicePixelRatio || 1, 2);
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.scale(ratio, ratio);
  const style = getComputedStyle(canvas);
  const foreground = style.color;
  const grid = style.getPropertyValue("--line-2");
  const left = Math.min(68, width * 0.33);
  const right = width - Math.min(26, width * 0.1);
  const top = 12;
  const bottom = height - 28;
  const x = value => left + value * (right - left);
  const y = value => bottom - value * (bottom - top);
  ctx.font = `11px ${style.fontFamily}`;
  ctx.fillStyle = foreground;
  ctx.strokeStyle = grid;
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  for (const tick of geometry.yTicks) {
    const level = y(tick.position);
    ctx.beginPath();
    ctx.moveTo(left, level);
    ctx.lineTo(right, level);
    ctx.stroke();
    ctx.fillText(tick.label, left - 8, level, left - 10);
  }
  ctx.textAlign = "center";
  const labelWidth = Math.max(16, (right - left) / geometry.xTicks.length - 6);
  for (const tick of geometry.xTicks) {
    const label = Array.from(String(tick.label)).slice(0, 40).join("");
    const limit = Math.min(labelWidth, right - left);
    let fitted = label;
    while (fitted && ctx.measureText(fitted + "…").width > limit) fitted = fitted.slice(0, -1);
    const position = Math.max(left, Math.min(right, x(tick.position)));
    ctx.fillText(fitted === label ? label : fitted + "…", position, bottom + 13, limit);
  }
  ctx.save();
  ctx.beginPath();
  ctx.rect(left - 4, top - 4, right - left + 8, bottom - top + 8);
  ctx.clip();
  if (kind === "bar") {
    ctx.strokeStyle = foreground;
    ctx.globalAlpha = 0.45;
    ctx.beginPath();
    ctx.moveTo(left, y(geometry.baseline));
    ctx.lineTo(right, y(geometry.baseline));
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
  geometry.groups.forEach((points, index) => {
    ctx.fillStyle = ctx.strokeStyle = excelChartColor(index);
    if (kind === "line") {
      ctx.lineWidth = 2;
      ctx.setLineDash([[], [6, 3], [2, 3], [8, 3, 2, 3]][index % 4]);
      ctx.beginPath();
      let connected = false;
      for (const point of points) {
        if (point) ctx[connected ? "lineTo" : "moveTo"](x(point.x), y(point.y));
        connected = point !== null;
      }
      ctx.stroke();
    }
    for (const point of points) {
      if (!point) continue;
      const px = x(point.x);
      const py = y(point.y);
      if (kind === "bar") {
        const total = geometry.groups.length;
        const bar = geometry.barWidth * (right - left);
        const base = y(geometry.baseline);
        const barLeft = px + (index - total / 2) * bar;
        ctx.fillRect(barLeft, py === base ? py - 1 : py, bar, py === base ? 2 : base - py);
        continue;
      }
      ctx.beginPath();
      ctx.arc(px, py, geometry.count > 300 ? 1.5 : 2.8, 0, 2 * Math.PI);
      ctx.fill();
    }
  });
  ctx.restore();
}
