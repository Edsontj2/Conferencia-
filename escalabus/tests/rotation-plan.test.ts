import { describe, expect, it } from 'vitest';
import { addDays } from '../shared/time';
import { planRotation, sundayOffWeek } from '../shared/week';
import type { Person, Service } from '../shared/types';

const person = (id: number, role: 'motorista' | 'cobrador'): Person => ({
  id, name: `P${id}`, role, shiftName: 'Geral', availStart: '00:00', availEnd: '00:00', whatsapp: null, active: true, daysOff: [],
} as unknown as Person);
const svc = (id: number, weekday: number): Service => ({ id, weekday, lineId: 1, busId: null, startTime: '06:00', endTime: '12:00', shiftName: 'Geral', active: true } as unknown as Service);

describe('rodízio 5x2 pela necessidade de cada dia', () => {
  it('cada dia folga só quem sobra; domingo sim, domingo não; 2 folgas por pessoa', () => {
    const MON = '2026-12-14';
    const people = [...Array.from({ length: 20 }, (_, i) => person(i + 1, 'motorista')), ...Array.from({ length: 20 }, (_, i) => person(i + 101, 'cobrador'))];
    // 14 serviços de segunda a sexta, 18 no sábado (dia cheio), 8 no domingo
    let id = 1;
    const services = [...Array.from({ length: 14 }, () => svc(id++, 8)), ...Array.from({ length: 18 }, () => svc(id++, 6)), ...Array.from({ length: 8 }, () => svc(id++, 0))];
    const plan = planRotation(MON, people, services);
    for (const p of people) {
      const days = plan.get(p.id)!;
      expect(new Set(days).size).toBe(2);
      expect(days.includes(addDays(MON, 6))).toBe(sundayOffWeek(p.id, MON));
    }
    for (const role of ['motorista', 'cobrador']) {
      const team = people.filter((p) => p.role === role);
      for (let i = 0; i < 6; i++) {
        const d = addDays(MON, i);
        const off = team.filter((p) => plan.get(p.id)!.includes(d)).length;
        const need = i === 5 ? 18 : 14;
        expect(team.length - off).toBeGreaterThanOrEqual(need); // sempre gente suficiente para os serviços do dia
      }
      // sábado cheio: no máximo 2 folgam
      expect(team.filter((p) => plan.get(p.id)!.includes(addDays(MON, 5))).length).toBeLessThanOrEqual(2);
    }
    // muda entre semanas
    const next = planRotation(addDays(MON, 7), people, services);
    expect(people.some((p) => next.get(p.id)!.join() !== plan.get(p.id)!.join())).toBe(true);
  });
});
