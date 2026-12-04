// A bounded, table-local expression language. Expressions never call host code.
import { formatExcelResult, excelFormatNeedsDateSystem } from './excel-number-format.js';
export const MAX_EXCEL_FORMULA_LENGTH = 4096;
const MAX_TOKENS = 256;
const MAX_DEPTH = 32;
const MAX_CHAIN = 128;
const MAX_EVALUATION_DEPTH = 192;
const MAX_WORK = 250000;
const FUNCTIONS = new Set(["SUM", "AVERAGE", "COUNT", "MIN", "MAX"]);
const REFERENCE = /^(\$?)([A-Za-z]{1,3})(\$?)([1-9][0-9]{0,6})$/;
const TOKEN = /\s+|#REF!|"(?:[^"]|"")*"|(?:\d+(?:\.\d*)?|\.\d+)(?:[Ee][+-]?\d+)?|[A-Za-z_$][A-Za-z0-9_.$]*|<>|<=|>=|[-+*/(),:<>=]/gy;
const COMPARISONS = new Set(["=", "<>", "<", "<=", ">", ">="]);
const LOGICAL = new Set(["AND", "OR", "NOT"]);

class FormulaError extends Error {}
function fail(code) {
  throw new FormulaError(code);
}

function reference(text) {
  const match = REFERENCE.exec(text);
  if (!match) return null;
  const [, columnLock, letters, rowLock, digits] = match;
  const col = [...letters.toUpperCase()].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
  return { row: Number(digits) - 1, col, rowLock, columnLock };
}

function address(ref, row, col) {
  if (row < 0 || col < 0) return "#REF!";
  let letters = "";
  for (let n = col + 1; n; n = Math.floor((n - 1) / 26)) {
    letters = String.fromCharCode(65 + (n - 1) % 26) + letters;
  }
  return ref.columnLock + letters + ref.rowLock + (row + 1);
}

function parse(source, condition) {
  if (typeof source !== "string" || !source.startsWith("=")) fail("#FORMULA!");
  if (source.length > MAX_EXCEL_FORMULA_LENGTH) fail("#LIMIT!");
  const tokens = [];
  let end = 1;
  while (end < source.length) {
    TOKEN.lastIndex = end;
    const match = TOKEN.exec(source);
    if (!match) fail("#UNSUPPORTED!");
    end = TOKEN.lastIndex;
    if (!match[0].trim()) continue;
    tokens.push({ text: match[0], start: match.index, end });
    if (tokens.length > MAX_TOKENS) fail("#LIMIT!");
  }

  const refs = [];
  const ranges = [];
  let cursor = 0;
  const next = () => tokens[cursor]?.text;
  function takeRef() {
    const token = tokens[cursor++];
    const ref = reference(token.text);
    const index = refs.length;
    refs.push({ ...token, ref });
    return { kind: "ref", index };
  }
  function primary(depth) {
    if (depth > MAX_DEPTH) fail("#LIMIT!");
    const text = next();
    if (condition && text?.startsWith('"')) {
      cursor++;
      return { kind: "literal", result: { type: "text", value: text.slice(1, -1).replaceAll('""', '"') } };
    }
    if (text === "+" || text === "-") {
      cursor++;
      return { kind: "unary", op: text, arg: primary(depth + 1) };
    }
    if (text === "(") {
      cursor++;
      const value = expression(depth + 1);
      if (next() !== ")") fail("#FORMULA!");
      cursor++;
      return value;
    }
    if (text && (text === "#REF!" || (reference(text) && tokens[cursor + 1]?.text !== "("))) {
      const first = takeRef();
      if (next() !== ":") return first;
      cursor++;
      if (next() !== "#REF!" && !reference(next() ?? "")) fail("#FORMULA!");
      const last = takeRef();
      ranges.push([first.index, last.index]);
      return { kind: "range", first, last };
    }
    if (text && /^[\d.]/.test(text)) {
      cursor++;
      return { kind: "number", value: Number(text) };
    }
    if (text && /^[A-Za-z_$]/.test(text)) {
      const name = text.toUpperCase();
      if (condition && ["TRUE", "FALSE"].includes(name) && tokens[cursor + 1]?.text !== "(") {
        cursor++;
        return { kind: "literal", result: { type: "boolean", value: name === "TRUE" } };
      }
      if (!FUNCTIONS.has(name) && !(condition && LOGICAL.has(name))) fail("#NAME?");
      if (tokens[++cursor]?.text !== "(") fail("#FORMULA!");
      cursor++;
      const args = [expression(depth + 1)];
      while (next() === ",") {
        cursor++;
        args.push(expression(depth + 1));
      }
      if (next() !== ")") fail("#FORMULA!");
      cursor++;
      if (name === "NOT" && args.length !== 1) fail("#FORMULA!");
      return { kind: "function", name, args };
    }
    fail("#FORMULA!");
  }
  function expression(depth, precedence = -1) {
    let left = primary(depth);
    while (["+", "-", "*", "/"].includes(next()) || (condition && COMPARISONS.has(next()))) {
      const op = next();
      const priority = COMPARISONS.has(op) ? 0 : op === "*" || op === "/" ? 2 : 1;
      if (priority <= precedence) break;
      cursor++;
      left = { kind: "binary", op, left, right: expression(depth, priority) };
    }
    return left;
  }
  const ast = expression(0);
  if (cursor !== tokens.length) fail("#FORMULA!");
  return { ast, refs, ranges };
}

