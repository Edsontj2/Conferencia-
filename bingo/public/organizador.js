import { $, api, coluna, desenhar, el } from './comum.js'

const MODOS = { linha: 'linha', cheia: 'cartela cheia' }
// getRandomValues, e não randomUUID: funciona também em http pela rede local.
const segredo = () => Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => b.toString(16).padStart(2, '0')).join('')
const novo = () => ({
  segredo: segredo(), sala: null, titulo: 'Bingo', rodada: 1, modo: 'linha',
  aberta: true, sorteadas: [], ganhadores: [], jogadores: {},
})
let j = novo()
try { j = JSON.parse(localStorage.getItem('bingo-org')) ?? j } catch {}
const salvar = () => localStorage.setItem('bingo-org', JSON.stringify(j))
salvar()

function mostrar() {
  if (document.activeElement !== $('titulo')) $('titulo').value = j.titulo
  $('rodada').textContent = `Rodada ${j.rodada}`
  $('modo').value = j.modo
  $('aberta').checked = j.aberta
  const ult = j.sorteadas.at(-1)
  $('bola').className = 'bola' + (ult ? ` c${coluna(ult)}` : '')
  $('bola').replaceChildren(...(ult ? [el('small', '', 'BINGO'[coluna(ult)]), el('span', '', ult)] : ['–']))
  $('conta').textContent = j.sorteadas.length ? `${j.sorteadas.length} de 75 bolas. Anteriores:` : 'Nenhuma bola sorteada ainda.'
  $('ultimas').replaceChildren(...j.sorteadas.slice(-6, -1).reverse().map((n) => el('div', `bola c${coluna(n)}`, n)))
  $('sortear').disabled = j.sorteadas.length >= 75
  const saiu = new Set(j.sorteadas)
  $('painel').replaceChildren(...[...'BINGO'].flatMap((l, c) => [el('div', `cab c${c}`, l),
    ...Array.from({ length: 15 }, (_, i) => { const n = c * 15 + i + 1; return el('div', `c${c}${saiu.has(n) ? ' saiu' : ''}`, n) })]))
  const lista = Object.entries(j.jogadores)
  $('total').textContent = lista.length
  $('jogadores').replaceChildren(...lista.map(([codigo, nome]) => item(codigo, nome, codigo)))
  $('secGanhou').hidden = !j.ganhadores.length
  $('ganhadores').replaceChildren(...j.ganhadores.map((g) => item(g.codigo, g.nome, `${MODOS[g.modo]}, ${g.bolas} bolas`)))
}
function item(codigo, nome, detalhe) {
  const b = el('button')
  b.append(el('span', '', nome), el('span', 'nota', detalhe))
  b.onclick = () => conferir(codigo)
  const li = el('li'); li.append(b); return li
}
async function conferir(codigo) {
  $('erroCod').textContent = ''
  try {
    const r = await api(new URLSearchParams({ ver: 'cartela', sala: j.sala, codigo, rodada: j.rodada }))
    const g = j.ganhadores.filter((x) => x.codigo === r.codigo)
    $('verNome').textContent = j.jogadores[r.codigo] ?? 'Cartela sem nome'
    $('verInfo').textContent = `${r.codigo}. ` + (g.length ? `Bingo confirmado: ${g.map((x) => MODOS[x.modo]).join(' e ')}.` : 'Ainda não fez bingo nesta rodada.')
    desenhar($('verGrade'), r.nums, (n) => j.sorteadas.includes(n))
    if (!$('ver').open) $('ver').showModal()
  } catch (e) { $('erroCod').textContent = e.message }
}

