// Display only. The caller owns the source, stored display and format metadata.
const ok = displayText => ({ supported: true, displayText });
const fail = error => ({ supported: false, error });
const unsupported = () => fail("지원하지 않는 표시 형식입니다.");
const pad = (value, digits) => String(value).padStart(digits, "0");

// Preserve quoted/escaped literals as tokens so they cannot become syntax.
function sectionsOf(code) {
  const sections = [[]];
  let section = sections[0];
  for (let i = 0; i < code.length; i++) {
    const ch = code[i];
    if (ch === ";") {
      if (sections.length === 4) return null;
      section = [];
      sections.push(section);
    } else if (ch === '"') {
      const end = code.indexOf('"', i + 1);
      if (end < 0) return null;
      section.push({ literal: code.slice(i + 1, end) });
      i = end;
    } else if (ch === "\\") {
      if (++i === code.length) return null;
      section.push({ literal: code[i] });
    } else {
      section.push(ch);
    }
  }
  return sections;
}

const affix = token => typeof token === "object" || /^[ $₩€£¥()+-]$/.test(token);
const join = tokens => tokens.map(token => token.literal ?? token).join("");
const clock = "(?:hh?:mm(?::ss)?|\\[h\\]:mm(?::ss)?)";
const calendar = "(?:yyyy|yy)([-/.])m{1,2}\\1d{1,2}";
const dateTime = new RegExp("^" + calendar + "(?: hh?:mm(?::ss)?)?$", "i");
const timeOnly = new RegExp("^" + clock + "$", "i");

function serialDisplay(value, code, dateSystem) {
  if (![1900, 1904, "1900", "1904"].includes(dateSystem)) {
    return fail("날짜 체계를 확인할 수 없습니다.");
  }
  const legacy = Number(dateSystem) === 1900;
  const lastDay = legacy ? 2958465 : 2957003;
  if (value < 0 || value >= lastDay + 1) return fail("날짜 범위를 벗어났습니다.");
  const hasTime = code.includes(":");
  const precision = code.includes("ss") ? 1 : 60;
  const day = Math.floor(value);
  const seconds = hasTime ? Math.round((value - day) * 86400 / precision) * precision : 0;
  const serial = day + Math.floor(seconds / 86400);
  if (serial > lastDay) return fail("날짜 범위를 벗어났습니다.");
  const epoch = legacy ? Date.UTC(1899, 11, 31) : Date.UTC(1904, 0, 1);
  const date = new Date(epoch + (serial - Number(legacy && serial >= 60)) * 86400000);
  let [year, month, dateDay] = [date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate()];
  if (legacy && serial === 0) [year, month, dateDay] = [1900, 1, 0];
  if (legacy && serial === 60) [year, month, dateDay] = [1900, 2, 29];
  const hours = Math.floor(seconds / 3600);
  const display = code.replace(/\[h\]|yyyy|yy|m{1,2}|d{1,2}|h{1,2}|ss/g, (token, offset) => {
    if (token === "[h]") return String(day * 24 + hours);
    const values = { y: token === "yy" ? year % 100 : year, d: dateDay,
      m: code[offset - 1] === ":" ? Math.floor(seconds / 60) % 60 : month,
      h: hours % 24, s: seconds % 60 };
    return pad(values[token[0]], token.length);
  });
  return ok(display);
}

function mixedFraction(value, width) {
  let whole = Math.floor(value);
  const remainder = value - whole;
  let bestError = remainder, numerator = 0, denominator = 1;
  for (let d = 1; d < 10 ** width; d++) {
    const n = Math.round(remainder * d);
    const error = Math.abs(remainder - n / d);
    if (error < bestError || (error === bestError && n / d > numerator / denominator)) {
      bestError = error;
      numerator = n;
      denominator = d;
    }
    if (bestError === 0) break;
  }
  if (numerator === denominator) { whole++; numerator = 0; }
  const integer = numerator && !whole ? "" : BigInt(whole).toString();
  return [integer, numerator ? numerator + "/" + denominator : ""].filter(Boolean).join(" ");
}