function parsed(source, condition = false) {
  try {
    return parse(source, condition);
  } catch (error) {
    if (!(error instanceof FormulaError)) throw error;
    return { error: error.message };
  }
}

function positions(table) {
  return {
    rows: new Map(table.rows.map((row, index) => [row.id, index])),
    columns: new Map(table.columns.map((id, index) => [id, index])),
  };
}

function locate(indexes, binding) {
  return [indexes.rows.get(binding?.rowId) ?? -1, indexes.columns.get(binding?.columnId) ?? -1];
}

function bind(table, row, col) {
  const rowId = table.rows[row]?.id;
  const columnId = table.columns[col];
  return rowId === undefined || columnId === undefined ? null : { rowId, columnId };
}

export function bindExcelFormula(table, source) {
  const { refs = [] } = parsed(source);
  return { source, references: refs.map(({ ref }) => ref ? bind(table, ref.row, ref.col) : null) };
}

export function isExcelFormula(formula) {
  if (typeof formula?.source !== "string" || !formula.source.startsWith("=")
    || formula.source.length > MAX_EXCEL_FORMULA_LENGTH || !Array.isArray(formula.references)
    || Object.keys(formula).length !== 2) return false;
  const { refs = [] } = parsed(formula.source);
  const id = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
  return formula.references.length === refs.length
    && refs.every(({ ref }, index) => {
      const binding = formula.references[index];
      return binding === null || (ref && binding && Object.keys(binding).length === 2
        && typeof binding.rowId === "string" && id.test(binding.rowId)
        && typeof binding.columnId === "string" && id.test(binding.columnId));
    });
}

function mapSource(formula, mapRef) {
  const { refs = [] } = parsed(formula.source);
  let end = 0;
  let source = "";
  for (const [index, token] of refs.entries()) {
    source += formula.source.slice(end, token.start) + mapRef(token, formula.references[index]);
    end = token.end;
  }
  return source + formula.source.slice(end);
}

function currentAddress(token, row, col) {
  if (!token.ref) return token.text;
  if (token.ref.row === row && token.ref.col === col) return token.text;
  return address(token.ref, row, col);
}

export function excelFormulaSource(table, formula) {
  const indexes = positions(table);
  return mapSource(formula, (token, binding) => currentAddress(token, ...locate(indexes, binding)));
}

export function copyExcelFormula(table, formula, sourceRow, sourceColumn, row, column) {
  const source = mapSource(formula, ({ ref, text }, binding) => {
    if (!ref || !binding) return "#REF!";
    const y = ref.row + (ref.rowLock ? 0 : row - sourceRow);
    const x = ref.col + (ref.columnLock ? 0 : column - sourceColumn);
    if (y < 0 || y >= table.rows.length || x < 0 || x >= table.columns.length) return "#REF!";
    if (y === ref.row && x === ref.col) return text;
    return address(ref, y, x);
  });
  return bindExcelFormula(table, source);
}

