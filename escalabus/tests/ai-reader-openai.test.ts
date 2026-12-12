import { afterEach, describe, expect, it, vi } from 'vitest';

const calls: unknown[] = [];
vi.mock('openai', () => {
  class APIError extends Error { status?: number }
  class OpenAI {
    static APIError = APIError; static APIConnectionTimeoutError = class extends APIError {}; static AuthenticationError = class extends APIError {};
    static RateLimitError = class extends APIError {}; static NotFoundError = class extends APIError {};
    chat = { completions: { create: async (req: unknown) => {
      calls.push(req);
      return { choices: [{ finish_reason: 'stop', message: { refusal: null, content: JSON.stringify({ title: 'Escala de Natal', date: '2026-12-24', rows: [
        { seq: '1', bus: '541664', start: '5:15', line: '0.783', end: '12h48', driver: 'edson texeira', conductor: 'vinicius alves' },
        { seq: '', bus: '', start: '', line: '', end: '', driver: '', conductor: '' },
      ] }) } }] };
    } } };
  }
  return { default: OpenAI };
});

describe('leitura da foto pela OpenAI (sem chave da Anthropic)', () => {
  afterEach(() => { delete process.env.OPENAI_API_KEY; calls.length = 0; });
  it('manda a foto com formato estrito e devolve as linhas arrumadas', async () => {
    delete process.env.ANTHROPIC_API_KEY;
    process.env.OPENAI_API_KEY = 'sk-teste';
    const { readScheduleFile, aiEnabled } = await import('../server/ai-reader');
    expect(aiEnabled()).toBe(true);
    const r = await readScheduleFile('image/jpeg', 'QUJD', { openaiModel: 'gpt-teste' });
    expect(r.title).toBe('Escala de Natal');
    expect(r.date).toBe('2026-12-24');
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]).toMatchObject({ bus: '541664', start: '05:15', line: '0.783', end: '12:48', driverName: 'EDSON TEXEIRA', conductorName: 'VINICIUS ALVES' });
    const req = calls[0] as { model: string; response_format: { type: string; json_schema: { strict: boolean } }; messages: { content: { type: string; image_url?: { url: string } }[] }[] };
    expect(req.model).toBe('gpt-teste');
    expect(req.response_format.type).toBe('json_schema');
    expect(req.response_format.json_schema.strict).toBe(true);
    expect(req.messages[0].content[0].image_url?.url).toBe('data:image/jpeg;base64,QUJD');
  });
});
