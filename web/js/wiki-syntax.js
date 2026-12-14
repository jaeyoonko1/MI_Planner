// Scan one reference after its opener. A nested opener starts a fresh candidate.
export function wikiEnd(text, start) {
  let depth = 0;
  let i = start + 2;
  while (i < text.length && !/[\r\n\x00]/.test(text[i])) {
    if (text.startsWith("[[", i)) break;
    if (text[i] === "[") depth++;
    if (text[i] !== "]") { i++; continue; }
    let end = i + 1;
    while (text[end] === "]") end++;
    const count = end - i;
    if (count >= 2 && count > depth) return { end: i + Math.min(depth, count - 2) + 2, closed: true };
    depth = Math.max(0, depth - count);
    i = end;
  }
  return { end: i, closed: false };
}

export function* wikiTokens(text, includeEscaped = false) {
  for (let offset = 0; offset < text.length;) {
    const start = text.indexOf("[[", offset);
    if (start < 0) break;
    let back = start;
    while (text[back - 1] === "\\") back--;
    const escaped = (start - back) % 2;
    const { end, closed } = wikiEnd(text, start);
    if (!escaped || includeEscaped) {
      const raw = text.slice(start + 2, closed ? end - 2 : end);
      yield { start, end, closed, raw };
    }
    offset = end;
    if (escaped && !closed && end === start + 2) {
      while (text[offset] === "[") offset++;
    }
  }
}

const encoded = "[%:]";
export function decodeWiki(raw) {
  if (!raw.startsWith(encoded)) return raw;
  const payload = raw.slice(encoded.length);
  if (!/%5[BD]/.test(payload)) return raw;
  try {
    const title = decodeURIComponent(payload);
    return encodeURIComponent(title) === payload ? title : raw;
  } catch { return raw; }
}

export function encodeWiki(raw) {
  const text = "[[" + raw + "]]";
  const token = wikiEnd(text, 0);
  return token.closed && token.end === text.length && !raw.startsWith(encoded)
    ? raw : encoded + encodeURIComponent(raw);
}

export function wikiTrigger(text, caret) {
  const prefix = text.slice(0, caret);
  let last;
  for (const token of wikiTokens(prefix)) last = token;
  if (!last || last.closed || last.end !== caret) return null;
  const full = wikiEnd(text, last.start);
  return { start: last.start, query: last.raw, end: full.closed ? full.end : caret };
}