/** Refresh coordinates after a structural edit while retaining the original stable targets. */
export function remapExcelFormulas(before, after, { removed, reordered = false } = {}) {
  if (before.version !== 2) return after;
  const previous = positions(before);
  const next = positions(after);
  let remaining = MAX_WORK;
  let split = false;
  const updated = {
    ...after,
    rows: after.rows.map(row => ({
      ...row,
      cells: row.cells.map(cell => {
        if (!cell?.formula || split) return cell;
        const { formula } = cell;
        const references = [...formula.references];
        const { ranges = [] } = parsed(formula.source);
        if (reordered) {
          for (const [a, b] of ranges) {
            const [start] = locate(previous, references[a]);
            const [end] = locate(previous, references[b]);
            if (start < 0 || end < 0 || start === end) continue;
            let first = Infinity;
            let last = -Infinity;
            for (let r = Math.min(start, end); r <= Math.max(start, end); r++) {
              if (--remaining < 0) {
                split = true;
                return cell;
              }
              const position = next.rows.get(before.rows[r].id);
              first = Math.min(first, position);
              last = Math.max(last, position);
            }
            if (last - first !== Math.abs(start - end)) {
              split = true;
              return cell;
            }
            references[a] = { ...references[a], rowId: after.rows[start < end ? first : last].id };
            references[b] = { ...references[b], rowId: after.rows[start < end ? last : first].id };
          }
        }
        if (removed) {
          const byRow = removed.axis === "row";
          const { index, count } = removed;
          const coordinate = binding => locate(previous, binding)[byRow ? 0 : 1];
          for (const [a, b] of ranges) {
            const start = coordinate(references[a]);
            const end = coordinate(references[b]);
            if (start < 0 || end < 0) continue;
            for (const [endpoint, original, opposite] of [[a, start, end], [b, end, start]]) {
              if (original < index || original >= index + count) continue;
              const keep = opposite < index ? index - 1 : index + count;
              if (opposite >= index && opposite < index + count) continue;
              const target = references[endpoint];
              references[endpoint] = byRow ? { ...target, rowId: before.rows[keep].id }
                : { ...target, columnId: before.columns[keep] };
            }
          }
        }
        let index = 0;
        const source = mapSource({ ...formula, references }, (token, target) => {
          const [r, c] = locate(next, target);
          if (r < 0 || c < 0) references[index] = null;
          index++;
          return currentAddress(token, r, c);
        });
        return { ...cell, formula: { source, references } };
      }),
    })),
  };
  return split ? null : updated;
}

