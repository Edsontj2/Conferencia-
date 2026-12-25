// O navegador do organizador é o dono do jogo e reenvia o estado inteiro a cada
// poucos segundos; a loja (memória ou cache) só repassa aos jogadores. Se ela
// perder algo, os próximos envios do organizador e dos jogadores refazem.
import QRCode from 'qrcode'
import { cartela, faltam, novoCodigo, salaDoSegredo, validarCodigo } from './jogo.js'

const LIMITE_JOGADORES = 500
const FATIAS = 8 // entradas divididas em chaves, para gravações simultâneas não se atropelarem

const json = (dados, status = 200, cache = 'no-store') =>
  Response.json(dados, { status, headers: { 'Cache-Control': cache } })
const erro = (msg, status = 400) => json({ erro: msg }, status)

const limpar = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n)
const salaOk = (s) => /^[2-9A-Z]{8}$/.test(s ?? '')

export function criarApi({ chave, endereco, loja }) {
  const lerEstado = (sala) => loja.ler(`est:${sala}`)

  async function registrar(sala, codigo, nome) {
    const k = `ent:${sala}:${codigo.charCodeAt(0) % FATIAS}`
    const atual = (await loja.ler(k)) ?? {}
    if (atual[codigo] || Object.keys(atual).length >= LIMITE_JOGADORES) return
    await loja.gravar(k, { ...atual, [codigo]: nome })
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
      await loja.gravar(`est:${sala}`, {
        titulo: limpar(e.titulo, 40) || 'Bingo',
        rodada,
        modo: e.modo === 'cheia' ? 'cheia' : 'linha',
        aberta: e.aberta === true,
        sorteadas,
        ganhadores: (Array.isArray(e.ganhadores) ? e.ganhadores : []).slice(0, 100)
          .map((g) => ({ id: limpar(g.id, 5), nome: limpar(g.nome, 24), modo: g.modo === 'cheia' ? 'cheia' : 'linha' })),
        jogadores: (Array.isArray(e.jogadores) ? e.jogadores : []).slice(0, LIMITE_JOGADORES).map((j) => limpar(j, 5)),
      })
      const [ganhadores, ...fatias] = await Promise.all([
        loja.ler(`gan:${sala}:${rodada}`),
        ...Array.from({ length: FATIAS }, (_, i) => loja.ler(`ent:${sala}:${i}`)),
      ])
      return json({ sala, link: `${endereco()}/jogar?s=${sala}`, entradas: Object.assign({}, ...fatias), ganhadores: ganhadores ?? [] })
    },

    async entrar(b) {
      const nome = limpar(b.nome, 24)
      if (!salaOk(b.sala)) return erro('Sala inválida')
      if (!nome) return erro('Escreva seu nome')
      const est = await lerEstado(b.sala)
      if (!est) return erro('O organizador ainda não abriu esta sala. Tente de novo em instantes.', 404)
      if (!est.aberta) return erro('O sorteio já começou. Peça ao organizador para reabrir as entradas.', 409)
      if (est.jogadores.length >= LIMITE_JOGADORES) return erro('A sala está cheia.', 409)
      const codigo = novoCodigo(chave, b.sala)
      await registrar(b.sala, codigo, nome)
      return json({ codigo })
    },

    // O jogador repete até aparecer na lista publicada pelo organizador.
    async presenca(b) {
      const codigo = salaOk(b.sala) && validarCodigo(chave, b.sala, b.codigo)
      if (!codigo) return erro('Cartela inválida')
      await registrar(b.sala, codigo, limpar(b.nome, 24) || 'Sem nome')
      return json({ ok: true })
    },

    async gritar(b) {
      const codigo = salaOk(b.sala) && validarCodigo(chave, b.sala, b.codigo)
      if (!codigo) return erro('Cartela inválida')
      const est = await lerEstado(b.sala)
      if (!est) return erro('Sala fora do ar', 404)
      const falta = faltam(cartela(b.sala, codigo, est.rodada), est.sorteadas, est.modo)
      if (falta > 0) return json({ bingo: false, falta })
      const k = `gan:${b.sala}:${est.rodada}`
      const lista = (await loja.ler(k)) ?? []
      if (!lista.some((g) => g.codigo === codigo && g.modo === est.modo)) {
        await loja.gravar(k, [...lista, { codigo, nome: limpar(b.nome, 24), modo: est.modo, bolas: est.sorteadas.length }])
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
          const est = await lerEstado(sala)
          // 1 s de cache na borda da Vercel: muitos celulares viram uma chamada por segundo.
          return est ? json(est, 200, 'public, max-age=0, s-maxage=1') : erro('Sala não encontrada', 404)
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
