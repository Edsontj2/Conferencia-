import Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { z } from 'zod';
import { emptyRow, normTime, type ExtraRow } from '../shared/extras.js';
import { HttpError } from './schedules.js';

/**
 * Leitura automática de uma escala em foto ou PDF (IA com visão).
 * Usa o Claude se houver ANTHROPIC_API_KEY; senão, a OpenAI com a OPENAI_API_KEY (a mesma do assistente).
 */
export const aiEnabled = () => Boolean(process.env.ANTHROPIC_API_KEY || process.env.OPENAI_API_KEY);
const OPENAI_VISION_DEFAULT = 'gpt-5.4-mini';

const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'] as const;
export const aiReadable = (mime: string) => mime === 'application/pdf' || (IMAGE_TYPES as readonly string[]).includes(mime);

const Result = z.object({
  title: z.string().describe('Título escrito no topo da escala, sem a data. Ex.: "ESCALA DE ELEIÇÃO". Vazio se não houver.'),
  date: z.string().describe('Data da escala no formato AAAA-MM-DD, ou vazio se não estiver escrita.'),
  rows: z.array(z.object({
    seq: z.string().describe('Número da coluna SEQ'),
    bus: z.string().describe('Número do carro/ônibus'),
    start: z.string().describe('HORA de início, HH:MM'),
    line: z.string().describe('LINHA exatamente como escrita, ex.: 0.783 ou 141.6'),
    end: z.string().describe('REND. (rendição), HH:MM'),
    driver: z.string().describe('Nome na coluna MOTORISTA'),
    conductor: z.string().describe('Nome na coluna COBRADOR'),
  })),
});

const PROMPT = `Esta é a foto (ou PDF) de uma escala de motoristas e cobradores de ônibus.
Transcreva TODAS as linhas da tabela, de cima para baixo, na ordem em que aparecem (não reordene).
Colunas usuais: SEQ, CARRO, HORA, LINHA, REND., JORNADA (ignore), MOTORISTA, COBRADOR.
Copie números e nomes exatamente como escritos, em maiúsculas. Não invente: se uma célula estiver vazia ou ilegível, deixe vazia.
Horários no formato HH:MM.`;

type Read = z.infer<typeof Result>;
const tidy = (out: Read): { title: string; date: string; rows: ExtraRow[] } => ({
  title: out.title.trim(),
  date: /^\d{4}-\d{2}-\d{2}$/.test(out.date.trim()) ? out.date.trim() : '',
  rows: out.rows.map((r) => ({
    ...emptyRow(), seq: r.seq.trim(), bus: r.bus.trim(), start: normTime(r.start), line: r.line.trim(), end: normTime(r.end),
    driverName: r.driver.trim().toUpperCase(), conductorName: r.conductor.trim().toUpperCase(),
  })).filter((r) => r.driverName || r.conductorName || r.bus),
});

/** Mesmo formato de resposta, em JSON Schema estrito (OpenAI). */
const RESULT_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['title', 'date', 'rows'],
  properties: {
    title: { type: 'string', description: 'Título no topo da escala, sem a data. Vazio se não houver.' },
    date: { type: 'string', description: 'Data da escala AAAA-MM-DD, ou vazio.' },
    rows: {
      type: 'array', items: {
        type: 'object', additionalProperties: false, required: ['seq', 'bus', 'start', 'line', 'end', 'driver', 'conductor'],
        properties: {
          seq: { type: 'string' }, bus: { type: 'string' }, start: { type: 'string', description: 'HH:MM' }, line: { type: 'string' },
          end: { type: 'string', description: 'HH:MM' }, driver: { type: 'string' }, conductor: { type: 'string' },
        },
      },
    },
  },
};