/** Simultaneous cell moves reuse the bounded parser; ranges must remain representable. */
export function excelCellMoveReferences(before, after, changes) {
  const previous = positions(before), next = positions(after), moves = new Map(), destinations = new Set();
  const key = point => point.rowId + '/' + point.columnId;
  if (!Array.isArray(changes) || changes.length > 10000) fail('#LIMIT!');
  for (const { from, to } of changes) {
    if (locate(previous, from).some(n => n < 0) || moves.has(key(from))
      || to !== null && (locate(next, to).some(n => n < 0) || destinations.has(key(to)))) fail('#REF!');
    moves.set(key(from), to);
    if (to) destinations.add(key(to));
  }
  let remaining = MAX_WORK;
  const tick = () => { if (--remaining < 0) fail('#LIMIT!'); };
  const point = original => {
    tick();
    if (!original) return null;
    const mapped = moves.has(key(original)) ? moves.get(key(original)) : original;
    return mapped && locate(next, mapped).every(n => n >= 0) ? { ...mapped } : null;
  };
  function rewrite(source, references, condition, oldPosition, newPosition) {
    const syntax = parsed(source, condition);
    if (syntax.error) {
      if (!condition) return { source, references: structuredClone(references) };
      fail(syntax.error);
    }
    const oldDelta = oldPosition ? [oldPosition.row - oldPosition.anchor.row, oldPosition.column - oldPosition.anchor.column] : [0, 0];
    const newDelta = newPosition ? [newPosition.row - newPosition.anchor.row, newPosition.column - newPosition.anchor.column] : [0, 0];
    const original = syntax.refs.map((token, i) => condition && token.ref ? bind(before,
      token.ref.row + (token.ref.rowLock ? 0 : oldDelta[0]),
      token.ref.col + (token.ref.columnLock ? 0 : oldDelta[1])) : references?.[i] ?? null);
    const mapped = original.map(point);
    for (const [a, b] of syntax.ranges) {
      const start = locate(previous, original[a]), end = locate(previous, original[b]);
      if ([...start, ...end].some(n => n < 0)) continue;
      const points = new Map();
      for (let r = Math.min(start[0], end[0]); r <= Math.max(start[0], end[0]); r++)
        for (let c = Math.min(start[1], end[1]); c <= Math.max(start[1], end[1]); c++) {
          const destination = point(bind(before, r, c));
          if (destination) points.set(key(destination), locate(next, destination));
        }
      if (!points.size) { mapped[a] = mapped[b] = null; continue; }
      const coords = [...points.values()];
      const low = [Math.min(...coords.map(p => p[0])), Math.min(...coords.map(p => p[1]))];
      const high = [Math.max(...coords.map(p => p[0])), Math.max(...coords.map(p => p[1]))];
      if ((high[0] - low[0] + 1) * (high[1] - low[1] + 1) !== points.size) fail('#SPLIT!');
      mapped[a] = bind(after, start[0] <= end[0] ? low[0] : high[0], start[1] <= end[1] ? low[1] : high[1]);
      mapped[b] = bind(after, start[0] <= end[0] ? high[0] : low[0], start[1] <= end[1] ? high[1] : low[1]);
    }
    let rebuilt = '', cursor = 0;
    for (const [i, token] of syntax.refs.entries()) {
      let [r, c] = locate(next, mapped[i]);
      if (condition && token.ref && r >= 0 && c >= 0) {
        r -= token.ref.rowLock ? 0 : newDelta[0]; c -= token.ref.columnLock ? 0 : newDelta[1];
      }
      rebuilt += source.slice(cursor, token.start) + (token.ref ? address(token.ref, r, c) : '#REF!');
      cursor = token.end;
    }
    return { source: rebuilt + source.slice(cursor), references: mapped };
  }
  return {
    point,
    formula: formula => rewrite(formula.source, formula.references, false),
    condition: (source, oldPosition, newPosition) => rewrite(source, null, true, oldPosition, newPosition).source,
  };
}

function literal(cell) {
  if (cell?.value?.type === "number") {
    const value = Number(cell.value.raw);
    return Number.isFinite(value) ? { type: "number", value } : { type: "error", code: "#NUM!" };
  }
  const value = cell?.value?.raw ?? cell?.displayText ?? "";
  return value === "" ? { type: "blank" } : { type: "text", value };
}

function finite(value) {
  if (!Number.isFinite(value)) fail("#NUM!");
  return { type: "number", value: Object.is(value, -0) ? 0 : value };
}

function numeric(result) {
  if (result.type === "error") fail(result.code);
  if (result.type === "blank") return 0;
  if (result.type === "number") return result.value;
  fail("#VALUE!");
}

function truth(result) {
  if (result.type === "error") fail(result.code);
  if (result.type !== "boolean") fail("#VALUE!");
  return result.value;
}

function compare(op, left, right) {
  if (left.type === "error") fail(left.code);
  if (right.type === "error") fail(right.code);
  if (left.type !== right.type) fail("#VALUE!");
  const a = left.value;
  const b = right.value;
  if (op === "=") return a === b;
  if (op === "<>") return a !== b;
  if (!["number", "text"].includes(left.type)) fail("#VALUE!");
  if (op === "<") return a < b;
  if (op === "<=") return a <= b;
  if (op === ">") return a > b;
  return a >= b;
}

