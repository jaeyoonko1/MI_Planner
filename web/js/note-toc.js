const tocTargets = new WeakMap();
const headingIds = new WeakMap();
let headingId = 0;

export function refreshTocs(root) {
  const tables = root.querySelectorAll("[data-note-toc]");
  if (!tables.length) return;
  const headings = [...root.querySelectorAll(".note-editor > :is(h1,h2,h3)")];
  for (const table of tables) {
    const links = table.querySelectorAll("a");
    if (table.dataset.ready && links.length === headings.length && headings.every((h, i) =>
      tocTargets.get(links[i]) === h && links[i].textContent === (h.textContent || "제목 없음"))) continue;
    const title = document.createElement("strong");
    title.textContent = "목차";
    table.replaceChildren(title);
    table.dataset.ready = "1";
    for (const heading of headings) {
      if (!headingIds.has(heading)) headingIds.set(heading, `note-heading-${++headingId}`);
      heading.id = headingIds.get(heading);
      const link = document.createElement("a");
      link.textContent = heading.textContent || "제목 없음";
      link.href = "#" + heading.id;
      link.dataset.level = heading.tagName[1];
      tocTargets.set(link, heading);
      link.addEventListener("click", e => {
        e.preventDefault();
        heading.dispatchEvent(new Event("note-toc-jump", { bubbles: true }));
      });
      table.append(link);
    }
  }
}
