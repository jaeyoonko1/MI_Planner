// Opening a screen shows the person's tab unless it is empty and another one has something (V-060).
// Pure: keys in display order, the remembered tab, and each tab's count.
export function firstFilledTab(keys, current, counts) {
  if (counts[current] > 0) return current;
  const next = keys.find((key) => counts[key] > 0);
  return next || current;
}
