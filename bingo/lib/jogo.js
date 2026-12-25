// Regras do bingo de 75 bolas. Nada aqui guarda estado: a cartela é sempre
// recalculada a partir de sala + código + rodada.
import { createHash, createHmac, randomInt, timingSafeEqual } from 'node:crypto'

const LETRAS = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ' // sem 0/O e 1/I
const texto = (bytes, n) => Array.from(bytes.subarray(0, n), (b) => LETRAS[b % 32]).join('')

/** O id público da sala vem do segredo do organizador; só ele consegue controlar a sala. */
export const salaDoSegredo = (segredo) =>
  texto(createHash('sha256').update('sala:' + segredo).digest(), 8)

const selo = (chave, sala, semente) =>
  texto(createHmac('sha256', chave).update(`${sala}:${semente}`).digest(), 4)

/** Código da cartela: 5 letras sorteadas + 4 de selo, para ninguém inventar cartela. */
export function novoCodigo(chave, sala) {
  const semente = Array.from({ length: 5 }, () => LETRAS[randomInt(32)]).join('')
  return `${semente}-${selo(chave, sala, semente)}`
}

/** Devolve o código normalizado, ou null se não for uma cartela emitida para esta sala. */
export function validarCodigo(chave, sala, codigo) {
  const c = String(codigo ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')
  if (c.length !== 9) return null
  const semente = c.slice(0, 5)
  if (!timingSafeEqual(Buffer.from(selo(chave, sala, semente)), Buffer.from(c.slice(5)))) return null
  return `${semente}-${c.slice(5)}`
}

/** 25 números, linha a linha; o centro é 0 (livre). */
export function cartela(sala, codigo, rodada) {
  const linhas = Array(25)
  for (let col = 0; col < 5; col++) {
    const nums = Array.from({ length: 15 }, (_, i) => col * 15 + i + 1)
    const h = createHash('sha256').update(`${sala}:${codigo}:${rodada}:${col}`).digest()
    for (let i = 0; i < 5; i++) {
      const j = i + (h.readUInt32BE(i * 4) % (15 - i))
      ;[nums[i], nums[j]] = [nums[j], nums[i]]
    }
    nums.slice(0, 5).sort((a, b) => a - b).forEach((n, lin) => { linhas[lin * 5 + col] = n })
  }
  linhas[12] = 0
  return linhas
}

const CINCO = [0, 1, 2, 3, 4]
const FILAS = [
  ...CINCO.map((l) => CINCO.map((c) => l * 5 + c)),
  ...CINCO.map((c) => CINCO.map((l) => l * 5 + c)),
  CINCO.map((i) => i * 6),
  CINCO.map((i) => 4 + i * 4),
]

/** Quantos números faltam para ganhar no modo atual (0 = bingo). */
export function faltam(nums, sorteadas, modo) {
  const saiu = new Set([0, ...sorteadas])
  const falta = (pos) => pos.filter((p) => !saiu.has(nums[p])).length
  return modo === 'cheia' ? falta([...nums.keys()]) : Math.min(...FILAS.map(falta))
}
