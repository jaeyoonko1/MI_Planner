// Dock magnification (V-045): the icon nearest the pointer grows, neighbours grow less (Gaussian falloff) and are
// pushed aside so they never overlap. Pure arithmetic; the page applies the result with transform only.
export function magnify(centers, size, gap, pointerX, { sigma = 62, peak = 0.72 } = {}) {
  const count = centers.length;
  if (!count || !Number.isFinite(pointerX)) return centers.map(() => ({ scale: 1, shift: 0 }));
  const scales = centers.map(center => 1 + peak * Math.exp(-((pointerX - center) ** 2) / (2 * sigma * sigma)));
  const widths = scales.map(scale => scale * size);
  const total = widths.reduce((sum, width) => sum + width, 0) + gap * (count - 1);
  const anchor = (centers[0] + centers[count - 1]) / 2;   // the row stays centred where it was
  let cursor = anchor - total / 2;
  return centers.map((center, index) => {
    const moved = cursor + widths[index] / 2;
    cursor += widths[index] + gap;
    return { scale: scales[index], shift: moved - center };
  });
}

// Binds the effect to a row of slots. Slots keep their layout box; only the tile inside is transformed.
export function bindMagnify(row, { enabled }) {
  let frame = 0, pointerX = NaN, centers = [];
  const slots = () => Array.from(row.querySelectorAll(".launcher-slot"));
  const paint = () => {
    frame = 0;
    const list = slots();
    if (centers.length !== list.length) return;
    const tile = list[0]?.firstElementChild;
    const size = tile ? tile.offsetWidth : 48;
    const gap = list.length > 1 ? list[1].getBoundingClientRect().left - list[0].getBoundingClientRect().right : 0;
    const fit = magnify(centers, size, gap, pointerX);
    list.forEach((slot, index) => {
      const { scale, shift } = fit[index];
      slot.style.setProperty("--s", scale.toFixed(3));
      slot.firstElementChild.style.transform = scale === 1 && !shift ? "" : `translateX(${shift.toFixed(2)}px) scale(${scale.toFixed(3)})`;
    });
  };
  const reset = () => {
    pointerX = NaN;
    centers = [];
    row.classList.remove("is-magnifying");
    for (const slot of slots()) {
      slot.style.removeProperty("--s");
      slot.firstElementChild.style.transform = "";
    }
  };
  row.addEventListener("pointermove", event => {
    if (event.pointerType !== "mouse" || !enabled() || event.buttons) return;
    if (!centers.length) {
      centers = slots().map(slot => {
        const box = slot.getBoundingClientRect();
        return box.left + box.width / 2;
      });
      row.classList.add("is-magnifying");
    }
    pointerX = event.clientX;
    if (!frame) frame = requestAnimationFrame(paint);
  });
  row.addEventListener("pointerleave", () => {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    reset();
  });
  return reset;
}
