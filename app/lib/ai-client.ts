import Groq from "groq-sdk";
import { GoogleGenerativeAI } from "@google/generative-ai";
import OpenAI from "openai";
import { AI_CLIENT, GEMINI_MODEL, GROQ_MODEL } from "./ai/models";
import { errorMessage, httpStatus } from "./errors";

// --- PROVIDERS ---

// 1. GROQ
/** Every configured Groq key, without duplicates. */
function groqKeys(): string[] {
    const { GROQ_API_KEY, GROQ_API_KEY_1, GROQ_API_KEY_2 } = process.env;
    return [...new Set([GROQ_API_KEY, GROQ_API_KEY_1, GROQ_API_KEY_2].map((key) => key?.trim() || "").filter(Boolean))];
}

type Options = {
    /** Refuse an answer that was cut off at the length limit. Needed when the answer is a whole file. */
    complete?: boolean;
};

const cutOff = (provider: string) => new Error(`${provider} answer was cut off`);

async function callGroq(prompt: string, { complete }: Options) {
    let lastError: unknown;
    for (const apiKey of groqKeys()) {
        try {
            const completion = await new Groq({ apiKey, ...AI_CLIENT }).chat.completions.create({
                messages: [{ role: "user", content: prompt }],
                model: GROQ_MODEL,
            });
            const choice = completion.choices[0];
            if (complete && choice?.finish_reason === "length") throw cutOff("Groq");
            if (!choice?.message?.content) throw new Error("Empty Groq response");
            return choice.message.content;
        } catch (error: unknown) {
            console.error("Groq API Error:", errorMessage(error));
            lastError = error;
            // Another key helps only when this one is used up or invalid.
            if (httpStatus(error) !== 429 && httpStatus(error) !== 401) break;
        }
    }
    throw lastError;
}

// 2. GEMINI
async function callGemini(prompt: string, { complete }: Options) {
    if (!process.env.GEMINI_API_KEY) {
        throw new Error("Gemini API key missing");
    }

    const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
    const model = genAI.getGenerativeModel({
        model: GEMINI_MODEL,
    }, { timeout: AI_CLIENT.timeout });

    const result = await model.generateContent(prompt);
    const response = await result.response;
    const text = response.text();
    if (complete && response.candidates?.[0]?.finishReason === "MAX_TOKENS") throw cutOff("Gemini");

    if (!text) throw new Error("Empty Gemini response");
    return text;
}

// 3. OPENAI
async function callOpenAI(prompt: string, apiKey: string, { complete }: Options) {
    const client = new OpenAI({ apiKey, ...AI_CLIENT });

    const res = await client.chat.completions.create({
        model: "gpt-4o-mini",
        messages: [{ role: "user", content: prompt }],
        temperature: 0.4,
    });

    if (complete && res.choices[0].finish_reason === "length") throw cutOff("OpenAI");
    const content = res.choices[0].message.content;
    if (!content) throw new Error("Empty OpenAI response");
    return content;
}

// --- ROUTER ---

// Gemini cooldown (in-memory, per instance)
let geminiDisabledUntil = 0;

function isQuotaError(err: unknown) {
    const msg = errorMessage(err, "").toLowerCase();
    const code = err && typeof err === "object" && "code" in err ? err.code : undefined;
    return (
        httpStatus(err) === 429 ||
        code === "rate_limit_exceeded" ||
        msg.includes("quota") ||
        // Not just "rate": Gemini errors contain "generateContent".
        /\brate[ _-]?limit/.test(msg)
    );
}

export async function runAI(prompt: string, options: Options = {}): Promise<string> {
    let groqError: unknown = null;
    let geminiError: unknown = null;
    let openAIError: unknown = null;

    const now = Date.now();

    // 1️⃣ GROQ — FREE & FAST (PRIMARY)
    if (groqKeys().length > 0) {
        try {
            return await callGroq(prompt, options);
        } catch (err: unknown) {
            groqError = err;
            console.warn("⚠️ Groq failed:", errorMessage(err));
        }
    }

    // 2️⃣ GEMINI — FREE BUT FRAGILE
    if (
        process.env.ENABLE_GEMINI === "true" &&
        process.env.GEMINI_API_KEY &&
        now > geminiDisabledUntil
    ) {
        try {
            return await callGemini(prompt, options);
        } catch (err: unknown) {
            geminiError = err;

            if (isQuotaError(err)) {
                // ⛔ Disable Gemini for 24h
                geminiDisabledUntil = now + 24 * 60 * 60 * 1000;
                console.warn("🚫 Gemini quota hit. Disabled for 24h.");
            } else {
                console.warn("⚠️ Gemini failed:", errorMessage(err));
            }
        }
    }

    // 3️⃣ OPENAI — PAID / EMERGENCY
    const openaiKeys = process.env.OPENAI_KEYS?.split(",") || [];

    for (const rawKey of openaiKeys) {
        const key = rawKey.trim();
        if (!key) continue;

        try {
            return await callOpenAI(prompt, key, options);
        } catch (err: unknown) {
            openAIError = err;
            console.error("❌ OpenAI key failed:", errorMessage(err));

            // Rotate ONLY on quota errors
            if (!isQuotaError(err)) break;
        }
    }

    // 4️⃣ HARD FAIL
    throw new Error(
        [
            "AI analysis failed.",
            groqError ? `Groq: ${errorMessage(groqError)}` : "Groq: skipped",
            geminiError ? `Gemini: ${errorMessage(geminiError)}` : "Gemini: skipped",
            openAIError ? `OpenAI: ${errorMessage(openAIError)}` : "OpenAI: skipped",
        ].join(" | ")
    );
}
