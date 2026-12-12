import { describe, expect, it } from 'vitest';
import { nameSimilarity, similarPairs } from '../shared/names';

describe('nomes parecidos', () => {
  it('pontua os casos comuns', () => {
    expect(nameSimilarity('EDSON TEIXEIRA', 'EDSON TEXEIRA')).toBeGreaterThanOrEqual(0.95);
    expect(nameSimilarity('Henrrique Grecco', 'HENRIQUE GRECO')).toBeGreaterThanOrEqual(0.95);
    expect(nameSimilarity('EDSON TEIXEIRA', 'EDSON TEIXEIRA DA SILVA')).toBe(0.85);
    expect(nameSimilarity('EDSON JUNIOR', 'EDSON TEIXEIRA')).toBe(0.7);
    expect(nameSimilarity('JOSE FERREIRA', 'JOSE ALEXANDRE')).toBe(0.5);
    expect(nameSimilarity('PAULO SOUZA', 'MARIA LIMA')).toBe(0);
    // nomes diferentes que só se parecem não contam como erro de digitação
    expect(nameSimilarity('FRANCISCO DA SILVA', 'FRANCISCO GILVAN')).toBe(0.5);
    expect(nameSimilarity('PABLO HENRIQUE', 'PAULO HENRRIQUE')).toBeLessThan(0.7);
    expect(nameSimilarity('IVAM GOMES', 'YAN GOMES')).toBeLessThan(0.7);
    expect(nameSimilarity('MICAELE OLIVEIRA', 'MIZAEL OLIVEIRA')).toBeLessThan(0.7);
  });
  it('lista pares só da mesma função, mais parecidos primeiro', () => {
    const ps = [
      { id: 1, name: 'EDSON TEIXEIRA', role: 'motorista' }, { id: 2, name: 'EDSON JUNIOR', role: 'motorista' },
      { id: 3, name: 'EDSON TEXEIRA', role: 'motorista' }, { id: 4, name: 'EDSON TEIXEIRA', role: 'cobrador' }, { id: 5, name: 'JOSE LIMA', role: 'motorista' },
    ];
    const pairs = similarPairs(ps).map((p) => `${p.a.id}-${p.b.id}`);
    expect(pairs[0]).toBe('1-3');
    expect(pairs).toContain('1-2');
    expect(pairs.some((p) => p.includes('4'))).toBe(false);
    expect(pairs.some((p) => p.includes('5'))).toBe(false);
  });
});
