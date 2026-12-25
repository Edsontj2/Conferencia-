// O navegador do organizador é o dono do jogo e reenvia o estado inteiro a cada
// poucos segundos; o servidor guarda só em memória e repassa aos jogadores.
import QRCode from 'qrcode'
import { cartela, faltam, novoCodigo, salaDoSegredo, validarCodigo } from './jogo.js'

const LIMITE_JOGADORES = 500

const json = (dados, status = 200) =>
  Response.json(dados, { status, headers: { 'Cache-Control': 'no-store' } })
const erro = (msg, status = 400) => json({ erro: msg }, status)

const limpar = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n)
const salaOk = (s) => /^[2-9A-Z]{8}$/.test(s ?? '')

export function criarApi({ chave, endereco }) {
  const salas = new Map() // sala → { estado, entradas: {codigo: nome}, ganhadores: {rodada: []} }

  function registrar(s, codigo, nome) {
    if (!s.entradas[codigo] && Object.keys(s.entradas).length < LIMITE_JOGADORES) s.entradas[codigo] = nome
  }

  const acoes = {
    // Organizador: publica o estado e recebe quem entrou e quem ganhou.
    async publicar(b) {
      if (typeof b.segredo !== 'string' || b.segredo.length < 20 || b.segredo.length > 100) return erro('Segredo inválido', 403)
      const sala = salaDoSegredo(b.segredo)
      const e = b.estado ?? {}
      const sorteadas = [...new Set(Array.isArray(e.sorteadas) ? e.sorteadas : [])]
        .filter((n) => Number.isInteger(n) && n >= 1 && n <= 75)
      const rodada = Math.max(1, Math.trunc(Number(e.rodada)) || 1)
      const s = salas.get(sala) ?? { entradas: {}, ganhadores: {} }
      salas.set(sala, s)
      s.estado = {
        titulo: limpar(e.titulo, 40) || 'Bingo',
        rodada,
        modo: e.modo === 'cheia' ? 'cheia' : 'linha',
        aberta: e.aberta === true,
        sorteadas,
        ganhadores: (Array.isArray(e.ganhadores) ? e.ganhadores : []).slice(0, 100)
          .map((g) => ({ id: limpar(g.id, 5), nome: limpar(g.nome, 24), modo: g.modo === 'cheia' ? 'cheia' : 'linha' })),
        jogadores: (Array.isArray(e.jogadores) ? e.jogadores : []).slice(0, LIMITE_JOGADORES).map((j) => limpar(j, 5)),
      }
      return json({ sala, link: `${endereco()}/jogar?s=${sala}`, entradas: s.entradas, ganhadores: s.ganhadores[rodada] ?? [] })
    },

    async entrar(b) {
      const nome = limpar(b.nome, 24)
      if (!salaOk(b.sala)) return erro('Sala inválida')
      if (!nome) return erro('Escreva seu nome')
      const s = salas.get(b.sala)
      const est = s?.estado
      if (!est) return erro('O organizador ainda não abriu esta sala. Tente de novo em instantes.', 404)
      if (!est.aberta) return erro('O sorteio já começou. Peça ao organizador para reabrir as entradas.', 409)
      if (est.jogadores.length >= LIMITE_JOGADORES) return erro('A sala está cheia.', 409)
      const codigo = novoCodigo(chave, b.sala)
      registrar(s, codigo, nome)
      return json({ codigo })
    },

    // O jogador repete até aparecer na lista publicada pelo organizador.
    async presenca(b) {
      const codigo = salaOk(b.sala) && validarCodigo(chave, b.sala, b.codigo)
      if (!codigo) return erro('Cartela inválida')
      const s = salas.get(b.sala)
      if (!s) return erro('Sala fora do ar', 404)
      registrar(s, codigo, limpar(b.nome, 24) || 'Sem nome')
      return json({ ok: true })
    },

    async gritar(b) {
      const codigo = salaOk(b.sala) && validarCodigo(chave, b.sala, b.codigo)
      if (!codigo) return erro('Cartela inválida')
      const s = salas.get(b.sala)
      const est = s?.estado
      if (!est) return erro('Sala fora do ar', 404)
      const falta = faltam(cartela(b.sala, codigo, est.rodada), est.sorteadas, est.modo)
      if (falta > 0) return json({ bingo: false, falta })
      const lista = (s.ganhadores[est.rodada] ??= [])
      if (!lista.some((g) => g.codigo === codigo && g.modo === est.modo)) {
        lista.push({ codigo, nome: limpar(b.nome, 24), modo: est.modo, bolas: est.sorteadas.length })
      }
      return json({ bingo: true })
    },
  }

  return {
    async POST(corpo) {
      let b
      try { b = JSON.parse(corpo) } catch { return erro('Pedido inválido') }
      const acao = Object.hasOwn(acoes, b?.acao) && acoes[b.acao]
      return acao ? acao(b) : erro('Ação desconhecida')
    },

    async GET(q) {
      const sala = q.get('sala')
      if (!salaOk(sala)) return erro('Sala inválida')
      switch (q.get('ver')) {
        case 'estado': {
          const est = salas.get(sala)?.estado
          return est ? json(est) : erro('Sala não encontrada', 404)
        }
        case 'cartela': {
          const codigo = validarCodigo(chave, sala, q.get('codigo'))
          const rodada = Number(q.get('rodada'))
          if (!codigo) return erro('Este código não é de uma cartela desta sala', 404)
          if (!Number.isInteger(rodada) || rodada < 1) return erro('Rodada inválida')
          return json({ codigo, nums: cartela(sala, codigo, rodada) })
        }
        case 'qr': {
          const svg = await QRCode.toString(`${endereco()}/jogar?s=${sala}`, { type: 'svg', margin: 2 })
          return new Response(svg, { headers: { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store' } })
        }
      }
      return erro('Pedido desconhecido')
    },
  }
}
