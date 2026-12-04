const SOURCE_PATH = String.raw`#/journal-source/(\d{4}-\d{2}-\d{2})/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})/(\d{1,3})`;
export const journalSourceLink = new RegExp(`^${SOURCE_PATH}$`);

export const journalMonthPath = (month) => `일지/${Number(month.slice(0, 4))}/${month}`;

export function journalFileUrl(month, rel) {
  return `/api/pages/file?path=${encodeURIComponent(journalMonthPath(month))}&name=${encodeURIComponent(rel.slice(6))}`;
}

export function excerptFileUrl(rel) {
  const match = /^files\/\.journal-(\d{4}-(?:0[1-9]|1[0-2]))\/([^/\\]+)$/.exec(rel);
  return match ? journalFileUrl(match[1], `files/${match[2]}`) : null;
}
