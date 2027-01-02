import Groq from "groq-sdk";
import { AI_CLIENT, GROQ_MODEL } from "./models";
import { errorMessage, httpStatus } from "../errors";

const keys = [
    process.env.GROQ_API_KEY_1,
    process.env.GROQ_API_KEY_2,
    process.env.GROQ_API_KEY,
].filter(Boolean) as string[];

if (keys.length === 0) {
    console.warn("⚠️ No Groq API keys found in environment variables.");
}

let currentKeyIndex = 0;

export const getGroqClient = () => {
    const apiKey = keys[currentKeyIndex];
    if (!apiKey) {
        throw new Error("No Groq API keys available.");
    }
    return new Groq({ apiKey, ...AI_CLIENT });
};

export const rotateKey = () => {
    currentKeyIndex = (currentKeyIndex + 1) % keys.length;
    console.log(`🔄 Rotating Groq API Key to index ${currentKeyIndex}`);
};

export async function callGroqWithRetry(prompt: string, model = GROQ_MODEL) {
    let attempts = 0;
    const maxAttempts = keys.length * 2; // Try each key twice max

    while (attempts < maxAttempts) {
        try {
            const groq = getGroqClient();
            const completion = await groq.chat.completions.create({
                messages: [{ role: "user", content: prompt }],
                model: model,
            });
            const content = completion.choices[0]?.message?.content;
            if (!content) throw new Error("Empty Groq response");
            return content;
        } catch (error: unknown) {
            console.error(`❌ Groq Error (Key Index ${currentKeyIndex}):`, errorMessage(error));

            // If rate limited or auth error, rotate key
            if (httpStatus(error) === 429 || httpStatus(error) === 401) {
                rotateKey();
                attempts++;
                continue;
            }

            throw error; // Rethrow other errors
        }
    }

    throw new Error("All Groq API keys exhausted or failed.");
}
