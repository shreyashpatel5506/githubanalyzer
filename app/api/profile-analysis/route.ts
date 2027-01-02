import { NextResponse } from "next/server";
import { callGroqWithRetry } from "@/app/lib/ai/groq";
import { runAI } from "@/app/lib/ai-client";
import { getSessionUser } from "@/app/lib/auth-server";
import { allowProfileReview } from "@/app/lib/billing";
import { extractScore, extractSection } from "@/app/lib/ai-findings";

export async function POST(req: Request) {
    try {
        const { profile, repos, pullRequests, recentActivity } = await req.json();

        if (!profile || !Array.isArray(repos)) {
            return NextResponse.json(
                { error: "Invalid profile data" },
                { status: 400 }
            );
        }

        const user = await getSessionUser();
        const address = req.headers.get("x-forwarded-for")?.split(",")[0].trim() || "unknown";
        if (!await allowProfileReview(user ? `user:${user.userId}` : `ip:${address}`, Boolean(user))) {
            return NextResponse.json(
                { error: "You have reached this month's limit for AI profile reviews." },
                { status: 429 }
            );
        }
        // The browser sends these values, so keep each one short.
        const text = (value: unknown) => String(value ?? "").slice(0, 300);

        /* ------------------ PROMPT ------------------ */

        const prompt = `
You are a Senior Open Source Maintainer, Tech Recruiter, and Career Mentor.
You are known for being brutally honest but highly practical.

Analyze a COMPLETE GitHub PROFILE (not a single repository).

IMPORTANT RULES:
- Use clear, professional English
- No emojis
- No filler
- Follow the structure EXACTLY
- Do not rename or add sections

Return MARKDOWN in the EXACT structure below:

---

## Overall Verdict
Give a concise, honest summary of this GitHub profile.
Mention:
- How this profile looks in a 30-second recruiter scan
- The biggest strength and biggest weakness
- Level: (Beginner / Junior / Intermediate / Strong / Hire-Ready)

## Health Scores (0–10)
Consistency:
Project Quality:
Open Source:
Documentation:
Personal Branding:
Hiring Readiness:

## What Is Missing
Use bullet points.

## 30-Day Improvement Plan
Week-by-week plan with exact GitHub actions.

## Recruiter Perspective
- Would you shortlist this profile today?
- For what role?
- ONE change that increases hiring chances most

---

GitHub Profile Data:
Username: ${text(profile.username)}
Followers: ${text(profile.followers)}
Following: ${text(profile.following)}
Public Repos: ${text(profile.publicRepos)}

Pull Requests:
Open: ${text(pullRequests?.open || 0)}
Merged: ${text(pullRequests?.merged || 0)}

Recent Activity:
Commits: ${text(recentActivity?.commits || 0)}
Active Repos: ${text(recentActivity?.activeRepositories || 0)}

Repositories Summary:
${repos
                .slice(0, 10)
                .map(
                    (r: { name: string; stars: number; forks: number; description?: string | null }) =>
                        `- ${text(r.name)}: ⭐ ${text(r.stars)}, 🍴 ${text(r.forks)}, ${text(r.description) || "No description"
                        }`
                )
                .join("\n")}
`;

        /* ------------------ AI CALL (Groq) ------------------ */
        const analysisText = await callGroqWithRetry(prompt).catch(() => runAI(prompt));

        /* ------------------ HELPERS ------------------ */

        const scoreBlock = extractSection(analysisText, "Health Scores");
        // Keeps every score between 4 and 9, as the product intends. A score the AI did not give stays empty.
        const score = (label: string) => {
            const value = extractScore(scoreBlock, label);
            return value === null ? null : Math.min(9, Math.max(4, value));
        };

        /* ------------------ BUILD RESPONSE ------------------ */

        const verdictRaw = extractSection(analysisText, "Overall Verdict");

        if (!verdictRaw.trim()) throw new Error("The AI answer has no verdict");

        const levelMatch = verdictRaw.match(
            /(Beginner|Junior|Intermediate|Strong|Hire-Ready)/i
        );

        const analysis = {
            verdict: {
                level: levelMatch?.[0] || "Unknown",
                summary: verdictRaw,
            },
            scores: {
                consistency: score("Consistency"),
                projectQuality: score("Project Quality"),
                openSource: score("Open Source"),
                documentation: score("Documentation"),
                branding: score("Personal Branding"),
                hiringReadiness: score("Hiring Readiness"),
            },
            missing: extractSection(analysisText, "What Is Missing"),
            plan: extractSection(analysisText, "30-Day Improvement Plan"),
            recruiter: extractSection(analysisText, "Recruiter Perspective"),
            raw: analysisText, // debug / audit
        };

        return NextResponse.json({ analysis });
    } catch (err: unknown) {
        console.error("PROFILE AI ERROR:", err);
        return NextResponse.json(
            { error: "Profile AI analysis failed" },
            { status: 500 }
        );
    }
}
