const seoulClock = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Seoul",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

export function dateTimeAction(event, enabled) {
  if (!enabled || event.defaultPrevented || !event.ctrlKey || event.metaKey || event.altKey
      || event.isComposing || event.keyCode === 229 || event.getModifierState?.("AltGraph")) return null;
  if (event.code !== "Semicolon" && event.key !== (event.shiftKey ? ":" : ";")) return null;
  return event.shiftKey ? "time" : "date";
}

export function dateTimeText(action, now = new Date()) {
  const parts = Object.fromEntries(seoulClock.formatToParts(now).map(({ type, value }) => [type, value]));
  return action === "time" ? `${parts.hour}:${parts.minute}` : `${parts.year}-${parts.month}-${parts.day}`;
}
