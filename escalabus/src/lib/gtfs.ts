/**
 * Leitura do GTFS (arquivo .zip de linhas e horários publicado pelo GDF/SEMOB) direto no navegador.
 * O arquivo pode ter centenas de MB descompactado, então stop_times.txt é lido em fluxo,
 * guardando só a primeira partida de cada viagem das linhas escolhidas.
 */
import { Unzip, UnzipInflate } from 'fflate';

export type DayType = 'util' | 'sabado' | 'domingo';
export interface GtfsRoute { id: string; code: string; name: string; trips: number }
export interface GtfsIndex {
  routes: GtfsRoute[];
  /** trip_id -> [route_id, tipos de dia, sentido] */
  trips: Map<string, [string, DayType[], string]>;
}
export interface LineTimes { code: string; description: string; times: Record<DayType, { time: string; direction: string }[]> }

/** Divide uma linha CSV respeitando aspas. */
export function splitCsv(line: string): string[] {
  if (!line.includes('"')) return line.split(',');
  const out: string[] = []; let cur = ''; let q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') { if (q && line[i + 1] === '"') { cur += '"'; i++; } else q = !q; }
    else if (ch === ',' && !q) { out.push(cur); cur = ''; } else cur += ch;
  }
  out.push(cur);
  return out;
}

/** Lê arquivos do zip em fluxo; `wanted` decide quais e recebe cada linha de texto. */
async function streamZip(file: Blob, onLine: (name: string, header: string[], cols: string[]) => void, wanted: (name: string) => boolean,
  onProgress?: (p: number) => void): Promise<void> {
  const unzip = new Unzip();
  unzip.register(UnzipInflate);
  const dec = new Map<string, { td: TextDecoder; rest: string; header: string[] | null }>();
  unzip.onfile = (f) => {
    const name = f.name.split('/').pop()!.toLowerCase();
    if (!wanted(name)) return;
    const st = { td: new TextDecoder('utf-8'), rest: '', header: null as string[] | null };
    dec.set(f.name, st);
    f.ondata = (err, chunk, final) => {
      if (err) throw err;
      const text = st.rest + st.td.decode(chunk, { stream: !final });
      const lines = text.split(/\r?\n/);
      st.rest = final ? '' : lines.pop()!;
      for (const l of lines) {
        if (!l) continue;
        const cols = splitCsv(l);
        if (!st.header) { st.header = cols.map((c) => c.replace(/^﻿/, '').trim().toLowerCase()); continue; }
        onLine(name, st.header, cols);
      }
    };
    f.start();
  };
  const reader = file.stream().getReader();
  let read = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) { unzip.push(new Uint8Array(0), true); break; }
    read += value.length;
    unzip.push(value);
    onProgress?.(read / file.size);
    await new Promise((r) => setTimeout(r, 0)); // não trava a tela
  }
}

/** 1ª leitura: linhas (routes), viagens (trips) e calendário. */
export async function readGtfsIndex(file: Blob, onProgress?: (p: number) => void): Promise<GtfsIndex> {
  const routes = new Map<string, GtfsRoute>();
  const cal = new Map<string, DayType[]>();
  const rawTrips: [string, string, string, string][] = [];
  await streamZip(file, (name, h, c) => {
    const g = (k: string) => (c[h.indexOf(k)] ?? '').trim();
    if (name === 'routes.txt') {
      const id = g('route_id');
      routes.set(id, { id, code: g('route_short_name') || id, name: g('route_long_name') || g('route_desc'), trips: 0 });
    } else if (name === 'calendar.txt') {
      const d: DayType[] = [];
      if (['monday', 'tuesday', 'wednesday', 'thursday', 'friday'].some((k) => g(k) === '1')) d.push('util');
      if (g('saturday') === '1') d.push('sabado');
      if (g('sunday') === '1') d.push('domingo');
      cal.set(g('service_id'), d);
    } else if (name === 'trips.txt') {
      rawTrips.push([g('trip_id'), g('route_id'), g('service_id'), g('trip_headsign') || (g('direction_id') === '1' ? 'volta' : g('direction_id') === '0' ? 'ida' : '')]);
    }
  }, (n) => n === 'routes.txt' || n === 'trips.txt' || n === 'calendar.txt', onProgress);
  const trips = new Map<string, [string, DayType[], string]>();
  for (const [tid, rid, sid, dir] of rawTrips) {
    trips.set(tid, [rid, cal.get(sid) ?? ['util'], dir]);
    const r = routes.get(rid);
    if (r) r.trips++;
  }
  return { routes: [...routes.values()].sort((a, b) => a.code.localeCompare(b.code, 'pt-BR', { numeric: true })), trips };
}

const hhmm = (t: string) => {
  const m = /^(\d{1,2}):(\d{2})/.exec(t.trim());
  if (!m) return '';
  return `${String(Number(m[1]) % 24).padStart(2, '0')}:${m[2]}`;
};

/** 2ª leitura: horário de partida (primeira parada) de cada viagem das linhas escolhidas. */
export async function readGtfsTimes(file: Blob, idx: GtfsIndex, routeIds: Set<string>, onProgress?: (p: number) => void): Promise<LineTimes[]> {
  const first = new Map<string, { seq: number; time: string }>();
  await streamZip(file, (name, h, c) => {
    if (name !== 'stop_times.txt') return;
    const tid = c[h.indexOf('trip_id')];
    const t = idx.trips.get(tid);
    if (!t || !routeIds.has(t[0])) return;
    const seq = Number(c[h.indexOf('stop_sequence')]);
    const time = c[h.indexOf('departure_time')] || c[h.indexOf('arrival_time')];
    const cur = first.get(tid);
    if (!cur || seq < cur.seq) first.set(tid, { seq, time });
  }, (n) => n === 'stop_times.txt', onProgress);
  const byRoute = new Map<string, LineTimes>();
  const routes = new Map(idx.routes.map((r) => [r.id, r]));
  for (const [tid, { time }] of first) {
    const [rid, days, dir] = idx.trips.get(tid)!;
    const r = routes.get(rid)!;
    if (!byRoute.has(rid)) byRoute.set(rid, { code: r.code, description: r.name, times: { util: [], sabado: [], domingo: [] } });
    const hm = hhmm(time);
    if (!hm) continue;
    for (const d of days) byRoute.get(rid)!.times[d].push({ time: hm, direction: dir });
  }
  for (const lt of byRoute.values()) {
    for (const d of ['util', 'sabado', 'domingo'] as DayType[]) {
      const seen = new Set<string>();
      lt.times[d] = lt.times[d].filter((x) => { const k = `${x.time}|${x.direction}`; if (seen.has(k)) return false; seen.add(k); return true; })
        .sort((a, b) => a.time.localeCompare(b.time) || a.direction.localeCompare(b.direction));
    }
  }
  // linhas escolhidas sem horários também entram (só código e nome)
  for (const rid of routeIds) if (!byRoute.has(rid)) { const r = routes.get(rid); if (r) byRoute.set(rid, { code: r.code, description: r.name, times: { util: [], sabado: [], domingo: [] } }); }
  return [...byRoute.values()];
}
