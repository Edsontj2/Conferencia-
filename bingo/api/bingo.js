// Entrada na Vercel: a mesma API do servidor local, com o estado no Runtime Cache.
import { getCache } from '@vercel/functions'
import { criarApi } from '../lib/api.js'

function api(req) {
  if (!process.env.BINGO_CHAVE) throw new Error('BINGO_CHAVE não configurada')
  const cache = getCache({ namespace: 'bingo' })
  return criarApi({
    chave: process.env.BINGO_CHAVE,
    endereco: () => new URL(req.url).origin,
    loja: { ler: (k) => cache.get(k), gravar: (k, v) => cache.set(k, v, { ttl: 12 * 3600 }) },
  })
}
export const GET = (req) => api(req).GET(new URL(req.url).searchParams)
export const POST = async (req) => api(req).POST(await req.text())
