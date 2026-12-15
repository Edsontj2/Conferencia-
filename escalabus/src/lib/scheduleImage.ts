/**
 * Desenha a escala como imagem PNG no formato da folha usada na empresa:
 * faixa amarela com o título e tabela SEQ | CARRO | HORA | LINHA | REND. | JORNADA | MOTORISTA | COBRADOR.
 */
export interface ImageRow { seq: string; bus: string; start: string; line: string; end: string; hours: string; driver: string; conductor: string; mark?: 'pinned' | 'vacancy' }
export interface ImageSheet { title: string; subtitle?: string; rows: ImageRow[]; /** Quem folga no dia (por função), abaixo da tabela. */ off?: { label: string; names: string[] }[] }

const COLS: { key: keyof ImageRow; label: string; w: number; align?: CanvasTextAlign }[] = [
  { key: 'seq', label: 'SEQ', w: 52, align: 'center' },
  { key: 'bus', label: 'CARRO', w: 96, align: 'center' },
  { key: 'start', label: 'HORA', w: 74, align: 'center' },
  { key: 'line', label: 'LINHA', w: 84, align: 'center' },
  { key: 'end', label: 'REND.', w: 74, align: 'center' },
  { key: 'hours', label: 'JORNADA', w: 84, align: 'center' },
  { key: 'driver', label: 'MOTORISTA', w: 270 },
  { key: 'conductor', label: 'COBRADOR', w: 270 },
];
const W = COLS.reduce((t, c) => t + c.w, 0);
const PAD = 24;
const ROW_H = 30;
const HEAD_H = 46;
const COLHEAD_H = 30;
const OFF_LINE = 19;
const OFF_FONT = '13px Arial, Helvetica, sans-serif';

/** Linhas de texto do quadro "Quem folga", quebradas na largura da folha. */
function offLines(ctx: CanvasRenderingContext2D, s: ImageSheet): { bold: string; text: string }[] {
  const out: { bold: string; text: string }[] = [];
  ctx.font = OFF_FONT;
  for (const g of s.off ?? []) {
    const head = `${g.label}: `;
    let cur = ''; let first = true;
    const room = () => W - 24 - (first ? ctx.measureText(head).width + 10 : 0);
    for (const n of g.names.length ? g.names : ['ninguém']) {
      const next = cur ? `${cur}, ${n}` : n;
      if (cur && ctx.measureText(next).width > room()) { out.push({ bold: first ? head : '', text: `${cur},` }); first = false; cur = n; } else cur = next;
    }
    out.push({ bold: first ? head : '', text: cur });
  }
  return out;
}
const offHeight = (ctx: CanvasRenderingContext2D, s: ImageSheet) => (s.off?.length ? 30 + offLines(ctx, s).length * OFF_LINE + 8 : 0);

function drawSheet(ctx: CanvasRenderingContext2D, s: ImageSheet, top: number): number {
  let y = top;
  ctx.fillStyle = '#f6c344';
  ctx.fillRect(PAD, y, W, HEAD_H);
  ctx.strokeStyle = '#1f2937'; ctx.lineWidth = 1.5; ctx.strokeRect(PAD, y, W, HEAD_H);
  ctx.fillStyle = '#111827'; ctx.font = 'bold 20px Arial, Helvetica, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(s.title, PAD + W / 2, y + (s.subtitle ? HEAD_H / 2 - 7 : HEAD_H / 2));
  if (s.subtitle) { ctx.font = '12px Arial, Helvetica, sans-serif'; ctx.fillText(s.subtitle, PAD + W / 2, y + HEAD_H / 2 + 12); }
  y += HEAD_H;
  // cabeçalho das colunas
  ctx.fillStyle = '#1f2937'; ctx.fillRect(PAD, y, W, COLHEAD_H);
  let x = PAD;
  ctx.font = 'bold 13px Arial, Helvetica, sans-serif'; ctx.fillStyle = '#ffffff';
  for (const c of COLS) { ctx.textAlign = 'center'; ctx.fillText(c.label, x + c.w / 2, y + COLHEAD_H / 2); x += c.w; }
  y += COLHEAD_H;
  s.rows.forEach((r, i) => {
    ctx.fillStyle = r.mark === 'vacancy' ? '#fee2e2' : r.mark === 'pinned' ? '#dcfce7' : i % 2 ? '#f3f4f6' : '#ffffff';
    ctx.fillRect(PAD, y, W, ROW_H);
    let cx = PAD;
    for (const c of COLS) {
      const v = String(r[c.key] ?? '');
      ctx.fillStyle = c.key === 'line' && v ? '#e7f0d9' : 'transparent';
      if (c.key === 'line' && v) ctx.fillRect(cx + 1, y + 1, c.w - 2, ROW_H - 2);
      ctx.fillStyle = '#111827';
      ctx.font = (c.key === 'driver' || c.key === 'conductor' ? 'bold ' : '') + '14px Arial, Helvetica, sans-serif';
      ctx.textAlign = c.align ?? 'left';
      const tx = c.align === 'center' ? cx + c.w / 2 : cx + 8;
      let text = v || (c.key === 'driver' || c.key === 'conductor' ? '— vaga —' : '');
      while (ctx.measureText(text).width > c.w - 12 && text.length > 3) text = text.slice(0, -2) + '…';
      if (!v && (c.key === 'driver' || c.key === 'conductor')) ctx.fillStyle = '#b91c1c';
      ctx.fillText(text, tx, y + ROW_H / 2 + 1);
      ctx.strokeStyle = '#9ca3af'; ctx.lineWidth = 1; ctx.strokeRect(cx, y, c.w, ROW_H);
      cx += c.w;
    }
    y += ROW_H;
  });
  ctx.strokeStyle = '#1f2937'; ctx.lineWidth = 1.5; ctx.strokeRect(PAD, top, W, y - top);
  if (s.off?.length) {
    const lines = offLines(ctx, s);
    const h = 30 + lines.length * OFF_LINE + 8;
    ctx.fillStyle = '#eef2ff'; ctx.fillRect(PAD, y, W, h);
    ctx.strokeStyle = '#1f2937'; ctx.lineWidth = 1.5; ctx.strokeRect(PAD, y, W, h);
    ctx.fillStyle = '#1e3a8a'; ctx.font = 'bold 14px Arial, Helvetica, sans-serif'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.fillText('QUEM FOLGA', PAD + 12, y + 16);
    let ly = y + 30 + OFF_LINE / 2;
    for (const l of lines) {
      let lx = PAD + 12;
      if (l.bold) { ctx.font = 'bold ' + OFF_FONT; ctx.fillStyle = '#111827'; ctx.fillText(l.bold, lx, ly); lx += ctx.measureText(l.bold).width + 10; }
      ctx.font = OFF_FONT; ctx.fillStyle = '#111827'; ctx.fillText(l.text, lx, ly);
      ly += OFF_LINE;
    }
    y += h;
  }
  return y;
}

