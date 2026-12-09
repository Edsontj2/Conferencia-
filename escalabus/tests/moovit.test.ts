import { describe, expect, it } from 'vitest';
import { moovitUrlCode, parseMoovitLineList, parseMoovitText, spreadTimes } from '../shared/moovit';

describe('Moovit (texto colado)', () => {
  it('lê código, descrição, faixas por dia e partidas', () => {
    const txt = `Linha 0.783 de ônibus (Sobradinho II / Rodoviária do Plano Piloto)
Horários de ônibus da linha 0.783
domingo
06:00 - 21:30
segunda-feira
05:30 - 22:00
terça-feira
05:30 - 22:00
sábado
05:40 - 22:10
Horários de partida
Dias úteis
05:30 05:50 06:10
06:30
Sábado
05:40, 06:40`;
    const p = parseMoovitText(txt);
    expect(p.code).toBe('0.783');
    expect(p.description).toBe('Sobradinho II / Rodoviária do Plano Piloto');
    expect(p.ranges.domingo).toEqual({ first: '06:00', last: '21:30' });
    expect(p.ranges.util).toEqual({ first: '05:30', last: '22:00' });
    expect(p.times.util).toEqual(['05:30', '05:50', '06:10', '06:30']);
    expect(p.times.sabado).toEqual(['05:40', '06:40']);
    expect(p.times.domingo).toEqual([]);
  });
  it('sem dia no texto usa o dia escolhido', () => {
    expect(parseMoovitText('5:10\n05:40\n6h10', 'sabado').times.sabado).toEqual(['05:10', '05:40', '06:10']);
  });
  it('gera partidas pela frequência, inclusive após a meia-noite', () => {
    expect(spreadTimes('05:00', '06:00', 30)).toEqual(['05:00', '05:30', '06:00']);
    expect(spreadTimes('23:30', '00:30', 30)).toEqual(['23:30', '00:00', '00:30']);
  });
});

describe('parseMoovitLineList', () => {
  it('lê código e nome na mesma linha ou em linhas seguidas', () => {
    const r = parseMoovitLineList(`Linhas de ônibus em Brasília
0.111 Rodoviária do Plano Piloto / Esplanada
Linha 110.2 - Rodoviária / W3 Sul
147.1
Taguatinga Norte - Rodoviária
05:30 - 22:00
0.111 repetida
3101`);
    expect(r).toEqual([
      { code: '0.111', description: 'Rodoviária do Plano Piloto / Esplanada' },
      { code: '110.2', description: 'Rodoviária / W3 Sul' },
      { code: '147.1', description: 'Taguatinga Norte - Rodoviária' },
      { code: '3101', description: '' },
    ]);
  });
});

describe('moovitUrlCode', () => {
  it('tira o código da linha do link', () => {
    expect(moovitUrlCode('https://moovitapp.com/index/pt-br/transporte_p%C3%BAblico-time-0_782-Brasilia-1702-853015-609774-6555008-0')).toBe('0.782');
    expect(moovitUrlCode('https://moovitapp.com/index/pt-br/transporte_p%C3%BAblico-lines-Brasilia-1702-853015')).toBeNull();
    expect(moovitUrlCode('https://exemplo.com/x-time-0_782-Brasilia')).toBeNull();
    expect(moovitUrlCode('não é link')).toBeNull();
  });
});