function evaluateExpression(ast, coordinates, getCell, tick) {
  // Keep expression work on a bounded task stack, independent of cell dependency recursion.
  const tasks = [{ kind: 'evaluate', node: ast, depth: 0 }];
  const values = [];
  const consume = (frame, item) => {
    if (item.type === 'error') fail(item.code);
    if (item.type !== 'number') return;
    frame.count++; frame.sum += item.value;
    frame.min = Math.min(frame.min, item.value); frame.max = Math.max(frame.max, item.value);
  };
  while (tasks.length) {
    const task = tasks.pop();
    const { node, depth } = task;
    if (task.kind === 'unary') { values.push(finite((node.op === '-' ? -1 : 1) * numeric(values.pop()))); continue; }
    if (task.kind === 'binary') {
      const right = values.pop(), left = values.pop();
      if (COMPARISONS.has(node.op)) values.push({ type: 'boolean', value: compare(node.op, left, right) });
      else {
        const a = numeric(left), b = numeric(right);
        if (node.op === '+') values.push(finite(a + b));
        else if (node.op === '-') values.push(finite(a - b));
        else if (node.op === '*') values.push(finite(a * b));
        else { if (b === 0) fail('#DIV/0!'); values.push(finite(a / b)); }
      }
      continue;
    }
    if (task.kind === 'argument') {
      if (LOGICAL.has(task.frame.node.name)) task.frame.logical.push(truth(values.pop()));
      else consume(task.frame, values.pop());
      continue;
    }
    if (task.kind === 'range') {
      tick(); consume(task.frame, getCell(task.row, task.column));
      if (++task.column > task.c1) { task.column = task.c0; task.row++; }
      if (task.row <= task.r1) tasks.push(task);
      continue;
    }
    if (task.kind === 'function') {
      if (task.index < node.args.length) {
        const arg = node.args[task.index++];
        tasks.push(task);
        if (arg.kind === 'range' && !LOGICAL.has(node.name)) {
          const [r0, c0] = coordinates(arg.first), [r1, c1] = coordinates(arg.last);
          if (Math.min(r0, c0, r1, c1) < 0) fail('#REF!');
          tasks.push({ kind: 'range', frame: task, row: Math.min(r0, r1), column: Math.min(c0, c1),
            r1: Math.max(r0, r1), c0: Math.min(c0, c1), c1: Math.max(c0, c1) });
        } else tasks.push({ kind: 'argument', frame: task }, { kind: 'evaluate', node: arg, depth: depth + 1 });
      } else if (LOGICAL.has(node.name)) {
        values.push({ type: 'boolean', value: node.name === 'NOT' ? !task.logical[0]
          : node.name === 'AND' ? task.logical.every(Boolean) : task.logical.some(Boolean) });
      } else {
        const value = node.name === 'COUNT' ? task.count : node.name === 'SUM' ? task.sum
          : node.name === 'MIN' ? task.count ? task.min : 0 : node.name === 'MAX' ? task.count ? task.max : 0
          : task.count ? task.sum / task.count : null;
        if (value === null) fail('#DIV/0!');
        values.push(finite(value));
      }
      continue;
    }
    tick();
    if (depth >= MAX_EVALUATION_DEPTH) fail('#LIMIT!');
    switch (node.kind) {
      case 'literal': values.push(node.result); break;
      case 'number': values.push(finite(node.value)); break;
      case 'ref': values.push(getCell(...coordinates(node))); break;
      case 'unary': tasks.push({ kind: 'unary', node }, { kind: 'evaluate', node: node.arg, depth: depth + 1 }); break;
      case 'binary': tasks.push({ kind: 'binary', node }, { kind: 'evaluate', node: node.right, depth: depth + 1 }, { kind: 'evaluate', node: node.left, depth: depth + 1 }); break;
      case 'range': fail('#VALUE!'); break;
      case 'function': tasks.push({ kind: 'function', node, depth, index: 0, count: 0, sum: 0, min: Infinity, max: -Infinity, logical: [] }); break;
      default: fail('#FORMULA!');
    }
  }
  return values[0];
}

export function checkExcelCondition(source) {
  return parsed(source, true).error ?? null;
}

