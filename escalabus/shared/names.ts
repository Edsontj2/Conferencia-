/**
 * Comparação de nomes de pessoas tolerante a acentos, maiúsculas, partes do nome e pequenas
 * diferenças de grafia (ex.: HENRRIQUE × Henrique, OLIVERIA × Oliveira, Jhonatha × Jonatha).
 */
const STOP = new Set(['DA', 'DE', 'DO', 'DAS', 'DOS', 'E', 'D']);

/** Forma "fonética" simples de uma palavra. */
function soundOf(t: string): string {
  return t
    .replace(/PH/g, 'F').replace(/Y/g, 'I').replace(/W/g, 'V').replace(/K/g, 'C')
    .replace(/(?!^)H/g, '')      // H mudo no meio/fim (JHONATHA → JONATA)
    .replace(/(.)\1+/g, '$1');    // letras dobradas (HENRRIQUE → HENRIQUE)
}

export function nameTokens(name: string): string[] {
  return name.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase()
    .replace(/[^A-Z\s]/g, ' ').split(/\s+/).filter((t) => t && !STOP.has(t)).map(soundOf);
}

function lev(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 2) return 3;
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

/** Duas palavras "iguais": mesma forma, ou 1 diferença (troca/erro) em palavras de 6+ letras (evita PAULO × PABLO). */
export function tokenMatch(a: string, b: string): boolean {
  if (a === b) return true;
  return Math.min(a.length, b.length) >= 6 && lev(a, b) <= 1;
}

export interface NameMatch<T> { item: T; matched: number; total: number; score: number }

/**
 * Procura pessoas cujo nome combina com o nome digitado.
 * Retorna somente candidatos com pelo menos 2 palavras em comum (evita expor nomes com buscas genéricas),
 * ordenados do mais parecido para o menos parecido.
 */
export function findNameMatches<T>(typed: string, items: T[], getName: (t: T) => string): NameMatch<T>[] {
  const tt = nameTokens(typed);
  if (tt.length < 2) return [];
  const out: NameMatch<T>[] = [];
  for (const item of items) {
    const pt = nameTokens(getName(item));
    if (!pt.length) continue;
    const used = new Set<number>();
    let matched = 0;
    for (const p of pt) {
      const i = tt.findIndex((t, k) => !used.has(k) && tokenMatch(t, p));
      if (i >= 0) { used.add(i); matched++; }
    }
    if (matched < 2 && !(matched === pt.length && matched >= 1 && pt.length === 1)) continue;
    // cobre todas as palavras do cadastro = melhor; palavras a mais digitadas pesam pouco
    const score = matched * 10 - (pt.length - matched) * 6 - (tt.length - matched) * 1;
    out.push({ item, matched, total: pt.length, score });
  }
  return out.sort((a, b) => b.score - a.score);
}

/**
 * Decide o vínculo automático: só quando o melhor candidato cobre TODAS as palavras do nome
 * cadastrado e é o único com essa pontuação. Caso contrário, devolve as opções para o funcionário escolher.
 */
export function pickPerson<T>(matches: NameMatch<T>[]): { auto: T | null; options: T[] } {
  if (!matches.length) return { auto: null, options: [] };
  const top = matches[0];
  const tie = matches.filter((m) => m.score === top.score).length > 1;
  if (top.matched === top.total && !tie) return { auto: top.item, options: [] };
  return { auto: null, options: matches.slice(0, 6).map((m) => m.item) };
}

/** Telefone do funcionário: só dígitos; sem código do país (10–11 dígitos) assume Brasil (55). */
export function normalizeBrPhone(raw: string): string {
  const d = String(raw ?? '').replace(/\D+/g, '');
  if (d.length === 10 || d.length === 11) return `55${d}`;
  return d;
}

const SUFFIX = new Set(['JUNIOR', 'JR', 'FILHO', 'NETO', 'SOBRINO', 'SOBRINHO', 'SEGUNDO']);

/**
 * Quão parecidos são dois nomes de pessoa (0 a 1), para sugerir cadastros repetidos:
 *  - 0,95: grafia quase igual (erro de digitação, acento, letra dobrada);
 *  - 0,85: mesmo primeiro nome e outra palavra em comum, ou um nome contido no outro (EDSON TEIXEIRA × EDSON TEIXEIRA SILVA);
 *  - 0,7: mesmo primeiro nome e um deles é "JUNIOR/FILHO/NETO" (EDSON JUNIOR × EDSON TEIXEIRA);
 *  - 0,5: só o primeiro nome igual; 0,4: mesmo sobrenome e mesma inicial.
 */
export function nameSimilarity(a: string, b: string): number {
  const x = nameTokens(a); const y = nameTokens(b);
  if (!x.length || !y.length) return 0;
  const fx = x.join(' '); const fy = y.join(' ');
  if (fx === fy) return 1;
  // grafia quase igual: mesmas palavras, cada uma igual ou com 1 erro (palavras de 6+ letras) — evita PABLO × PAULO, SILVA × GILVAN
  if (x.length === y.length && x.every((t, i) => tokenMatch(t, y[i]))) return 0.95;
  const firstSame = tokenMatch(x[0], y[0]);
  const restX = x.slice(1).filter((t) => !SUFFIX.has(t)); const restY = y.slice(1).filter((t) => !SUFFIX.has(t));
  const shared = restX.filter((t) => restY.some((u) => tokenMatch(t, u))).length;
  const contained = (p: string[], q: string[]) => p.length >= 2 && p.every((t) => q.some((u) => tokenMatch(t, u)));
  if (firstSame && (shared >= 1 || contained(x, y) || contained(y, x))) return 0.85;
  if (firstSame && (x.slice(1).some((t) => SUFFIX.has(t)) || y.slice(1).some((t) => SUFFIX.has(t)))) return 0.7;
  if (firstSame) return 0.5;
  if (x.length > 1 && y.length > 1 && tokenMatch(x[x.length - 1], y[y.length - 1]) && x[0][0] === y[0][0]) return 0.4;
  return 0;
}

/** Pares de cadastros provavelmente repetidos (mesma função), do mais parecido para o menos. */
export function similarPairs<T extends { id: number; name: string; role: string }>(people: T[], min = 0.7): { a: T; b: T; score: number }[] {
  const out: { a: T; b: T; score: number }[] = [];
  for (let i = 0; i < people.length; i++) {
    for (let j = i + 1; j < people.length; j++) {
      if (people[i].role !== people[j].role) continue;
      const s = nameSimilarity(people[i].name, people[j].name);
      if (s >= min) out.push({ a: people[i], b: people[j], score: s });
    }
  }
  return out.sort((p, q) => q.score - p.score || p.a.name.localeCompare(q.a.name));
}
