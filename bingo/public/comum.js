export const $ = (id) => document.getElementById(id)
export const coluna = (n) => Math.floor((n - 1) / 15)
export const el = (tag, classe, texto) => {
  const e = document.createElement(tag)
  if (classe) e.className = classe
  if (texto != null) e.textContent = texto
  return e
}
export async function api(dados) {
  const r = await (dados instanceof URLSearchParams
    ? fetch('/api/bingo?' + dados)
    : fetch('/api/bingo', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(dados) }))
  const j = await r.json().catch(() => ({}))
  if (!r.ok) throw Object.assign(new Error(j.erro || 'O servidor não respondeu. Tente de novo.'), { status: r.status })
  return j
}
/** Desenha a cartela; `marcada(n)` diz se o número fica pintado. */
export function desenhar(grade, nums, marcada, aoTocar) {
  grade.replaceChildren(
    ...[...'BINGO'].map((l, c) => el('div', `cab c${c}`, l)),
    ...nums.map((n, i) => {
      if (!n) return el('div', 'num livre', 'LIVRE')
      const e = el(aoTocar ? 'button' : 'div', `num c${i % 5}${marcada(n) ? ' ok' : ''}`, n)
      if (aoTocar) { e.setAttribute('aria-pressed', marcada(n)); e.onclick = () => aoTocar(n) }
      return e
    }))
}
