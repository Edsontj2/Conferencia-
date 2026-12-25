// npm start → abre o bingo neste computador; os celulares entram pela mesma rede Wi-Fi.
import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { networkInterfaces } from 'node:os'
import { extname } from 'node:path'
import { criarApi } from './lib/api.js'

const PORTA = Number(process.env.PORT) || 3000
const PUBLICO = new URL('./public/', import.meta.url)
const ARQUIVOS = new Map([
  ['/', 'index.html'], ['/jogar', 'jogar.html'],
  ...['estilo.css', 'comum.js', 'organizador.js', 'jogador.js'].map((f) => ['/' + f, f]),
])
const TIPOS = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' }

// A chave assina as cartelas; fica em arquivo para elas valerem depois de reiniciar.
const arqChave = new URL('./.chave', import.meta.url)
if (!existsSync(arqChave)) writeFileSync(arqChave, randomBytes(32).toString('hex'), { mode: 0o600 })
const chave = readFileSync(arqChave, 'utf8').trim()

/** Endereço que os celulares conseguem abrir (BINGO_ENDERECO força outro). */
function endereco() {
  if (process.env.BINGO_ENDERECO) return process.env.BINGO_ENDERECO.replace(/\/$/, '')
  const ips = Object.values(networkInterfaces()).flat().filter((i) => i.family === 'IPv4' && !i.internal).map((i) => i.address)
  const ip = ips.find((i) => i.startsWith('192.168.')) ?? ips.find((i) => i.startsWith('10.')) ?? ips[0] ?? 'localhost'
  return `http://${ip}:${PORTA}`
}
const memoria = new Map()
const loja = { ler: (k) => memoria.get(k), gravar: (k, v) => { memoria.set(k, v) } }
const api = criarApi({ chave, endereco, loja })

createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://local')
    if (url.pathname === '/api/bingo') {
      const partes = []
      let tamanho = 0
      for await (const p of req) {
        if ((tamanho += p.length) > 200_000) return res.writeHead(413).end()
        partes.push(p)
      }
      const r = req.method === 'POST' ? await api.POST(Buffer.concat(partes).toString()) : await api.GET(url.searchParams)
      return res.writeHead(r.status, Object.fromEntries(r.headers)).end(Buffer.from(await r.arrayBuffer()))
    }
    const arquivo = ARQUIVOS.get(url.pathname)
    if (!arquivo) return res.writeHead(404).end()
    const corpo = await readFile(new URL(arquivo, PUBLICO))
    res.writeHead(200, { 'Content-Type': TIPOS[extname(arquivo)], 'Cache-Control': 'no-cache' }).end(corpo)
  } catch (e) {
    console.error(e)
    if (!res.headersSent) res.writeHead(500)
    res.end()
  }
}).listen(PORTA, () => {
  console.log(`\nBingo no ar!\n  Organizador (neste computador): http://localhost:${PORTA}\n  Celulares (mesmo Wi-Fi), pelo QR Code: ${endereco()}\n`)
})
