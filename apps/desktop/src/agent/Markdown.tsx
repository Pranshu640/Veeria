import { Fragment, type ReactNode, useEffect, useRef, useState } from 'react';
import { isWebLink, openExternal } from '../core/external';

/**
 * Renders the agent's replies as Markdown (VEE-060): paragraphs, headings, lists (nested by
 * indent), fenced code, quotes, rules, GFM tables, and inline code, bold, italic, strikethrough
 * and links.
 * Built as React elements, never as HTML, so nothing the model writes can inject markup.
 * Tolerates half-streamed text: an open code fence runs to the end, an unclosed ** stays literal.
 * Web links open in the browser; other link targets show as text with the address on hover.
 */
export function Markdown({ text, tail }: { text: string; tail?: ReactNode }) {
  const blocks = parseBlocks(text.replace(/\r\n?/g, '\n'));
  if (!blocks.length) return <>{tail}</>;
  return <div className="vx-chat-md">{blocks.map((b, i) => renderBlock(b, i, i === blocks.length - 1 ? tail : undefined))}</div>;
}

type ListItem = { text: string; children: Block[] };
type Block =
  | { t: 'p'; text: string }
  | { t: 'h'; level: number; text: string }
  | { t: 'code'; lang: string; text: string }
  | { t: 'quote'; blocks: Block[] }
  | { t: 'hr' }
  | { t: 'list'; ordered: boolean; start: number; items: ListItem[] }
  | { t: 'table'; align: Align[]; head: string[]; rows: string[][] };

type Align = 'left' | 'center' | 'right' | null;

const FENCE = /^\s*(```|~~~)\s*([\w+-]*)\s*$/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const HR = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;

/** `|---|:--:|` and friends: the row under a table's header. */
const RULE_CELL = /^:?-+:?$/;
const isTableRule = (line: string) => line.includes('-') && splitRow(line).every((c) => RULE_CELL.test(c));

/**
 * A table row's cells. Pipes inside code spans or escaped as `\|` stay in the cell; the
 * leading and trailing pipes are optional.
 */
export function splitRow(line: string): string[] {
  const cells: string[] = [];
  let cur = '';
  let tick = 0;
  const t = line.trim();
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (c === '\\' && t[i + 1] === '|') { cur += '|'; i++; continue; }
    if (c === '`') {
      let n = 1;
      while (t[i + n] === '`') n++;
      // Only a code span that closes on this line hides pipes; a lone backtick is literal.
      if (!tick) { if (t.indexOf('`'.repeat(n), i + n) >= 0) tick = n; } else if (tick === n) tick = 0;
      cur += t.slice(i, i + n);
      i += n - 1;
      continue;
    }
    if (c === '|' && !tick) { cells.push(cur.trim()); cur = ''; continue; }
    cur += c;
  }
  cells.push(cur.trim());
  if (t.startsWith('|')) cells.shift();
  if (t.endsWith('|') && !t.endsWith('\\|') && cells.length && cells[cells.length - 1] === '') cells.pop();
  return cells;
}

/** Whether lines[i] opens a table: a row with a pipe, then a rule row with as many columns. */
function tableAt(lines: string[], i: number): boolean {
  const head = lines[i];
  const rule = lines[i + 1];
  if (!head?.includes('|') || rule === undefined || !rule.includes('|') || !isTableRule(rule)) return false;
  return splitRow(rule).length === splitRow(head).length;
}

const indentOf = (s: string) => s.replace(/\t/g, '    ').length;

function parseBlocks(src: string): Block[] {
  const lines = src.split('\n');
  const out: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    const fence = FENCE.exec(line);
    if (fence) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !new RegExp(`^\\s*${fence[1]}\\s*$`).test(lines[i])) body.push(lines[i++]);
      i++; // the closing fence, if it has arrived
      out.push({ t: 'code', lang: fence[2], text: body.join('\n') });
      continue;
    }
    const h = HEADING.exec(line);
    if (h) { out.push({ t: 'h', level: h[1].length, text: h[2] }); i++; continue; }
    if (HR.test(line) && !ITEM.exec(line)?.[3]) { out.push({ t: 'hr' }); i++; continue; }
    if (QUOTE.test(line)) {
      const body: string[] = [];
      while (i < lines.length && lines[i].trim() && QUOTE.test(lines[i])) body.push(QUOTE.exec(lines[i++])![1]);
      out.push({ t: 'quote', blocks: parseBlocks(body.join('\n')) });
      continue;
    }
    if (ITEM.test(line)) { i = parseList(lines, i, out); continue; }
    if (tableAt(lines, i)) {
      const head = splitRow(line);
      const align: Align[] = splitRow(lines[i + 1]).map((c) => {
        const l = c.startsWith(':'), r = c.endsWith(':');
        return l && r ? 'center' : r ? 'right' : l ? 'left' : null;
      });
      i += 2;
      const rows: string[][] = [];
      // GFM: rows run until a blank line or another block; a row may have one cell, no pipe.
      while (i < lines.length && lines[i].trim() && !FENCE.test(lines[i]) && !HEADING.test(lines[i]) && !QUOTE.test(lines[i]) && !ITEM.test(lines[i]) && !HR.test(lines[i])) {
        // GFM: missing cells are empty, extra cells are dropped.
        const cells = splitRow(lines[i++]);
        rows.push(head.map((_, c) => cells[c] ?? ''));
      }
      out.push({ t: 'table', align, head, rows });
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() && !tableAt(lines, i) && !FENCE.test(lines[i]) && !HEADING.test(lines[i]) && !ITEM.test(lines[i]) && !QUOTE.test(lines[i]) && !HR.test(lines[i])) para.push(lines[i++].trim());
    out.push({ t: 'p', text: para.join('\n') });
  }
  return out;
}

