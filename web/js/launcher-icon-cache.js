// Shortcut icons: fetched once through the guarded API and kept as object URLs. The URL carries the list version, so a
// changed target never comes from the browser cache, and a request that was already running when the list changed
// is dropped instead of being stored (an initial stands in until the new icon arrives or when it fails).
export const iconUrls = new Map();
const iconLoads = new Map();
let iconEpoch = 0;

export async function loadIcon(id, version) {
  if (iconUrls.has(id)) return iconUrls.get(id);
  if (!iconLoads.has(id)) {
    const epoch = iconEpoch;
    const load = (async () => {
      let url = "";
      try {
        const response = await fetch(`/api/launcher/entries/${encodeURIComponent(id)}/icon?v=${encodeURIComponent(version || "none")}`, {
          headers: { "X-MI-Launcher": "1" }, mode: "same-origin", cache: "force-cache", redirect: "error",
          signal: AbortSignal.timeout(8000),
        });
        const type = response.headers.get("content-type") || "";
        if (response.ok && /^image\/(png|x-icon|gif|jpeg)$/.test(type)) url = URL.createObjectURL(await response.blob());
      } catch {
        url = "";
      }
      if (epoch !== iconEpoch) {  // the list changed while this was loading: never keep an icon of the old target
        if (url) URL.revokeObjectURL(url);
        return undefined;
      }
      iconUrls.set(id, url);
      if (iconLoads.get(id) === load) iconLoads.delete(id);
      return url;
    })();
    iconLoads.set(id, load);
  }
  return iconLoads.get(id);
}

export function forgetIcons() {
  iconEpoch++;
  for (const url of iconUrls.values()) if (url) URL.revokeObjectURL(url);
  iconUrls.clear();
  iconLoads.clear();
}