/** Derived result snapshot. Errors carry a code, and are never interpreted as text or numbers. */
export function calculateExcelTable(table) {
  const indexes = positions(table);
  const cached = new Map();
  const active = new Set();
  const chain = [];
  let remaining = MAX_WORK;
  let conditionRemaining = MAX_WORK;
  const conditions = new Map();
  const inside = (row, col) => Number.isInteger(row) && Number.isInteger(col) && row >= 0 && col >= 0
    && row < table.rows.length && col < table.columns.length;
  function tick() {
    if (--remaining < 0) fail("#LIMIT!");
  }
  function dependency(result, depth) {
    const parent = chain.at(-1);
    if (parent) parent.depth = Math.max(parent.depth, depth + 1);
    return active.size + depth > MAX_CHAIN ? { type: 'error', code: '#LIMIT!' } : result;
  }

  function getCell(row, col) {
    if (!inside(row, col)) return { type: "error", code: "#REF!" };
    const cell = table.rows[row].cells[col];
    if (!cell?.formula) return dependency(literal(cell), 0);
    const key = row * table.columns.length + col;
    if (cached.has(key)) {
      const { result, depth } = cached.get(key);
      return dependency(result, depth);
    }
    if (active.has(key)) return { type: "error", code: "#CYCLE!" };
    if (active.size >= MAX_CHAIN) return { type: "error", code: "#LIMIT!" };
    active.add(key);
    const frame = { depth: 1 };
    chain.push(frame);
    let result;
    try {
      tick();
      const { ast, error } = parsed(cell.formula.source);
      if (error) fail(error);
      const coordinates = ref => locate(indexes, cell.formula.references[ref.index]);
      result = evaluateExpression(ast, coordinates, getCell, tick);
      if (result.type === "blank") result = finite(0);
    } catch (error) {
      if (!(error instanceof FormulaError)) throw error;
      result = { type: "error", code: error.message };
    } finally {
      chain.pop();
      active.delete(key);
    }
    // LIMIT can belong to an outer dependency/work budget, not this cell's own expression.
    if (result.type !== 'error' || result.code !== '#LIMIT!') cached.set(key, { result, depth: frame.depth });
    return dependency(result, frame.depth);
  }

  for (const [r, row] of table.rows.entries()) {
    for (const [c, cell] of row.cells.entries()) {
      if (cell?.formula) Object.freeze(getCell(r, c));
    }
  }
  const getCellById = (rowId, columnId) => getCell(indexes.rows.get(rowId), indexes.columns.get(columnId));
  function evaluateCondition(source, { row, column, anchor } = {}) {
    if (!inside(row, column) || !inside(anchor?.row, anchor?.column)) return { type: "error", code: "#REF!" };
    const tickCondition = () => {
      if (--conditionRemaining < 0) fail("#LIMIT!");
    };
    try {
      tickCondition();
      let condition = conditions.get(source);
      if (!condition) {
        condition = parsed(source, true);
        if (typeof source === "string" && source.length <= MAX_EXCEL_FORMULA_LENGTH && conditions.size < 64) {
          conditions.set(source, condition);
        }
      }
      const { ast, refs, error } = condition;
      if (error) fail(error);
      const coordinates = ({ index }) => {
        const ref = refs[index].ref;
        if (!ref) fail("#REF!");
        const r = ref.row + (ref.rowLock ? 0 : row - anchor.row);
        const c = ref.col + (ref.columnLock ? 0 : column - anchor.column);
        if (!inside(r, c)) fail("#REF!");
        return [r, c];
      };
      const value = truth(evaluateExpression(ast, coordinates, getCell, tickCondition));
      return { type: "boolean", value };
    } catch (error) {
      if (!(error instanceof FormulaError)) throw error;
      return { type: "error", code: error.message };
    }
  }
  return Object.freeze({ getCell, getCellById, evaluateCondition });
}

export function excelCalculatedDisplay(result, cell, separators, options) {
  const formatted = formatExcelResult(result, cell, separators, options);
  if (formatted.supported) return formatted.displayText;
  if (options?.showFormatError) return cell?.formula && excelFormatNeedsDateSystem(cell?.numberFormat)
    ? '#DATE?' : cell?.displayText ?? String(result.value);
  return String(result.value);
}
