// Pure rules for the shortcut form; the server validates again before anything is saved.
export function parseAliases(text) {
  const seen = [];
  for (const part of String(text).split(/[,，、\n]/)) {
    const alias = part.trim();
    if (alias && !seen.includes(alias)) seen.push(alias);
  }
  return seen;
}

const unquote = text => text.trim().replace(/^"(.*)"$/, "$1").trim();

export function formProblem({ mode, kind, label, aliases, url, exe }) {
  if (!label.trim()) return "이름을 입력해 주세요.";
  if (label.trim().length > 80) return "이름은 80자 이하로 입력해 주세요.";
  if (parseAliases(aliases).length > 12) return "별칭은 12개까지 넣을 수 있어요.";
  if (parseAliases(aliases).some(alias => alias.length > 48)) return "별칭은 48자 이하로 입력해 주세요.";
  if (kind === "link" && (mode === "add" || url.trim()) && !/^https?:\/\/\S+$/i.test(url.trim())) {
    return "https로 시작하는 주소를 입력해 주세요.";
  }
  if (kind === "app" && (mode === "add" || exe.trim()) && !/^[A-Za-z]:[\\/].*\.exe$/i.test(unquote(exe))) {
    return "설치된 프로그램의 전체 경로(.exe)를 입력해 주세요.";
  }
  if (kind === "file" && (mode === "add" || exe.trim()) && !/^[A-Za-z]:[\\/].*[^\\/.]\.[A-Za-z0-9][A-Za-z0-9_+-]*$/.test(unquote(exe))) {
    return "파일의 전체 경로(확장자 포함)를 입력해 주세요.";
  }
  return "";
}

// Edit sends only what the person changed: an empty path or address keeps the stored one.
export function formBody({ mode, kind, label, aliases, url, exe, enableApps, allowExtension, enableFiles }) {
  const body = { label: label.trim(), aliases: parseAliases(aliases) };
  if (mode === "add") body.kind = kind;
  if (kind === "link" && url.trim()) body.url = url.trim();
  if (kind === "app" && exe.trim()) body.exe = unquote(exe);
  if (kind === "app" && enableApps) body.enable_apps = true;
  if (kind === "file" && exe.trim()) body.path = unquote(exe);
  if (kind === "file" && allowExtension) body.allow_extension = allowExtension;
  if (kind === "file" && enableFiles) body.enable_files = true;
  return body;
}