/** Parses a list starting at lines[i]; returns the index after it. */
function parseList(lines: string[], i: number, out: Block[]): number {
  const first = ITEM.exec(lines[i])!;
  const base = indentOf(first[1]);
  const ordered = /\d/.test(first[2]);
  const list: Block & { t: 'list' } = { t: 'list', ordered, start: ordered ? parseInt(first[2], 10) : 1, items: [] };
  while (i < lines.length) {
    const line = lines[i];
    const m = ITEM.exec(line);
    if (m && indentOf(m[1]) === base && /\d/.test(m[2]) === ordered) {
      list.items.push({ text: m[3], children: [] });
      i++;
      continue;
    }
    if (!list.items.length) break;
    const item = list.items[list.items.length - 1];
    if (!line.trim()) {
      // A blank line ends the list unless the next line is indented under it or is another item.
      const next = lines.slice(i + 1).find((l) => l.trim());
      const nm = next !== undefined ? ITEM.exec(next) : null;
      if (next === undefined || (indentOf(next.match(/^\s*/)![0]) <= base && !(nm && indentOf(nm[1]) === base))) break;
      i++;
      continue;
    }
    const ind = indentOf(line.match(/^\s*/)![0]);
    if (ind > base) {
      // Nested content: collect the more-indented lines and parse them as blocks.
      const body: string[] = [];
      while (i < lines.length && (!lines[i].trim() || indentOf(lines[i].match(/^\s*/)![0]) > base)) {
        const next = lines.slice(i).find((l) => l.trim());
        if (!lines[i].trim() && (next === undefined || indentOf(next.match(/^\s*/)![0]) <= base)) break;
        body.push(lines[i].slice(Math.min(base + 2, indentOf(lines[i].match(/^\s*/)![0]))));
        i++;
      }
      const nested = parseBlocks(body.join('\n'));
      // A plain continuation line joins the item's text instead of becoming a paragraph.
      if (nested[0]?.t === 'p' && !item.children.length) item.text += '\n' + (nested.shift() as { text: string }).text;
      item.children.push(...nested);
      continue;
    }
    if (m) break; // a different list type at this level
    // A lazy continuation line (not indented) of the last item.
    if (FENCE.test(line) || HEADING.test(line) || QUOTE.test(line)) break;
    item.text += '\n' + line.trim();
    i++;
  }
  out.push(list);
  return i;
}

function CodeBlock({ text }: { text: string }) {
  const [label, setLabel] = useState('Copy');
  const reset = useRef<number | undefined>(undefined);
  useEffect(() => {
    setLabel('Copy');
    return () => window.clearTimeout(reset.current);
  }, [text]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setLabel('Copied');
    } catch {
      setLabel('Copy failed');
    }
    window.clearTimeout(reset.current);
    reset.current = window.setTimeout(() => setLabel('Copy'), 2000);
  }

  return (
    <div className="vx-chat-md-block">
      <button type="button" aria-label="Copy code" onClick={copy}>
        <span aria-live="polite">{label}</span>
      </button>
      <pre className="vx-chat-md-pre"><code>{text}</code></pre>
    </div>
  );
}