// Uma publicação por vez; se algo mudou no meio, publica de novo em seguida.
let enviando = false, pendente = false
async function publicar() {
  if (enviando) { pendente = true; return }
  enviando = true
  const rodada = j.rodada
  try {
    const r = await api({ acao: 'publicar', segredo: j.segredo, estado: {
      ...j, segredo: undefined, sala: undefined,
      ganhadores: j.ganhadores.map((g) => ({ id: g.codigo.slice(0, 5), nome: g.nome, modo: g.modo })),
      jogadores: Object.keys(j.jogadores).map((c) => c.slice(0, 5)),
    } })
    $('rede').textContent = ''
    let mudou = !j.sala
    j.sala = r.sala
    link(r.link)
    for (const [c, nome] of Object.entries(r.entradas)) if (!j.jogadores[c]) { j.jogadores[c] = nome; mudou = true }
    if (rodada === j.rodada) for (const g of r.ganhadores) {
      if (j.ganhadores.some((x) => x.codigo === g.codigo && x.modo === g.modo)) continue
      g.nome = j.jogadores[g.codigo] ?? g.nome
      j.ganhadores.push(g); mudou = true
      automatico(0)
      falar(`Bingo! ${g.nome}`)
      conferir(g.codigo)
    }
    if (mudou) { salvar(); mostrar(); pendente = true }
  } catch { $('rede').textContent = 'Sem conexão com o servidor. Tentando de novo…' }
  enviando = false
  if (pendente) { pendente = false; publicar() }
}
function link(u) {
  if ($('link').href === u) return
  $('link').href = u; $('link').textContent = u.replace(/^https?:\/\//, '')
  $('qr').src = $('qr2').src = `/api/bingo?ver=qr&sala=${j.sala}&u=${encodeURIComponent(u)}`
}
const mudar = () => { salvar(); mostrar(); publicar() }

function falar(t) {
  if (!$('voz').checked || !window.speechSynthesis) return
  const f = new SpeechSynthesisUtterance(t); f.lang = 'pt-BR'; speechSynthesis.speak(f)
}
function aleatorio(n) {
  const teto = Math.floor(2 ** 32 / n) * n, v = new Uint32Array(1)
  do crypto.getRandomValues(v); while (v[0] >= teto)
  return v[0] % n
}
function sortear() {
  const resto = Array.from({ length: 75 }, (_, i) => i + 1).filter((n) => !j.sorteadas.includes(n))
  if (!resto.length) return automatico(0)
  if (!j.sorteadas.length) j.aberta = false // quem entra depois da 1ª bola precisa de liberação
  const n = resto[aleatorio(resto.length)]
  j.sorteadas.push(n)
  falar(`${'BINGO'[coluna(n)]}, ${n}`)
  mudar()
}
let relogio
function automatico(s) {
  clearInterval(relogio); $('auto').value = s
  if (s > 0) relogio = setInterval(sortear, s * 1000)
}

$('sortear').onclick = sortear
$('auto').onchange = (e) => automatico(+e.target.value)
$('modo').onchange = (e) => { j.modo = e.target.value; mudar() }
$('aberta').onchange = (e) => { j.aberta = e.target.checked; mudar() }
$('titulo').onchange = (e) => { j.titulo = e.target.value.trim() || 'Bingo'; mudar() }
$('nova').onclick = () => {
  if (j.sorteadas.length && !confirm('Começar outra rodada? As bolas são zeradas e todos recebem uma cartela nova.')) return
  automatico(0)
  Object.assign(j, { rodada: j.rodada + 1, sorteadas: [], ganhadores: [], aberta: true, modo: 'linha' }); mudar()
}
$('ampliar').onclick = () => $('qrGrande').showModal()
// No celular abre o menu de compartilhar (WhatsApp etc.); no computador copia.
const compartilha = !!navigator.share && matchMedia('(pointer: coarse)').matches
if (compartilha) $('copiar').textContent = 'Compartilhar link'
$('copiar').onclick = async () => {
  if (compartilha) return navigator.share({ title: j.titulo, text: 'Pegue sua cartela de bingo:', url: $('link').href }).catch(() => {})
  try { await navigator.clipboard.writeText($('link').href); $('copiar').textContent = 'Link copiado' } catch { $('copiar').textContent = 'Copie o link acima' }
  setTimeout(() => { $('copiar').textContent = 'Copiar link' }, 2000)
}
$('conferir').onsubmit = (e) => { e.preventDefault(); if ($('cod').value.trim()) conferir($('cod').value) }
document.querySelectorAll('.fechar').forEach((b) => { b.onclick = () => b.closest('dialog').close() })

mostrar(); publicar()
setInterval(publicar, 3000)
