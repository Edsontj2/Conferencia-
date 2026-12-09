import { describe, expect, it } from 'vitest';
import { parseTimesSheets, timeOf } from '../shared/planilha';

describe('planilha de horários', () => {
  it('converte hora do Excel e texto', () => {
    expect(timeOf(4 / 24 + 50 / 1440)).toBe('04:50');
    expect(timeOf('5h05')).toBe('05:05');
    expect(timeOf('25:00')).toBeNull();
  });
  it('acha a aba de partidas e agrupa por linha e dia', () => {
    const r = parseTimesSheets([
      { name: 'Resumo', rows: [['Linha', 'Itinerário resumido', 'Dias úteis'], ['0.782', 'Circular', 9]] },
      { name: 'Partidas', rows: [
        ['Linha', 'Tipo de dia', 'Partida', 'Itinerário resumido'],
        ['0.782', 'Dias úteis', 5 / 24 + 40 / 1440, 'Circular Itapoã / Paranoá / Lago Sul'],
        ['0.782', 'Dias úteis', 4 / 24 + 50 / 1440, 'Circular Itapoã / Paranoá / Lago Sul'],
        ['0.782', 'Domingo e feriados', 6 / 24 + 35 / 1440, null],
        ['141.1', 'Sábado', '05:50', 'Itapoã / RK'],
        [null, null, null, null],
        ['x', 'qualquer', 'nada', null],
      ] },
    ]);
    expect(r?.sheet).toBe('Partidas');
    expect(r?.ignored).toBe(1);
    expect(r?.lines).toEqual([
      { code: '0.782', description: 'Circular Itapoã / Paranoá / Lago Sul', times: { util: [{ time: '04:50', direction: '' }, { time: '05:40', direction: '' }], sabado: [], domingo: [{ time: '06:35', direction: '' }] } },
      { code: '141.1', description: 'Itapoã / RK', times: { util: [], sabado: [{ time: '05:50', direction: '' }], domingo: [] } },
    ]);
  });
});
