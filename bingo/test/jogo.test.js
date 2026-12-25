import test from 'node:test'
import assert from 'node:assert/strict'
import { cartela, faltam, novoCodigo, validarCodigo } from '../lib/jogo.js'

test('cartelas respeitam as colunas, sem repetição, e são estáveis', () => {
  for (let i = 0; i < 2000; i++) {
    const c = cartela('AAAAAAAA', 'X' + i, 1)
    assert.equal(new Set(c).size, 25)
    assert.equal(c[12], 0)
    c.forEach((n, p) => { if (n) assert.equal(Math.floor((n - 1) / 15), p % 5) })
  }
  assert.deepEqual(cartela('A', 'B', 1), cartela('A', 'B', 1))
  assert.notDeepEqual(cartela('A', 'B', 1), cartela('A', 'B', 2))
})
test('só aceita código emitido para a sala', () => {
  const c = novoCodigo('k', 'SALA2222')
  assert.equal(validarCodigo('k', 'SALA2222', c.toLowerCase().replace('-', ' ')), c)
  assert.equal(validarCodigo('k', 'OUTRA222', c), null)
  assert.equal(validarCodigo('k', 'SALA2222', 'AAAAA-AAAA'), null)
  assert.equal(validarCodigo('k', 'SALA2222', null), null)
})
test('linha, coluna, diagonal e cartela cheia', () => {
  const c = cartela('S', 'C', 1)
  const de = (...p) => p.map((i) => c[i]).filter(Boolean)
  assert.equal(faltam(c, [], 'linha'), 4)
  assert.equal(faltam(c, de(0, 1, 2, 3, 4), 'linha'), 0)
  assert.equal(faltam(c, de(1, 6, 11, 16, 21), 'linha'), 0)
  assert.equal(faltam(c, de(0, 6, 12, 18, 24), 'linha'), 0)
  assert.equal(faltam(c, de(4, 8, 12, 16, 20), 'linha'), 0)
  assert.equal(faltam(c, de(0, 1, 2, 3), 'linha'), 1)
  assert.equal(faltam(c, de(0, 1, 2, 3, 4), 'cheia'), 19)
  assert.equal(faltam(c, c, 'cheia'), 0)
})
