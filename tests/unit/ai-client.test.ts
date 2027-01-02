import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { runAI } from '@/app/lib/ai-client';

const state = vi.hoisted(() => ({ groq: [] as string[], gemini: 0, usedUp: [] as string[], reason: 'stop', geminiError: '' }));
vi.mock('groq-sdk', () => ({
    default: class {
        constructor(private options: { apiKey: string }) {}
        chat = { completions: { create: async () => {
            state.groq.push(this.options.apiKey);
            if (state.usedUp.includes(this.options.apiKey)) throw Object.assign(new Error('used up'), { status: 429 });
            return { choices: [{ finish_reason: state.reason, message: { content: 'groq' } }] };
        } } };
    },
}));
vi.mock('@google/generative-ai', () => ({
    GoogleGenerativeAI: class {
        getGenerativeModel = () => ({ generateContent: async () => {
            state.gemini++;
            if (state.geminiError) throw new Error(state.geminiError);
            return { response: { text: () => 'gemini', candidates: [{ finishReason: 'STOP' }] } };
        } });
    },
}));

beforeEach(() => {
    Object.assign(state, { groq: [], gemini: 0, usedUp: [], reason: 'stop', geminiError: '' });
    for (const name of ['GROQ_API_KEY', 'GROQ_API_KEY_1', 'GROQ_API_KEY_2', 'GEMINI_API_KEY', 'OPENAI_API_KEY']) vi.stubEnv(name, '');
    for (const method of ['error', 'warn', 'log'] as const) vi.spyOn(console, method).mockImplementation(() => undefined);
});
afterEach(() => vi.unstubAllEnvs());

it('tries every Groq key', async () => {
    vi.stubEnv('GROQ_API_KEY_1', 'one');
    vi.stubEnv('GROQ_API_KEY_2', 'two');
    state.usedUp = ['one'];
    expect(await runAI('x')).toBe('groq');
    expect(state.groq).toEqual(['one', 'two']);
});
it('refuses a cut off answer only when the whole answer is needed', async () => {
    vi.stubEnv('GROQ_API_KEY', 'one');
    state.reason = 'length';
    expect(await runAI('x')).toBe('groq');
    await expect(runAI('x', { complete: true })).rejects.toThrow();
});
it('an ordinary Gemini error does not switch Gemini off', async () => {
    vi.stubEnv('GEMINI_API_KEY', 'g');
    vi.stubEnv('ENABLE_GEMINI', 'true');
    state.geminiError = 'Error fetching from models/x:generateContent: bad gateway';
    await expect(runAI('x')).rejects.toThrow();
    state.geminiError = '';
    expect(await runAI('x')).toBe('gemini');
});
