/**
 * Planilha de horários das linhas: uma linha por partida, com colunas
 * "Linha", "Tipo de dia" (Dias úteis / Sábado / Domingo e feriados), "Partida" (hora)
 * e, se houver, "Itinerário" e "Sentido". Os nomes das colunas podem variar um pouco.
 */
export type Cell = string | number | null;
export type PlanDay = 'util' | 'sabado' | 'domingo';
export interface PlanLine { code: string; description: string; times: Record<PlanDay, { time: string; direction: string }[]> }
export interface PlanResult { sheet: string; lines: PlanLine[]; ignored: number }

const norm = (s: unknown) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
const pick = (head: string[], ...keys: string[]) => head.findIndex((h) => keys.some((k) => h === k || h.startsWith(k)));

export function dayOf(v: Cell): PlanDay | null {
  const n = norm(v);
  if (!n) return null;
  if (n.includes('dom') || n.includes('feriad')) return 'domingo';
  if (n.includes('sab')) return 'sabado';
  if (n.includes('util') || n.includes('uteis') || n.includes('seg') || n.includes('semana')) return 'util';
  return null;
}

export function timeOf(v: Cell): string | null {
  if (v == null || v === '') return null;
  if (typeof v === 'number') {
    const frac = v >= 1 ? v - Math.floor(v) : v;
    const min = Math.round(frac * 1440) % 1440;
    return `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
  }
  const m = /^(\d{1,2})[:hH](\d{2})/.exec(v.trim());
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return null;
  return `${m[1].padStart(2, '0')}:${m[2]}`;
}

export function parseTimesSheets(sheets: { name: string; rows: Cell[][] }[]): PlanResult | null {
  for (const s of sheets) {
    for (let h = 0; h < Math.min(s.rows.length, 10); h++) {
      const head = (s.rows[h] ?? []).map(norm);
      const cLine = pick(head, 'linha', 'codigo');
      const cDay = pick(head, 'tipo de dia', 'dia', 'tipo');
      const cTime = pick(head, 'partida', 'horario', 'hora', 'saida');
      if (cLine < 0 || cDay < 0 || cTime < 0) continue;
      const cDesc = pick(head, 'itinerario', 'descricao', 'nome');
      const cDir = pick(head, 'sentido', 'direcao');
      const map = new Map<string, PlanLine>();
      let ignored = 0;
      for (const row of s.rows.slice(h + 1)) {
        const code = String(row[cLine] ?? '').trim().toUpperCase();
        const day = dayOf(row[cDay]);
        const time = timeOf(row[cTime]);
        if (!code || !day || !time) { if (row.some((c) => c != null && c !== '')) ignored++; continue; }
        let l = map.get(code);
        if (!l) { l = { code, description: '', times: { util: [], sabado: [], domingo: [] } }; map.set(code, l); }
        if (!l.description && cDesc >= 0 && row[cDesc]) l.description = String(row[cDesc]).trim().slice(0, 200);
        const direction = cDir >= 0 && row[cDir] ? String(row[cDir]).trim().slice(0, 80) : '';
        if (!l.times[day].some((t) => t.time === time && t.direction === direction)) l.times[day].push({ time, direction });
      }
      if (!map.size) continue;
      for (const l of map.values()) for (const d of ['util', 'sabado', 'domingo'] as const) l.times[d].sort((a, b) => a.time.localeCompare(b.time));
      return { sheet: s.name, lines: [...map.values()].sort((a, b) => a.code.localeCompare(b.code, 'pt-BR', { numeric: true })), ignored };
    }
  }
  return null;
}
