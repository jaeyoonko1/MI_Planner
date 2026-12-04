import assert from "node:assert/strict";
import { formBody, formProblem, parseAliases } from "../js/launcher-edit-model.js";

assert.deepEqual(parseAliases(" 포털, portal，포털 ,, 자료실\n wave "), ["포털", "portal", "자료실", "wave"]);
const base = { mode: "add", kind: "link", label: "포털", aliases: "a,b", url: "https://portal.example.invalid/x", exe: "" };
assert.equal(formProblem(base), "");
assert.match(formProblem({ ...base, label: "  " }), /이름/);
assert.match(formProblem({ ...base, label: "x".repeat(81) }), /80/);
assert.match(formProblem({ ...base, aliases: Array.from({ length: 13 }, (_, n) => "a" + n).join(",") }), /12/);
assert.match(formProblem({ ...base, aliases: "x".repeat(49) }), /48/);
for (const url of ["", "javascript:alert(1)", "data:text/html,x", "file:///C:/x", "//a.example.invalid", "https://a b"]) {
  assert.match(formProblem({ ...base, url }), /주소/, url);
}
const app = { ...base, kind: "app", url: "", exe: String.raw`C:\Program Files\Vendor\Tool.exe` };
assert.equal(formProblem(app), "");
for (const exe of ["", "tool.exe", String.raw`C:\Program Files\Vendor\Tool.lnk`, String.raw`\\srv\share\a.exe`]) {
  assert.match(formProblem({ ...app, exe }), /경로/, exe);
}
// Editing keeps the stored address and path unless a new one is typed.
assert.equal(formProblem({ ...app, mode: "edit", exe: "" }), "");
assert.equal(formProblem({ ...base, mode: "edit", url: "" }), "");
assert.deepEqual(formBody({ ...app, mode: "edit", exe: "", aliases: "" }), { label: "포털", aliases: [] });
assert.deepEqual(formBody(base), { label: "포털", aliases: ["a", "b"], kind: "link", url: base.url });
assert.deepEqual(formBody({ ...app, enableApps: true }), { label: "포털", aliases: ["a", "b"], kind: "app", exe: app.exe, enable_apps: true });
assert.equal("enable_apps" in formBody(app), false);
console.log("launcher edit form: aliases, link and path checks, partial edits and enable confirmation pass");

// V-043: file shortcuts. The path field is shared with programs; the extension approval names its extension.
const file = { ...base, kind: "file", url: "", exe: String.raw`C:\Users\Someone\Desktop\plan.dcurl` };
assert.equal(formProblem(file), "");
assert.equal(formProblem({ ...file, exe: `"${file.exe}"` }), "");
for (const exe of ["", "plan.dcurl", String.raw`C:\Users\Someone\Desktop\plan`, String.raw`C:\Users\Someone\Desktop\plan.`,
  String.raw`\srv\share\plan.dcurl`, String.raw`C:\Users\Someone\Desktop\.`]) {
  assert.match(formProblem({ ...file, exe }), /경로/, exe);
}
assert.equal(formProblem({ ...file, mode: "edit", exe: "" }), "");
assert.deepEqual(formBody(file), { label: "포털", aliases: ["a", "b"], kind: "file", path: file.exe });
assert.deepEqual(formBody({ ...file, exe: `"${file.exe}"`, allowExtension: ".dcurl", enableFiles: true }),
  { label: "포털", aliases: ["a", "b"], kind: "file", path: file.exe, allow_extension: ".dcurl", enable_files: true });
assert.equal("allow_extension" in formBody({ ...file, allowExtension: "" }), false);
assert.deepEqual(formBody({ ...file, mode: "edit", exe: "" }), { label: "포털", aliases: ["a", "b"] });
assert.equal("path" in formBody({ ...app, enableFiles: true }), false);
console.log("launcher edit form: file kind, quoted paths and the per-extension approval pass");
