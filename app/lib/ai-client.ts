import Groq from "groq-sdk";
import { GoogleGenerativeAI } from "@google/generative-ai";
import OpenAI from "openai";
import { GEMINI_MODEL, GROQ_MODEL } from "./ai/models";
import { errorMessage, httpStatus } from "./errors";

// --- PROVIDERS ---

// 1. GROQ
let groqInstance: Groq | null = null;

function getGroqClient() {
    if (groqInstance) return groqInstance;

    const apiKey = process.env.GROQ_API_KEY;
    if (!apiKey) {
        throw new Error("GROQ_API_KEY is missing. Please provide it in your environment variables.");
    }

    groqInstance = new Groq({ apiKey });
    return groqInstance;
}

async function callGroq(prompt: string) {
    try {
        const groq = getGroqClient();
        const completion = await groq.chat.completions.create({
            messages: [{ role: "user", content: prompt }],
            model: GROQ_MODEL,
        });
        const content = completion.choices[0]?.message?.content;
        if (!content) throw new Error("Empty Groq response");
        return content;
    } catch (error: unknown) {
        console.error("Groq API Error:", error);
        throw new Error("Failed to fetch AI response from Groq");
    }
}

// 2. GEMINI
async function callGemini(prompt: string) {
    if (!process.env.GEMINI_API_KEY) {
        throw new Error("Gemini API key missing");
    }

    const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
    const model = genAI.getGenerativeModel({
        model: GEMINI_MODEL,
    });

    const result = await model.generateContent(prompt);
    const response = await result.response;
    const text = response.text();

    if (!text) throw new Error("Empty Gemini response");
    return text;
}

// 3. OPENAI
async function callOpenAI(prompt: string, apiKey: string) {
    const client = new OpenAI({ apiKey });

    const res = await client.chat.completions.create({
        model: "gpt-4o-mini",
        messages: [{ role: "user", content: prompt }],
        temperature: 0.4,
    });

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
        msg.includes("rate")
    );
}

export async function runAI(prompt: string): Promise<string> {
    let groqError: unknown = null;
    let geminiError: unknown = null;
    let openAIError: unknown = null;

    const now = Date.now();

    // 1️⃣ GROQ — FREE & FAST (PRIMARY)
    if (process.env.GROQ_API_KEY) {
        try {
            return await callGroq(prompt);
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
            return await callGemini(prompt);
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
            return await callOpenAI(prompt, key);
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
