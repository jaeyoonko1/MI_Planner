import { el } from "./ui.js";

let dismiss;

export function floatingItem(title, load, open) {
  return { label: "플로팅 창으로 열기", icon: "open", run: () => show(title, load, open) };
}

function show(title, load, open) {
  dismiss?.(false);
  const previous = document.activeElement;
  const panel = el("section", "floating-preview");
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", "플로팅 창");
  panel.tabIndex = -1;
  const bar = el("header");
  const heading = el("strong", "", title);
  const body = el("pre", "", "불러오는 중…");
  body.tabIndex = 0;
  const status = el("span");
  status.setAttribute("role", "status");
  const footer = el("footer");
  let pinned = false;
  let pip = null;
  let closed = false;
  let drag = null;

  function control(parent, label, action) {
    const b = el("button", "", label);
    b.type = "button";
    b.addEventListener("click", action);
    parent.append(b);
    return b;
  }

  function place(x, y) {
    panel.style.left = Math.max(0, Math.min(x, innerWidth - panel.offsetWidth)) + "px";
    panel.style.top = Math.max(0, Math.min(y, innerHeight - panel.offsetHeight)) + "px";
  }
  function fit() {
    if (!pip && !panel.classList.contains("maximized")) place(panel.offsetLeft, panel.offsetTop);
  }
  function setPin(value, message) {
    pinned = value;
    pin.setAttribute("aria-pressed", String(value));
    panel.classList.toggle("pinned", value);
    status.textContent = message;
  }
  function dock() {
    const win = pip;
    pip = null;
    document.body.append(panel);
    panel.classList.remove("detached");
    maximize.textContent = panel.classList.contains("maximized") ? "복원" : "최대화";
    setPin(false, "");
    win?.close();
    fit();
    pin.focus();
  }
  async function togglePin() {
    if (pip) return dock();
    if (pinned) return setPin(false, "");
    if (window.documentPictureInPicture) {
      pin.disabled = true;
      try {
        const win = await window.documentPictureInPicture.requestWindow({ width: 480, height: 320 });
        if (closed) { win.close(); return; }
        pip = win;
        const doc = win.document;
        doc.documentElement.lang = "ko";
        doc.documentElement.dataset.mode = document.documentElement.dataset.mode || "dark";
        doc.title = heading.textContent;
        for (const name of ["theme", "floating"]) {
          const link = doc.createElement("link");
          link.rel = "stylesheet";
          link.href = new URL("/css/" + name + ".css", location.href).href;
          doc.head.append(link);
        }
        panel.classList.add("detached");
        doc.body.append(panel);
        maximize.textContent = "앱에서 최대화";
        setPin(true, "다른 창 위에 고정됨");
        win.addEventListener("pagehide", () => { if (!closed && pip === win) dock(); }, { once: true });
        return;
      } catch {
        if (closed) return;
      } finally {
        pin.disabled = false;
        if (pip) pin.focus();
      }
    }
    setPin(true, "이 환경에서는 앱 안에서만 고정돼요.");
  }
  function close(restore = true) {
    closed = true;
    dismiss = null;
    window.removeEventListener("resize", fit);
    panel.remove();
    pip?.close();
    if (restore && previous?.isConnected) previous.focus({ preventScroll: true });
  }

  bar.append(heading);
  const pin = control(bar, "맨 위 고정", togglePin);
  pin.setAttribute("aria-pressed", "false");
  const maximize = control(bar, "최대화", () => {
    const detached = Boolean(pip);
    if (detached) dock();
    const full = panel.classList.toggle("maximized", detached || !panel.classList.contains("maximized"));
    maximize.textContent = full ? "복원" : "최대화";
    fit();
    if (detached) maximize.focus();
  });
  control(bar, "닫기", () => close());
  footer.append(status);
  const original = control(footer, "원본 열기", async () => {
    original.disabled = true;
    if (pip) dock();
    try {
      await open(() => !closed);
    } catch (error) {
      status.textContent = error.message;
    } finally {
      original.disabled = false;
    }
  });
  original.disabled = true;
  bar.addEventListener("pointerdown", e => {
    if (pip || e.button !== 0 || e.target.closest("button") || panel.classList.contains("maximized")) return;
    drag = { x: e.clientX - panel.offsetLeft, y: e.clientY - panel.offsetTop };
    bar.setPointerCapture(e.pointerId);
    panel.focus();
  });
  bar.addEventListener("pointermove", e => { if (drag) place(e.clientX - drag.x, e.clientY - drag.y); });
  bar.addEventListener("lostpointercapture", () => { drag = null; });
  panel.addEventListener("keydown", e => {
    e.stopPropagation();
    if (e.key === "Escape") { e.preventDefault(); close(); }
    const shift = { ArrowUp: [0,-16], ArrowDown: [0,16], ArrowLeft: [-16,0], ArrowRight: [16,0] }[e.key];
    if (shift && e.target === panel && !pip && !panel.classList.contains("maximized")) {
      e.preventDefault();
      place(panel.offsetLeft + shift[0], panel.offsetTop + shift[1]);
    }
  });
  panel.append(bar, body, footer);
  document.body.append(panel);
  place(innerWidth - panel.offsetWidth - 24, 72);
  window.addEventListener("resize", fit);
  dismiss = close;
  panel.focus();
  Promise.resolve().then(load).then(content => {
    if (closed) return;
    body.textContent = content || "내용이 비어 있어요.";
    original.disabled = false;
  }).catch(error => { body.textContent = error.message; });
}