/*
 * Limite de tamanho do desenho no navegador: o Safari do iPhone recusa canvas acima de ~16,7 milhões de pixels
 * (e de ~16 mil pixels de lado). A resolução se ajusta para caber; abaixo de MIN_SCALE o texto fica ruim.
 */
const MAX_AREA = 16_000_000;
const MAX_SIDE = 16_000;
const MIN_SCALE = 1;
function sheetsHeight(sheets: ImageSheet[], footer?: string) {
  const measure = document.createElement('canvas').getContext('2d')!;
  return sheets.reduce((t, s) => t + HEAD_H + COLHEAD_H + Math.max(1, s.rows.length) * ROW_H + offHeight(measure, s) + 28, 0) + PAD * 2 + (footer ? 20 : 0);
}
function imageScale(height: number) {
  const width = W + PAD * 2;
  return Math.min(2, Math.sqrt(MAX_AREA / (width * height)), MAX_SIDE / height, MAX_SIDE / width);
}
/** As folhas cabem numa imagem só com boa resolução? (senão, uma imagem por folha) */
export const fitsOneImage = (sheets: ImageSheet[], footer?: string) => imageScale(sheetsHeight(sheets, footer)) >= MIN_SCALE;

/**
 * Entrega várias imagens: no celular abre o compartilhar (salvar nas fotos, WhatsApp…) com todas de uma vez;
 * se não der, baixa uma por uma.
 */
export async function deliverImages(items: { blob: Blob; name: string }[]) {
  const files = items.map((x) => new File([x.blob], x.name, { type: 'image/png' }));
  const nav = navigator as Navigator & { canShare?: (d: { files: File[] }) => boolean };
  if (nav.share && nav.canShare?.({ files })) {
    try { await nav.share({ files }); return; } catch (e) { if ((e as Error).name === 'AbortError') return; }
  }
  for (const x of items) { downloadBlob(x.blob, x.name); await new Promise((r) => setTimeout(r, 400)); }
}

/** Uma ou várias folhas empilhadas numa única imagem. */
export async function renderSheetsPng(sheets: ImageSheet[], footer?: string): Promise<Blob> {
  const height = sheetsHeight(sheets, footer);
  const scale = imageScale(height);
  const canvas = document.createElement('canvas');
  canvas.width = (W + PAD * 2) * scale; canvas.height = height * scale;
  const ctx = canvas.getContext('2d')!;
  ctx.scale(scale, scale);
  ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, W + PAD * 2, height);
  let y = PAD;
  for (const s of sheets) y = drawSheet(ctx, s, y) + 28;
  if (footer) { ctx.fillStyle = '#6b7280'; ctx.font = '11px Arial, Helvetica, sans-serif'; ctx.textAlign = 'left'; ctx.fillText(footer, PAD, y - 6); }
  return new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('Não foi possível gerar a imagem.'))), 'image/png'));
}

export function downloadBlob(blob: Blob, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

const OFF_NOTE: Record<string, string> = { ferias: 'férias', ausencia: 'falta', sobra: 'sobra' };
/**
 * "Quem folga" de um dia para a imagem: todo motorista e cobrador ativo que não está na escala do dia,
 * com o motivo quando é férias, falta ou sobra (quem está escalado não aparece, mesmo que fosse o dia da folga do rodízio).
 */
export function offForImage(
  dayRows: { driverName: string; conductorName: string; driverId?: number | null; conductorId?: number | null }[],
  people: { id: number; name: string; role: string; active: boolean }[],
  off: { id: number; reason: string }[] = [],
): { label: string; names: string[] }[] {
  const ids = new Set<number>(); const names = new Set<string>();
  for (const r of dayRows) {
    for (const id of [r.driverId, r.conductorId]) if (id != null) ids.add(id);
    for (const n of [r.driverName, r.conductorName]) if (n) names.add(n.trim().toUpperCase());
  }
  const why = new Map(off.map((o) => [o.id, o.reason]));
  const group = (role: string, label: string) => ({
    label,
    names: people.filter((p) => p.active && p.role === role && !ids.has(p.id) && !names.has(p.name.trim().toUpperCase()))
      .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR', { sensitivity: 'base' }))
      .map((p) => (OFF_NOTE[why.get(p.id) ?? ''] ? `${p.name} (${OFF_NOTE[why.get(p.id)!]})` : p.name)),
  });
  return [group('motorista', 'MOTORISTAS'), group('cobrador', 'COBRADORES')];
}
