import { describe, expect, it } from 'vitest';
import { generateWeek, hoursByPerson, mondayOf, prevKey, sameLine, validateWeek, weekDates, weekSlots, type PreviousMap } from '../shared/week';
import { indexOccurrences } from '../shared/occurrences';
import { addDays } from '../shared/time';
import type { Bus, Line, Person, Service } from '../shared/types';

const P = (id: number, role: Person['role'], x: Partial<Person> = {}): Person => ({
  id, name: `P${id}`, role, shiftName: 'Manhã', availStart: '05:00', availEnd: '18:00', whatsapp: null, active: true, daysOff: [0], ...x,
});
const lines: Line[] = [{ id: 1, code: '0.783', description: null, active: true }, { id: 2, code: '141.6', description: null, active: true }];
const buses: Bus[] = [];
const svc = (id: number, lineId: number, start: string, end: string, weekday: Service['weekday'] = 8): Service =>
  ({ id, weekday, lineId, busId: null, startTime: start, endTime: end, shiftName: start < '10:00' ? 'Manhã' : 'Tarde', active: true, code: String(id) });
const services = [svc(1, 1, '05:00', '11:00'), svc(2, 2, '06:00', '12:00'), svc(3, 1, '12:00', '18:00'), svc(4, 2, '13:00', '19:00', 8), svc(5, 1, '07:00', '13:00', 6)];
const MON = '2026-12-07';
const settings = { maxServicesPerDay: 1, regime: '6x1' as const, dailyHours: 6 };

describe('escala semanal', () => {
  it('datas da semana e segunda-feira', () => {
    expect(mondayOf('2026-12-10')).toBe(MON);
    expect(mondayOf('2026-12-13')).toBe(MON);
    expect(weekDates(MON)).toEqual(['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11']);
    expect(sameLine('0.783', '.783')).toBe(true);
    expect(sameLine('141.6', '.6')).toBe(true);
    expect(sameLine('141.6', '141.8')).toBe(false);
  });

  it('vagas só dos dias úteis; titular a semana toda; folguista cobre a folga', () => {
    const slots = weekSlots(MON, services, lines, buses);
    expect(slots).toHaveLength(4 * 5); // o serviço 5 é de sábado
    const people = [
      P(1, 'motorista', { daysOff: [3] }), P(2, 'motorista'), P(3, 'motorista', { availStart: '10:00', availEnd: '00:00', shiftName: 'Tarde' }),
      P(4, 'motorista', { availStart: '10:00', availEnd: '00:00', shiftName: 'Tarde' }), P(5, 'motorista'),
      P(11, 'cobrador'), P(12, 'cobrador'), P(13, 'cobrador', { availStart: '10:00', availEnd: '00:00' }), P(14, 'cobrador', { availStart: '10:00', availEnd: '00:00' }), P(15, 'cobrador'),
    ];
    const r = generateWeek({ monday: MON, slots, people, settings, weekendWork: new Map(), seed: 3 });
    expect(r.unfilled).toBe(0);
    const ctx = { monday: MON, people: new Map(people.map((p) => [p.id, p])), settings, weekendWork: new Map<number, Set<string>>() };
    const issues = validateWeek(r.entries, ctx);
    expect(issues.filter((i) => i.severity !== 'warning')).toEqual([]);
    // P1 não trabalha na quarta (folga fixa)
    expect(r.entries.some((e) => e.driverId === 1 && e.date === '2026-12-09')).toBe(false);
    // continuidade: cada serviço tem no máximo 2 motoristas na semana (titular + folguista)
    for (const sid of [1, 2, 3, 4]) expect(new Set(r.entries.filter((e) => e.serviceId === sid).map((e) => e.driverId)).size).toBeLessThanOrEqual(2);
  });

  it('fixação do usuário vale fora do turno e cria a vaga se não houver serviço no horário', () => {
    const people = [P(1, 'motorista', { availStart: '10:00', availEnd: '00:00', shiftName: 'Tarde' }), P(2, 'motorista'), P(3, 'motorista'), P(4, 'motorista'), P(5, 'motorista'),
      P(11, 'cobrador'), P(12, 'cobrador'), P(13, 'cobrador'), P(14, 'cobrador'), P(15, 'cobrador')];
    const slots = weekSlots(MON, services, lines, buses);
    const r = generateWeek({ monday: MON, slots, people, settings, weekendWork: new Map(), seed: 1,
      pins: [{ personId: 1, dates: weekDates(MON), lineCode: '.6', startTime: '06:00' }, { personId: 2, dates: [MON], lineCode: '.783', startTime: '04:30' }] });
    expect(r.pinsApplied).toBe(6);
    expect(r.entries.filter((e) => e.driverId === 1 && e.lineCode === '141.6' && e.startTime === '06:00')).toHaveLength(5);
    const extra = r.entries.find((e) => e.driverId === 2 && e.startTime === '04:30');
    expect(extra).toMatchObject({ lineCode: '.783', endTime: '10:30', pinned: true });
    const ctx = { monday: MON, people: new Map(people.map((p) => [p.id, p])), settings, weekendWork: new Map<number, Set<string>>() };
    const iss = validateWeek(r.entries, ctx).filter((i) => i.code === 'OUTSIDE_SHIFT' && i.message.includes('P1'));
    expect(iss.every((i) => i.severity === 'warning')).toBe(true);
  });

  it('regime 5x2 conta o fim de semana; quinzena faz manhã e tarde', () => {
    const people = [P(1, 'motorista', { quinzena: true, prefAmServiceId: 1, prefPmServiceId: 3 }), P(2, 'motorista'), P(3, 'motorista'), P(4, 'motorista'),
      P(11, 'cobrador'), P(12, 'cobrador'), P(13, 'cobrador'), P(14, 'cobrador'), P(15, 'cobrador')];
    const slots = weekSlots(MON, services, lines, buses);
    const weekendWork = new Map([[2, new Set(['2026-12-12'])]]);
    const s52 = { ...settings, regime: '5x2' as const };
    const r = generateWeek({ monday: MON, slots, people, settings: s52, weekendWork, seed: 2 });
    expect(r.entries.filter((e) => e.driverId === 1)).toHaveLength(10);
    expect(new Set(r.entries.filter((e) => e.driverId === 2).map((e) => e.date)).size).toBeLessThanOrEqual(4);
    const ctx = { monday: MON, people: new Map(people.map((p) => [p.id, p])), settings: s52, weekendWork };
    expect(validateWeek(r.entries, ctx).filter((i) => i.code === 'REGIME')).toEqual([]);
    const h = hoursByPerson(r.entries, 6).find((x) => x.personId === 1)!;
    expect(h).toMatchObject({ days: 5, minutes: 60 * 60, overtime: 30 * 60 });
  });
});

