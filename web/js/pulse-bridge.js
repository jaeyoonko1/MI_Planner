import { createRecentViews } from "./launcher-recent.js";
import { pageHash } from "./wikilinks.js";

const bindingKey = "mi.pulse.browser.v1";
const reusableKey = "mi.pulse.tab.v1";
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const sourcePattern = /^[0-9a-f]{64}$/;
export const pulseTicket = /^#\/pulse\/([A-Za-z0-9_-]{43})$/;

export function pulseDestination(target) {
  switch (target.kind) {
    case "home": return "#/";
    case "today": return "#/today";
    case "structure": return target.tab === "rules" || target.tab === "classes" ? "#/structure/" + target.tab : "#/structure";
    case "week": return "#/week/" + target.start;
    case "note":
    case "month": return pageHash(target.path);
    case "evaluation": return pageHash(target.path) + "?" + new URLSearchParams({ cell: target.cell_id });
    default: throw new Error("Pulse에서 이 화면을 열 수 없어요.");
  }
}

async function request(action, body) {
  const response = await fetch("/api/pulse/" + action, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-MI-Pulse-Bridge": "1" },
    body: JSON.stringify(body),
    cache: "no-store",
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Pulse에 연결하지 못했어요.");
  return result;
}

function loadBinding() {
  try {
    const value = JSON.parse(localStorage.getItem(bindingKey) || "null");
    if (value && tokenPattern.test(value.profile) && sourcePattern.test(value.source)) return value;
  } catch { /* storage may be unavailable */ }
  return null;
}

function historyFor(binding) {
  const key = `${bindingKey}:${binding.source}:${binding.profile}`;
  return createRecentViews({
    getItem: () => localStorage.getItem(key),
    setItem: (_key, value) => localStorage.setItem(key, value),
  });
}

export function createPulseBridge() {
  let binding = loadBinding();
  let history = binding ? historyFor(binding) : null;
  let sending = false;
  let changed = false;
  let watching = false;
  let onOffer;

  async function watch() {
    if (watching || !onOffer || !binding) return;
    watching = true;
    try {
      const current = binding;
      const offer = await request("offer", current);
      if (!offer.token || current !== binding) return;
      const reusable = sessionStorage.getItem(reusableKey) === current.profile;
      const mode = onOffer.match(offer.target, reusable && offer.fallback);
      if (!mode) {
        await new Promise((resolve) => setTimeout(resolve, 400));
        return;
      }
      const { result } = await request("claim", { ...current, token: offer.token, busy: mode === "busy" });
      if (result === "accepted") {
        const delivery = current === binding ? await onOffer.open(offer.token) : "unconfirmed";
        await request("complete", { ...current, token: offer.token, result: delivery });
      }
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 2500));
    } finally {
      watching = false;
      if (binding) void watch();
    }
  }

  async function sync() {
    if (!binding || !history) return;
    changed = true;
    if (sending) return;
    sending = true;
    try {
      while (changed) {
        changed = false;
        await request("recent", { ...binding, visits: history.snapshot() });
      }
    } catch { /* The next foreground visit or explicit open revalidates the source. */ }
    finally { sending = false; }
  }

  window.addEventListener("storage", (event) => {
    if (event.key === bindingKey || event.key === null) {
      binding = loadBinding();
      history = binding ? historyFor(binding) : null;
      void watch();
    }
  });
  document.addEventListener("visibilitychange", () => { if (!document.hidden) sync(); });

  return {
    async redeem(token) {
      const result = await request("redeem", { token, profile: binding?.profile ?? null });
      if (result.profile) {
        binding = { profile: result.profile, source: result.source };
        localStorage.setItem(bindingKey, JSON.stringify(binding));
        history = historyFor(binding);
      } else if (result.source !== binding?.source) {
        throw new Error("Pulse에 연결한 일지 보관함에서 다시 열어 주세요.");
      }
      void watch();
      return result.target;
    },
    listen(handlers) { onOffer = handlers; void watch(); },
    keepTab() { if (binding) sessionStorage.setItem(reusableKey, binding.profile); },
    visit(entry) { history?.visit(entry); sync(); },
    move(from, to) { history?.move(from, to); sync(); },
    remove(path) { history?.remove(path); sync(); },
    sync,
  };
}
