/**
 * Desenha a escala como imagem PNG no formato da folha usada na empresa:
 * faixa amarela com o título e tabela SEQ | CARRO | HORA | LINHA | REND. | JORNADA | MOTORISTA | COBRADOR.
 */
export interface ImageRow { seq: string; bus: string; start: string; line: string; end: string; hours: string; driver: string; conductor: string; mark?: 'pinned' | 'vacancy' }
export interface ImageSheet { title: string; subtitle?: string; rows: ImageRow[] }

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
  return y;
}

/** Uma ou várias folhas empilhadas numa única imagem. */
export async function renderSheetsPng(sheets: ImageSheet[], footer?: string): Promise<Blob> {
  const height = sheets.reduce((t, s) => t + HEAD_H + COLHEAD_H + Math.max(1, s.rows.length) * ROW_H + 28, 0) + PAD * 2 + (footer ? 20 : 0);
  const scale = 2;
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