const decimalPattern = /^(0{1,10}|#,##0)(?:\.(0{0,10})(#{0,10}))?(%)?$/;
const scientificPattern = /^0(?:\.(0{1,10}))?E([+-])(0{1,3})$/i;

function parseSection(tokens) {
  if (tokens.every(token => typeof token === "string")) {
    const code = tokens.join("").toLowerCase();
    if (code === "general") return { kind: "general" };
    if (dateTime.test(code) || timeOnly.test(code)) return { kind: "date", code };
  }
  let start = 0, end = tokens.length;
  while (start < end && affix(tokens[start])) start++;
  while (end > start && affix(tokens[end - 1])) end--;
  const prefix = join(tokens.slice(0, start)), suffix = join(tokens.slice(end));
  const core = tokens.slice(start, end);
  if (core.some(token => typeof token !== "string")) return null;
  const code = core.join("");
  if (!code) return { kind: "literal", prefix, suffix };
  if (code === "@") return { kind: "text", prefix, suffix };
  const decimal = decimalPattern.exec(code);
  if (decimal && (!code.includes(".") || decimal[2] || decimal[3]) &&
      (decimal[2]?.length ?? 0) + (decimal[3]?.length ?? 0) <= 10) {
    return { kind: "decimal", prefix, suffix, decimal };
  }
  const scientific = scientificPattern.exec(code);
  if (scientific) return { kind: "scientific", prefix, suffix, scientific };
  const fraction = /^# (\?{1,2})\/\1$/.exec(code);
  return fraction ? { kind: "fraction", prefix, suffix, width: fraction[1].length } : null;
}

// The finite set of numeric skeletons recurs across cells in a table.
const numberFormats = new Map();
function numericText(value, section, separators) {
  const { decimal, scientific } = section;
  const pattern = (decimal ?? scientific)[0];
  let formatter = numberFormats.get(pattern);
  if (!formatter) {
    const digits = (decimal ? decimal[2] : scientific[1])?.length ?? 0;
    formatter = new Intl.NumberFormat("ko-KR", {
      useGrouping: decimal?.[1] === "#,##0",
      minimumIntegerDigits: decimal && !decimal[1].includes(",") ? decimal[1].length : 1,
      minimumFractionDigits: digits, maximumFractionDigits: digits + (decimal?.[3]?.length ?? 0),
      style: decimal?.[4] ? "percent" : "decimal",
      notation: scientific ? "scientific" : "standard",
    });
    numberFormats.set(pattern, formatter);
  }
  const parts = formatter.formatToParts(value);
  return parts.map(({ type, value: part }) => {
    if (type === "decimal") return separators?.decimal ?? part;
    if (type === "group") return separators?.thousands ?? part;
    if (type === "exponentInteger") return pad(part, scientific[3].length);
    if (type === "exponentSeparator") {
      return scientific[2] === "+" && !parts.some(p => p.type === "exponentMinusSign") ? "E+" : "E";
    }
    return part;
  }).join("");
}

export function excelFormatNeedsDateSystem(code) {
  if (typeof code !== 'string' || code.length > 512) return false;
  const sections = sectionsOf(code)?.map(parseSection);
  return !!sections && sections.some(section => section?.kind === 'date');
}

function formatSections(code) {
  if (typeof code !== "string" || code.length > 512) return null;
  const sections = sectionsOf(code)?.map(parseSection);
  if (!sections || sections.includes(null)
      || (sections.length === 4 && !["text", "literal"].includes(sections[3].kind))
      || (sections.length > 1 && sections.slice(0, 3).some(section => section.kind === "text"))) return null;
  return sections;
}

function textSection(sections) {
  return sections[3] ?? (sections[0].kind === "text" ? sections[0] : null);
}

function renderText(section, raw) {
  return section ? section.prefix + (section.kind === "text" ? raw : "") + section.suffix : raw;
}

export function excelTextBodyRange(displayText, raw, code) {
  const sections = code ? formatSections(code) : null;
  if (code && !sections) return null;
  const section = sections ? textSection(sections) : null;
  if (section?.kind === "literal" || renderText(section, raw) !== displayText) return null;
  const start = section?.prefix.length ?? 0;
  return [start, start + raw.length];
}

export function formatExcelResult(result, cell, numberSeparators, options) {
  if (result?.type === "blank") return ok("");
  if (result?.type === "error" && typeof result.code === "string") return ok(result.code);
  const isText = result?.type === "text" && typeof result.value === "string";
  if (!isText && !(result?.type === "number" && Number.isFinite(result.value))) {
    return fail("명시적인 숫자 또는 텍스트 값이 필요합니다.");
  }
  const code = cell?.numberFormat ?? "";
  if (code === "") return ok(String(result.value));
  const sections = formatSections(code);
  if (!sections) return unsupported();
  const value = result.value;
  if (isText) return ok(renderText(textSection(sections), value));
  const explicitNegative = value < 0 && sections.length >= 2;
  const section = sections[explicitNegative ? 1 : value === 0 && sections.length >= 3 ? 2 : 0];
  if (section.kind === "date") return serialDisplay(value, section.code, options?.dateSystem);
  if (section.kind === "general") return ok(String(explicitNegative ? -value : value));
  if (section.kind === "text") return ok(String(value));
  if (section.kind === "literal") return ok(section.prefix);
  const negativeZero = Object.is(value, -0) && sections.length < 3;
  const sign = !explicitNegative && (value < 0 || negativeZero) ? "-" : "";
  const magnitude = Math.abs(value);
  const text = section.kind === "fraction" ? mixedFraction(magnitude, section.width) :
    numericText(magnitude, section, numberSeparators);
  return ok(sign + section.prefix + text + section.suffix);
}
