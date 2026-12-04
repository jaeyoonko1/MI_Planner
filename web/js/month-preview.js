import { el } from "./ui.js";

// Presentation only: the complete shared editor and its raw value stay mounted.
export function monthPreview(host, controller, date, limit = 3) {
  let expanded = false;
  const button = el("button", "jmore");
  button.type = "button";
  const sync = () => {
    const rows = [...host.querySelectorAll(".le-view > .le-line")];
    const extra = Math.max(0, rows.length - limit);
    host.classList.toggle("month-preview-collapsed", !expanded);
    rows.forEach((row, i) => { row.hidden = !expanded && i >= limit; });
    const long = rows.some((row) => {
      const text = row.querySelector(".le-text");
      return !row.hidden && text && text.scrollHeight > text.clientHeight + 1;
    });
    button.hidden = extra === 0 && !long && !expanded;
    button.textContent = expanded ? "줄 접기" : extra ? `+${extra}줄 펼치기` : "긴 줄 펼치기";
    button.setAttribute("aria-label", `${date} ${button.textContent}`);
    button.setAttribute("aria-expanded", String(expanded));
  };
  // Expand synchronously before the editor handles selection or native input.
  host.addEventListener("focusin", (e) => {
    if (!e.target.closest(".le-view")) return;
    expanded = true;
    sync();
  }, true);
  button.addEventListener("click", async () => {
    const next = !expanded;
    if (!next && !await controller.flush()) return;
    if (!next && host.querySelector(".le-view") === document.activeElement) return;
    expanded = next;
    sync();
  });
  const observer = new MutationObserver(sync);
  observer.observe(host, { childList: true, subtree: true });
  const resize = new ResizeObserver(sync);
  resize.observe(host);
  sync();
  return { button, destroy: () => { observer.disconnect(); resize.disconnect(); } };
}