describe('repetição da última escala, ausências e sobras', () => {
  const people = [
    P(1, 'motorista'), P(2, 'motorista'), P(3, 'motorista', { availStart: '10:00', availEnd: '00:00', shiftName: 'Tarde' }),
    P(4, 'motorista', { availStart: '10:00', availEnd: '00:00', shiftName: 'Tarde' }), P(5, 'motorista'), P(6, 'motorista'),
    P(11, 'cobrador'), P(12, 'cobrador'), P(13, 'cobrador', { availStart: '10:00', availEnd: '00:00' }), P(14, 'cobrador', { availStart: '10:00', availEnd: '00:00' }), P(15, 'cobrador'), P(16, 'cobrador'),
  ];
  const NEXT = addDays(MON, 7);
  const toPrev = (entries: ReturnType<typeof generateWeek>['entries']): PreviousMap =>
    new Map(entries.filter((e) => e.serviceId != null).map((e) => [prevKey(e.date, e.serviceId!), { driverId: e.driverId, conductorId: e.conductorId }]));
  const first = generateWeek({ monday: MON, slots: weekSlots(MON, services, lines, buses), people, settings, weekendWork: new Map(), seed: 7 });
  const sig = (es: { date: string; serviceId: number | null; driverId: number | null; conductorId: number | null }[]) =>
    es.map((e) => `${new Date(`${e.date}T12:00:00Z`).getUTCDay()}|${e.serviceId}|${e.driverId}|${e.conductorId}`).sort();

  it('sem mudança nas regras, gera exatamente a mesma escala (outra semente)', () => {
    const r = generateWeek({ monday: NEXT, slots: weekSlots(NEXT, services, lines, buses), people, settings, weekendWork: new Map(), previous: toPrev(first.entries), seed: 999 });
    expect(sig(r.entries)).toEqual(sig(first.entries));
    expect(r.changed).toBe(0);
    expect(r.kept).toBe(first.entries.reduce((t, e) => t + (e.driverId != null ? 1 : 0) + (e.conductorId != null ? 1 : 0), 0));
  });

  it('6x1: cada titular trabalha todos os dias úteis', () => {
    const worked = new Map<number, Set<string>>();
    for (const e of first.entries) for (const id of [e.driverId, e.conductorId]) if (id != null) { if (!worked.has(id)) worked.set(id, new Set()); worked.get(id)!.add(e.date); }
    const full = [...worked.values()].filter((d) => d.size === 5).length;
    expect(full).toBeGreaterThanOrEqual(8); // 4 serviços × 2 funções, mesma pessoa de segunda a sexta
  });

  it('mudança de regra (folga nova / ausência) muda só a pessoa afetada', () => {
    const titular = first.entries.find((e) => e.serviceId === 1 && e.date === MON)!.driverId!;
    const changedPeople = people.map((p) => (p.id === titular ? { ...p, daysOff: [3] } : p)); // passou a folgar na quarta
    const r = generateWeek({ monday: NEXT, slots: weekSlots(NEXT, services, lines, buses), people: changedPeople, settings, weekendWork: new Map(), previous: toPrev(first.entries), seed: 5 });
    const diff = sig(r.entries).filter((x) => !sig(first.entries).includes(x));
    expect(diff).toHaveLength(1);
    expect(diff[0].startsWith('3|1|')).toBe(true); // quarta, serviço 1
    expect(r.entries.some((e) => e.driverId === titular && e.date === addDays(NEXT, 2))).toBe(false);
  });

  it('sobra: folga num dia, dobra em outro (dois serviços) e o validador cobra a dobra', () => {
    const titular = first.entries.find((e) => e.serviceId === 1 && e.date === MON)!.driverId!;
    const occ = indexOccurrences([{ id: 1, personId: titular, personName: '', kind: 'sobra', dateFrom: addDays(NEXT, 2), dateTo: addDays(NEXT, 2), doubleDate: NEXT, note: '' }], NEXT, addDays(NEXT, 6));
    const r = generateWeek({ monday: NEXT, slots: weekSlots(NEXT, services, lines, buses), people, settings, weekendWork: new Map(), previous: toPrev(first.entries),
      exclusions: occ.off, doubles: occ.double, seed: 5 });
    const ctx = { monday: NEXT, people: new Map(people.map((p) => [p.id, p])), settings, weekendWork: new Map<number, Set<string>>(), occ };
    expect(r.entries.some((e) => e.driverId === titular && e.date === addDays(NEXT, 2))).toBe(false); // folga da sobra
    const issues = validateWeek(r.entries, ctx);
    expect(issues.filter((i) => i.code === 'ABSENT')).toEqual([]);
    // sem vaga livre na segunda o gerador não inventa serviço: o validador avisa que falta a dobra
    const onDouble = r.entries.filter((e) => e.driverId === titular && e.date === NEXT).length;
    if (onDouble < 2) expect(issues.some((i) => i.code === 'SOBRA')).toBe(true);
    // dobrando manualmente num serviço que não sobrepõe, não há erro de limite
    const other = r.entries.find((e) => e.date === NEXT && e.serviceId === 4)!;
    const edited = r.entries.map((e) => (e === other ? { ...e, driverId: titular } : e));
    const iss2 = validateWeek(edited, ctx);
    expect(iss2.filter((i) => i.code === 'DAY_LIMIT' || i.code === 'SOBRA')).toEqual([]);
    // escalar a pessoa no dia da folga da sobra é erro
    const bad = edited.map((e) => (e.date === addDays(NEXT, 2) && e.serviceId === 1 ? { ...e, driverId: titular } : e));
    expect(validateWeek(bad, ctx).some((i) => i.code === 'ABSENT' && i.severity === 'error')).toBe(true);
  });

  it('sobra com vaga livre no dia da dobra: a pessoa da sobra tem prioridade', () => {
    const titular = first.entries.find((e) => e.serviceId === 1 && e.date === MON)!.driverId!;
    // o titular do serviço 4 falta na segunda: a vaga dele vai para quem tem sobra
    const t4 = first.entries.find((e) => e.serviceId === 4 && e.date === MON)!.driverId!;
    const occ = indexOccurrences([
      { id: 1, personId: titular, personName: '', kind: 'sobra', dateFrom: addDays(NEXT, 2), dateTo: addDays(NEXT, 2), doubleDate: NEXT, note: '' },
      { id: 2, personId: t4, personName: '', kind: 'ausencia', dateFrom: NEXT, dateTo: NEXT, doubleDate: null, note: '' },
    ], NEXT, addDays(NEXT, 6));
    const tarde = people.map((p) => (p.id === titular ? { ...p, availStart: '04:00', availEnd: '00:00' } : p));
    const r = generateWeek({ monday: NEXT, slots: weekSlots(NEXT, services, lines, buses), people: tarde, settings, weekendWork: new Map(), previous: toPrev(first.entries),
      exclusions: occ.off, doubles: occ.double, seed: 5 });
    expect(r.entries.filter((e) => e.driverId === titular && e.date === NEXT)).toHaveLength(2);
  });
});