async function readWithOpenAI(mime: string, base64: string, model: string) {
  const client = new OpenAI({ timeout: process.env.VERCEL ? 55_000 : 110_000, maxRetries: 0 });
  const file: OpenAI.Chat.ChatCompletionContentPart = mime === 'application/pdf'
    ? { type: 'file', file: { filename: 'escala.pdf', file_data: `data:application/pdf;base64,${base64}` } }
    : { type: 'image_url', image_url: { url: `data:${mime};base64,${base64}`, detail: 'high' } };
  try {
    const r = await client.chat.completions.create({
      model,
      messages: [{ role: 'user', content: [file, { type: 'text', text: PROMPT }] }],
      response_format: { type: 'json_schema', json_schema: { name: 'escala', strict: true, schema: RESULT_SCHEMA } },
    });
    const m = r.choices[0]?.message;
    if (m?.refusal) throw new HttpError(422, 'Não foi possível ler este arquivo automaticamente. Digite ou cole a tabela.');
    if (r.choices[0]?.finish_reason === 'length') throw new HttpError(422, 'A leitura ficou incompleta. Tente uma foto mais nítida ou divida a tabela.');
    return tidy(Result.parse(JSON.parse(m?.content ?? '{}')));
  } catch (e) {
    if (e instanceof HttpError) throw e;
    if (e instanceof OpenAI.APIConnectionTimeoutError) throw new HttpError(504, 'A leitura demorou demais. Tente uma foto só da tabela, mais nítida.');
    if (e instanceof OpenAI.AuthenticationError) throw new HttpError(502, 'Chave OPENAI_API_KEY inválida.');
    if (e instanceof OpenAI.RateLimitError) throw new HttpError(503, 'Limite da OpenAI atingido. Tente de novo em alguns minutos.');
    if (e instanceof OpenAI.NotFoundError) throw new HttpError(502, `Modelo "${model}" não disponível na sua conta OpenAI. Troque em Configurações.`);
    if (e instanceof OpenAI.APIError) throw new HttpError(502, `Falha na leitura automática (${e.status ?? 'rede'}).`);
    if (e instanceof SyntaxError || e instanceof z.ZodError) throw new HttpError(422, 'A leitura veio em formato inesperado. Tente de novo.');
    throw e;
  }
}

export async function readScheduleFile(mime: string, base64: string, opts: { openaiModel?: string } = {}): Promise<{ title: string; date: string; rows: ExtraRow[] }> {
  if (!aiEnabled()) throw new HttpError(400, 'Leitura automática não configurada (falta a chave da IA no servidor). Digite ou cole a tabela.');
  if (!aiReadable(mime)) throw new HttpError(400, 'A leitura automática aceita fotos (JPG, PNG, WEBP) e PDF.');
  if (!process.env.ANTHROPIC_API_KEY) return readWithOpenAI(mime, base64, opts.openaiModel || OPENAI_VISION_DEFAULT);
  // a função da Vercel (plano gratuito) tem no máximo 60 s
  const client = new Anthropic({ timeout: 55_000, maxRetries: 0 });
  const file: Anthropic.Beta.BetaContentBlockParam = mime === 'application/pdf'
    ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: base64 } }
    : { type: 'image', source: { type: 'base64', media_type: mime as (typeof IMAGE_TYPES)[number], data: base64 } };
  let msg;
  try {
    msg = await client.beta.messages.parse({
      model: 'claude-opus-5-5',
      max_tokens: 16000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'low', format: betaZodOutputFormat(Result) },
      messages: [{ role: 'user', content: [file, { type: 'text', text: PROMPT }] }],
    });
  } catch (e) {
    if (e instanceof Anthropic.APIConnectionTimeoutError) throw new HttpError(504, 'A leitura demorou demais. Tente uma foto só da tabela, mais nítida, ou cole do Excel.');
    if (e instanceof Anthropic.AuthenticationError) throw new HttpError(502, 'Chave ANTHROPIC_API_KEY inválida.');
    if (e instanceof Anthropic.RateLimitError) throw new HttpError(503, 'Leitura automática ocupada. Tente de novo em alguns minutos.');
    if (e instanceof Anthropic.APIError) throw new HttpError(502, `Falha na leitura automática (${e.status ?? 'rede'}).`);
    throw e;
  }
  if (msg.stop_reason === 'refusal') throw new HttpError(422, 'Não foi possível ler este arquivo automaticamente. Digite ou cole a tabela.');
  if (msg.stop_reason === 'max_tokens' || !msg.parsed_output) throw new HttpError(422, 'A leitura ficou incompleta. Tente uma foto mais nítida ou divida a tabela.');
  return tidy(msg.parsed_output);
}
