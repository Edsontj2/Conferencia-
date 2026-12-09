import { unzipSync, strFromU8 } from 'fflate';

export type Cell = string | number | null;
export interface Sheet { name: string; rows: Cell[][] }

/** Busca pelo nome local: alguns programas gravam as tags com prefixo (x:row). */
const tags = (el: Document | Element, name: string) => Array.from(el.getElementsByTagNameNS('*', name));
const xml = (s: string) => new DOMParser().parseFromString(s, 'application/xml');
const colIndex = (ref: string) => {
  const letters = /^[A-Z]+/.exec(ref)?.[0] ?? 'A';
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
};

/** Lê as abas de um .xlsx (só valores; horas vêm como fração do dia, como o Excel guarda). */
export function readXlsx(buf: ArrayBuffer): Sheet[] {
  const files = unzipSync(new Uint8Array(buf));
  const text = (p: string) => (files[p] ? strFromU8(files[p]).replace(/^\uFEFF/, '') : null);
  const shared: string[] = [];
  const ss = text('xl/sharedStrings.xml');
  if (ss) for (const si of (tags(xml(ss), 'si'))) shared.push((tags(si, 't')).map((t) => t.textContent ?? '').join(''));

  const rels = new Map<string, string>();
  const relXml = text('xl/_rels/workbook.xml.rels');
  if (relXml) for (const r of (tags(xml(relXml), 'Relationship'))) rels.set(r.getAttribute('Id') ?? '', r.getAttribute('Target') ?? '');
  const wb = text('xl/workbook.xml');
  if (!wb) throw new Error('Arquivo não parece uma planilha do Excel (.xlsx).');

  const out: Sheet[] = [];
  for (const s of (tags(xml(wb), 'sheet'))) {
    const rid = s.getAttribute('r:id') ?? s.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id') ?? '';
    let target = rels.get(rid) ?? '';
    target = target.startsWith('/') ? target.slice(1) : `xl/${target}`;
    const body = text(target);
    if (!body) continue;
    const rows: Cell[][] = [];
    for (const row of (tags(xml(body), 'row'))) {
      const r = Number(row.getAttribute('r') ?? rows.length + 1) - 1;
      const cells: Cell[] = [];
      for (const c of (tags(row, 'c'))) {
        const i = colIndex(c.getAttribute('r') ?? 'A');
        const t = c.getAttribute('t');
        const v = tags(c, 'v')[0]?.textContent ?? null;
        let val: Cell = null;
        if (t === 's') val = v != null ? shared[Number(v)] ?? '' : null;
        else if (t === 'inlineStr') val = (tags(c, 't')).map((x) => x.textContent ?? '').join('');
        else if (t === 'str' || t === 'b' || t === 'e') val = v;
        else val = v == null || v === '' ? null : Number(v);
        cells[i] = val;
      }
      rows[r] = Array.from(cells, (x) => x ?? null);
    }
    out.push({ name: s.getAttribute('name') ?? '', rows: Array.from(rows, (x) => x ?? []) });
  }
  return out;
}

/** CSV simples (separador ; ou ,), para quem salvar a planilha como CSV. */
export function readCsv(text: string): Sheet[] {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim());
  const sep = (lines[0]?.split(';').length ?? 0) > (lines[0]?.split(',').length ?? 0) ? ';' : ',';
  return [{ name: 'CSV', rows: lines.map((l) => l.split(sep).map((c) => c.replace(/^"|"$/g, '').trim() || null)) }];
}
