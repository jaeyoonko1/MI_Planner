import { inspectExcelConditionalBlock, readExcelConditional } from './excel-conditional-block.js';
import { segment } from './mdblocks.js';
import { isExcelVisibilityMetadata } from './excel-table-visibility.js';

const memory = new Map();
const empty = () => ({ header: true, filters: [] });
const invalid = () => ({ header: false, filters: [{ columnId: 'invalid-view', condition: 'contains', text: '' }] });

function checked(value) {
  if (!value || typeof value !== 'object' || typeof value.header !== 'boolean' || !Array.isArray(value.filters)
    || JSON.stringify(value).length > 4 * 1024 * 1024) throw new Error('보기 설정을 확인할 수 없어요. 필터를 초기화하세요.');
  const filters = value.filters.map(rule => {
    if (!rule || typeof rule.columnId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(rule.columnId)
      || !['contains', 'whole', 'blank', 'error'].includes(rule.condition)
      || typeof rule.text !== 'string' || rule.text.length > 4096
      || (rule.whole !== undefined && typeof rule.whole !== 'boolean')
      || (rule.caseSensitive !== undefined && typeof rule.caseSensitive !== 'boolean')) throw new Error('필터 조건을 확인하세요.');
    return { columnId: rule.columnId, condition: rule.condition, text: rule.text,
      whole: rule.condition === 'whole' || !!rule.whole, caseSensitive: !!rule.caseSensitive };
  });
  return { header: value.header, filters };
}

/** View preferences never become table fields or document edits. */
export function excelQueryStore(documentKey, report, storage) {
  if (storage === undefined) {
    try { storage = globalThis.localStorage; }
    catch { storage = null; report?.('브라우저 저장소를 사용할 수 없어 보기는 현재 화면에서만 유지해요.'); }
  }
  const scope = documentKey || crypto.randomUUID();
  const key = id => 'mi.excel.query.v1:' + encodeURIComponent(scope) + ':' + id;
  return {
    get(id) {
      const name = key(id);
      if (memory.has(name)) return structuredClone(memory.get(name));
      let view = empty();
      try {
        const raw = documentKey ? storage?.getItem(name) : null;
        if (raw) {
          if (raw.length > 4 * 1024 * 1024) throw new Error('보기 설정이 너무 커요.');
          const record = JSON.parse(raw);
          if (record.version !== 1) throw new Error('지원하지 않는 보기 설정이에요.');
          view = checked(record);
        }
      } catch {
        view = invalid();
        report?.('보기 설정을 읽을 수 없어 편집 대상을 비웠어요. 필터에서 기준을 제거하고 다시 적용하세요.');
      }
      memory.set(name, view);
      return structuredClone(view);
    },
    set(id, value) {
      const view = checked(value), name = key(id);
      memory.set(name, view);
      try { if (documentKey) storage?.setItem(name, JSON.stringify({ version: 1, ...view })); }
      catch { report?.('이 브라우저에 보기를 저장하지 못했어요. 현재 화면에는 적용했지만 재열기 뒤에는 유지되지 않을 수 있어요.'); }
      return structuredClone(view);
    },
  };
}

export function isExcelQueryMetadata(markdown, block) {
  if (isExcelVisibilityMetadata(markdown, block)) return true;
  const definition = inspectExcelConditionalBlock(block);
  return !!definition && readExcelConditional(markdown, definition.tableId).status === 'ready';
}

/** Source offsets identify the block; rendered text is highlighted only when it exists verbatim. */
export function revealExcelQueryBody(root, markdown, hit) {
  const blocks = segment(markdown).blocks, source = blocks[hit.block];
  if (!source || typeof hit.start !== 'number') return () => {};
  const occurrence = blocks.slice(0, hit.block).filter(block => block.src === source.src).length;
  const target = [...root.querySelectorAll('.note-editor > [data-src]')].filter(node => node.dataset.src === source.src)[occurrence];
  if (!target) return () => {};
  target.classList.add('excel-query-hit'); target.scrollIntoView({ block: 'nearest' });
  const text = target.textContent, needle = hit.before;
  const prefix = source.src.slice(0, hit.start);
  let index = -1, remaining = needle ? prefix.split(needle).length : 0;
  while (remaining-- > 0) { index = text.indexOf(needle, index + 1); if (index < 0) break; }
  let highlight;
  if (index >= 0 && typeof Highlight !== 'undefined' && globalThis.CSS?.highlights) {
    const doc = target.ownerDocument;
    const point = offset => {
      const walker = doc.createTreeWalker(target, 4); let node;
      while ((node = walker.nextNode())) { if (offset <= node.length) return [node, offset]; offset -= node.length; }
      return [target, target.childNodes.length];
    };
    const range = doc.createRange(); range.setStart(...point(index)); range.setEnd(...point(index + needle.length));
    highlight = new Highlight(range); CSS.highlights.set('excel-query-hit', highlight);
  }
  return () => {
    target.classList.remove('excel-query-hit');
    if (highlight && CSS.highlights.get('excel-query-hit') === highlight) CSS.highlights.delete('excel-query-hit');
  };
}