function renderBlock(b: Block, key: number, tail?: ReactNode): ReactNode {
  switch (b.t) {
    case 'p': return <p key={key}>{inline(b.text)}{tail}</p>;
    case 'h': {
      const H = (`h${Math.min(b.level + 2, 6)}`) as 'h3';
      return <H key={key} className="vx-chat-md-h">{inline(b.text)}{tail}</H>;
    }
    case 'code': return <Fragment key={key}><CodeBlock text={b.text} />{tail}</Fragment>;
    case 'quote': return <blockquote key={key}>{b.blocks.map((x, i) => renderBlock(x, i, i === b.blocks.length - 1 ? tail : undefined))}</blockquote>;
    case 'hr': return <Fragment key={key}><hr />{tail}</Fragment>;
    case 'table': {
      const style = (c: number) => (b.align[c] ? { textAlign: b.align[c]! } : undefined);
      return (
        <Fragment key={key}>
          <div className="vx-chat-md-table" tabIndex={0} role="region" aria-label="Table">
            <table>
              <thead><tr>{b.head.map((h, c) => <th key={c} style={style(c)}>{inline(h)}</th>)}</tr></thead>
              <tbody>{b.rows.map((r, j) => <tr key={j}>{r.map((cell, c) => <td key={c} style={style(c)}>{inline(cell)}</td>)}</tr>)}</tbody>
            </table>
          </div>
          {tail}
        </Fragment>
      );
    }
    case 'list': {
      const items = b.items.map((it, i) => {
        const last = i === b.items.length - 1;
        return (
          <li key={i}>
            {inline(it.text)}
            {it.children.map((c, j) => renderBlock(c, j, last && j === it.children.length - 1 ? tail : undefined))}
            {last && !it.children.length ? tail : null}
          </li>
        );
      });
      return b.ordered ? <ol key={key} start={b.start}>{items}</ol> : <ul key={key}>{items}</ul>;
    }
  }
}

/**
 * Inline Markdown to React nodes. Code spans are swapped for placeholders first, so nothing
 * inside them is formatted while bold or links can still wrap them (**no `node_modules`**).
 */
export function inline(src: string): ReactNode[] {
  const codes: string[] = [];
  const text = src
    .replace(/[\uE000\uE001]/g, '')
    .replace(/(`+)([\s\S]*?[^`])\1(?!`)/g, (_, __, code: string) => `\uE000${codes.push(code.replace(/^ (.*) $/s, '$1')) - 1}\uE001`);
  let k = 0;
  return emphasis(text, () => k++, codes);
}

const RULES: { re: RegExp; wrap: (inner: ReactNode[], key: string, m: RegExpExecArray) => ReactNode }[] = [
  {
    re: /\[([^\]\n]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/,
    wrap: (inner, key, m) => isWebLink(m[2])
      ? <a key={key} className="vx-chat-md-link" href={m[2]} title={m[2]} onClick={(e) => { e.preventDefault(); void openExternal(m[2]); }}>{inner}</a>
      : <span key={key} className="vx-chat-md-link" title={m[2]}>{inner}</span>,
  },
  { re: /\*\*(?=\S)([\s\S]*?\S)\*\*/, wrap: (inner, key) => <strong key={key}>{inner}</strong> },
  { re: /(?<![\w])__(?=\S)([\s\S]*?\S)__(?![\w])/, wrap: (inner, key) => <strong key={key}>{inner}</strong> },
  { re: /~~(?=\S)([\s\S]*?\S)~~/, wrap: (inner, key) => <s key={key}>{inner}</s> },
  { re: /(?<![*\w])\*(?=[^\s*])([^*\n]*?[^\s*])\*(?![*\w])/, wrap: (inner, key) => <em key={key}>{inner}</em> },
  { re: /(?<![\w])_(?=[^\s_])([^_\n]*?[^\s_])_(?![\w])/, wrap: (inner, key) => <em key={key}>{inner}</em> },
];

function emphasis(src: string, nextKey: () => number, codes: string[]): ReactNode[] {
  // Find the earliest match among the rules; format it, recurse on what's inside and after.
  let best: { idx: number; m: RegExpExecArray; rule: (typeof RULES)[number] } | null = null;
  for (const rule of RULES) {
    const m = rule.re.exec(src);
    if (m && (!best || m.index < best.idx)) best = { idx: m.index, m, rule };
  }
  if (!best) return src ? breaks(src, nextKey, codes) : [];
  const { m, rule } = best;
  return [
    ...breaks(src.slice(0, m.index), nextKey, codes),
    rule.wrap(emphasis(m[1], nextKey, codes), `e${nextKey()}`, m),
    ...emphasis(src.slice(m.index + m[0].length), nextKey, codes),
  ];
}

/** Plain text: keeps the model's single line breaks and puts code spans back. */
function breaks(src: string, nextKey: () => number, codes: string[]): ReactNode[] {
  const out: ReactNode[] = [];
  src.split('\n').forEach((line, i) => {
    if (i) out.push(<br key={`b${nextKey()}`} />);
    line.split(/\uE000(\d+)\uE001/).forEach((part, j) => {
      if (j % 2) out.push(<code key={`c${nextKey()}`} className="vx-chat-md-code">{codes[Number(part)]}</code>);
      else if (part) out.push(part);
    });
  });
  return out;
}
