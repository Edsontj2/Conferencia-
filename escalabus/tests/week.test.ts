import { describe, expect, it } from 'vitest';
import { generateWeek, hoursByPerson, mondayOf, sameLine, validateWeek, weekDates, weekSlots } from '../shared/week';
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
