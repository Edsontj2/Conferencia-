import { $, api, coluna, desenhar, el } from './comum.js'

const sala = (new URLSearchParams(location.search).get('s') ?? '').toUpperCase()
const guarda = `bingo-${sala}`
let eu = null, est = null, nums = null, rodadaCartela = 0, ganhei = null
try { eu = JSON.parse(localStorage.getItem(guarda)) } catch {}
const salvar = () => localStorage.setItem(guarda, JSON.stringify(eu))

const saiu = () => new Set(est?.sorteadas ?? [])
const marcada = (n) => (eu.auto ? saiu().has(n) : eu.marcas.includes(n))

function mostrar() {
  if (est) $('titulo').textContent = est.titulo
  $('entrada').hidden = !!eu; $('jogo').hidden = !eu
  if (!eu || !est || !nums) return
  const ult = est.sorteadas.at(-1)
  $('bola').className = 'bola' + (ult ? ` c${coluna(ult)}` : '')
  $('bola').replaceChildren(...(ult ? [el('small', '', 'BINGO'[coluna(ult)]), el('span', '', ult)] : ['–']))
  $('info').textContent = `Rodada ${est.rodada}, vale ${est.modo === 'cheia' ? 'cartela cheia' : 'linha, coluna ou diagonal'}. ${ult ? est.sorteadas.length + ' bolas.' : 'Aguardando a primeira bola.'}`
  $('ant').replaceChildren(...est.sorteadas.slice(-6, -1).reverse().map((n) => el('div', `bola c${coluna(n)}`, n)))
  desenhar($('grade'), nums, marcada, eu.auto ? null : (n) => {
    eu.marcas = eu.marcas.includes(n) ? eu.marcas.filter((x) => x !== n) : [...eu.marcas, n]
    salvar(); mostrar()
  })
  $('bingo').className = pronto() && ganhei !== est.modo ? 'forte pronto' : 'forte'
  $('codigo').textContent = `${eu.nome}, cartela ${eu.codigo}`
  $('venceu').textContent = est.ganhadores.length ? 'Já ganharam: ' + est.ganhadores.map((g) => `${g.nome} (${g.modo === 'cheia' ? 'cheia' : 'linha'})`).join(', ') : ''
}
// Só para destacar o botão; quem confirma o bingo é o servidor.
function pronto() {
  const ok = nums.map((n) => !n || marcada(n)), c = [0, 1, 2, 3, 4]
  if (est.modo === 'cheia') return ok.every(Boolean)
  return c.some((i) => c.every((k) => ok[i * 5 + k]) || c.every((k) => ok[k * 5 + i])) || c.every((i) => ok[i * 6]) || c.every((i) => ok[4 + i * 4])
}

async function gritar() {
  const { rodada, modo } = est
  const r = await api({ acao: 'gritar', sala, codigo: eu.codigo, nome: eu.nome })
  if (rodada !== est.rodada || modo !== est.modo) return
  if (r.bingo) { ganhei = modo; $('aviso').textContent = `Bingo confirmado! Parabéns, ${eu.nome}!` }
  else $('aviso').textContent = r.falta === 1 ? 'Ainda não: falta 1 número.' : `Ainda não: faltam ${r.falta} números.`
}

let ultimaPresenca = 0
async function atualizar() {
  try {
    const novo = await api(new URLSearchParams({ ver: 'estado', sala }))
    if (est && novo.modo !== est.modo) { ganhei = null; $('aviso').textContent = '' }
    est = novo
    if ($('aviso').dataset.rede) { $('aviso').textContent = ''; delete $('aviso').dataset.rede }
    if (eu) {
      if (rodadaCartela !== est.rodada) {
        const rodada = est.rodada
        const c = await api(new URLSearchParams({ ver: 'cartela', sala, codigo: eu.codigo, rodada }))
        if (eu.rodada !== rodada) { eu.rodada = rodada; eu.marcas = []; salvar() }
        nums = c.nums; rodadaCartela = rodada; ganhei = null; $('aviso').textContent = ''
      }
      const id = eu.codigo.slice(0, 5)
      if (!est.jogadores.includes(id) && Date.now() - ultimaPresenca > 5000) {
        ultimaPresenca = Date.now()
        await api({ acao: 'presenca', sala, codigo: eu.codigo, nome: eu.nome })
      }
      // Repete o aviso até o organizador registrar o ganhador.
      if (est.ganhadores.some((g) => g.id === id && g.modo === est.modo)) {
        if (ganhei !== est.modo) { ganhei = est.modo; $('aviso').textContent = `Bingo confirmado! Parabéns, ${eu.nome}!` }
      } else if (ganhei === est.modo) await gritar()
    }
    mostrar()
  } catch (e) {
    const m = e.status === 404 ? 'O organizador ainda não abriu a sala ou saiu. Aguardando…' : 'Sem conexão. Tentando de novo…'
    if (eu) { $('aviso').textContent = m; $('aviso').dataset.rede = 1 }
  }
}

$('entrada').onsubmit = async (e) => {
  e.preventDefault()
  const nome = $('nome').value.trim(), botao = e.target.querySelector('button')
  botao.disabled = true; $('erro').textContent = ''
  try {
    const { codigo } = await api({ acao: 'entrar', sala, nome })
    eu = { codigo, nome, auto: true, marcas: [], rodada: 0 }
    ultimaPresenca = Date.now(); salvar(); await atualizar()
  } catch (x) { $('erro').textContent = x.message }
  botao.disabled = false
}
$('bingo').onclick = async () => {
  if (!est) return
  $('bingo').disabled = true
  try { await gritar(); mostrar() } catch (e) { $('aviso').textContent = e.message }
  $('bingo').disabled = false
}
$('auto').onchange = (e) => {
  eu.auto = e.target.checked
  if (!eu.auto) eu.marcas = nums.filter((n) => saiu().has(n))
  salvar(); mostrar()
}

if (!/^[2-9A-Z]{8}$/.test(sala)) {
  $('titulo').textContent = 'Leia o QR Code do organizador para pegar sua cartela.'
} else {
  if (eu) $('auto').checked = eu.auto
  else $('auto').checked = true
  mostrar()
  const ciclo = async () => { if (!document.hidden) await atualizar(); setTimeout(ciclo, 2000) }
  ciclo()
}
