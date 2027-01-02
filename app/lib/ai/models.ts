/** Defaults for current provider models. Override them when a provider retires one. */
export const GROQ_MODEL = process.env.GROQ_MODEL || 'openai/gpt-oss-120b';
export const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';

/** A provider that hangs must leave time for the next one. The libraries would otherwise wait up to 10 minutes. */
export const AI_CLIENT = { timeout: 40_000, maxRetries: 1 };
