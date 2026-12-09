/**
 * Leitura do texto copiado de uma página de linha do Moovit (Ctrl+A, Ctrl+C na página da linha).
 * O Moovit não permite acesso automático; por isso o texto é colado pela pessoa e interpretado aqui.
 * Reconhece o código da linha, a descrição (quando vem entre parênteses), os horários de partida e
 * as faixas de operação por dia ("segunda-feira 05:30 - 22:00").
 */
export type MoovitDay = 'util' | 'sabado' | 'domingo';
export interface MoovitParsed {
  code: string | null;
  description: string | null;
  times: Record<MoovitDay, string[]>;
  ranges: Record<MoovitDay, { first: string; last: string } | null>;
}

const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const DAY_RX: [RegExp, MoovitDay][] = [
  [/\bdomingos?\b|\bdom\b/, 'domingo'],
  [/\bsabados?\b|\bsab\b/, 'sabado'],
  [/\bdias? uteis\b|\bsegunda|\bterca|\bquarta|\bquinta|\bsexta|\bseg\b|\bter\b|\bqua\b|\bqui\b|\bsex\b/, 'util'],
];
const TIME = /\b([01]?\d|2[0-3])[:h]([0-5]\d)\b/g;
const fmt = (h: string, m: string) => `${h.padStart(2, '0')}:${m}`;

export function parseMoovitText(text: string, fallback: MoovitDay | null = null): MoovitParsed {
  const out: MoovitParsed = { code: null, description: null, times: { util: [], sabado: [], domingo: [] }, ranges: { util: null, sabado: null, domingo: null } };
  const code = /\blinha\s+([0-9]{1,4}(?:\.[0-9]{1,4})?[a-z]?)\b/i.exec(text);
  if (code) {
    out.code = code[1].toUpperCase();
    const esc = code[1].replace('.', '\\.');
    const desc = new RegExp(`linha\\s+${esc}[^\\n(]{0,40}\\(([^)\\n]{4,160})\\)`, 'i').exec(text);
    if (desc) out.description = desc[1].trim();
  }
  let day: MoovitDay | null = fallback;
  const sets: Record<MoovitDay, Set<string>> = { util: new Set(), sabado: new Set(), domingo: new Set() };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const n = norm(line);
    // um dia citado no começo da linha muda o dia corrente
    const head = n.slice(0, 24);
    for (const [rx, d] of DAY_RX) if (rx.test(head)) { day = d; break; }
    const ts = [...line.matchAll(TIME)].map((m) => fmt(m[1], m[2]));
    if (!ts.length || !day) continue;
    // "05:30 - 22:00" sozinho na linha = faixa de operação (primeira e última partida)
    if (ts.length === 2 && /\d\s*[-–a]\s*\d|\d\s+(?:as|até|ate)\s+\d/i.test(line.replace(/\s+/g, ' ')) && line.replace(TIME, '').replace(/[^a-z0-9]/gi, '').length < 30) {
      const r = out.ranges[day];
      out.ranges[day] = { first: r && r.first < ts[0] ? r.first : ts[0], last: r && r.last > ts[1] ? r.last : ts[1] };
      continue;
    }
    for (const t of ts) sets[day].add(t);
  }
  for (const d of ['util', 'sabado', 'domingo'] as const) out.times[d] = [...sets[d]].sort();
  return out;
}

/** Partidas a cada `every` minutos entre a primeira e a última (inclusive). Atravessa a meia-noite. */
export function spreadTimes(first: string, last: string, every: number): string[] {
  const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  let a = toMin(first); let b = toMin(last);
  if (b < a) b += 1440;
  const out: string[] = [];
  if (every < 5) return out;
  for (; a <= b && out.length < 300; a += every) { const m = a % 1440; out.push(`${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`); }
  return out;
}

/**
 * Lista de linhas copiada da página de índice do Moovit (ex.: "Linhas de transporte público em Brasília").
 * Aceita "0.111 Rodoviária / Esplanada", "Linha 0.111 - ...", "110.2 | ..." e também o código numa linha
 * e o nome na linha seguinte. Ignora horários, títulos e textos sem código.
 */
export interface MoovitLineItem { code: string; description: string }
const CODE_LINE = /^(?:linha\s+)?([0-9]{1,4}(?:\.[0-9]{1,4})?[a-z]?)(?=$|[\s\-–—:|·•])\s*[-–—:|·•]?\s*(.*)$/i;
const HAS_TIME = /\b([01]?\d|2[0-3]):[0-5]\d\b/;
export function parseMoovitLineList(text: string): MoovitLineItem[] {
  const out = new Map<string, string>();
  let pending: string | null = null;
  const put = (code: string, desc: string) => {
    const c = code.toUpperCase();
    const d = desc.replace(/\s+/g, ' ').trim().slice(0, 200);
    if (!out.has(c) || (!out.get(c) && d)) out.set(c, d);
  };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/ /g, ' ').trim();
    if (!line || line.length > 220 || HAS_TIME.test(line)) continue;
    const m = CODE_LINE.exec(line);
    if (m) {
      if (pending) put(pending, '');
      const rest = m[2].trim();
      if (/[a-zà-ú]/i.test(rest)) { put(m[1], rest); pending = null; } else pending = m[1];
      continue;
    }
    if (pending && /[a-zà-ú]{3}/i.test(line)) { put(pending, line); pending = null; }
  }
  if (pending) put(pending, '');
  return [...out].map(([code, description]) => ({ code, description }));
}

/** Código da linha a partir de um link do Moovit (ex.: ...transporte_público-time-0_782-Brasilia-... → "0.782"). */
export function moovitUrlCode(url: string): string | null {
  let u: URL;
  try { u = new URL(url.trim()); } catch { return null; }
  if (!/(^|\.)moovitapp\.com$/i.test(u.hostname)) return null;
  const m = /-(?:time|line|lines?)-([0-9a-z]+(?:_[0-9a-z]+)?)-[A-Za-z]/i.exec(decodeURIComponent(u.pathname));
  return m && /\d/.test(m[1]) ? m[1].replace('_', '.').toUpperCase() : null;
}
