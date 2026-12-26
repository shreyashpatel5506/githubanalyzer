import { NextResponse } from "next/server";
import { callGroqWithRetry } from "@/app/lib/ai/groq";
import { runAI } from "@/app/lib/ai-client";
import { extractScore, extractSection } from "@/app/lib/ai-findings";

export async function POST(req: Request) {
    try {
        const { profile, repos, pullRequests, recentActivity } = await req.json();

        if (!profile || !repos) {
            return NextResponse.json(
                { error: "Invalid profile data" },
                { status: 400 }
            );
        }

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
Username: ${profile.username}
Followers: ${profile.followers}
Following: ${profile.following}
Public Repos: ${profile.publicRepos}

Pull Requests:
Open: ${pullRequests?.open || 0}
Merged: ${pullRequests?.merged || 0}

Recent Activity:
Commits: ${recentActivity?.commits || 0}
Active Repos: ${recentActivity?.activeRepositories || 0}

Repositories Summary:
${repos
                .slice(0, 10)
                .map(
                    (r: { name: string; stars: number; forks: number; description?: string | null }) =>
                        `- ${r.name}: ⭐ ${r.stars}, 🍴 ${r.forks}, ${r.description || "No description"
                        }`
                )
                .join("\n")}
`;

        /* ------------------ AI CALL (Groq) ------------------ */
        const analysisText = await callGroqWithRetry(prompt).catch(() => runAI(prompt));

        /* ------------------ HELPERS ------------------ */

        const scoreBlock = extractSection(analysisText, "Health Scores");
        // Keeps every score between 4 and 9, as the product intends.
        const score = (label: string, fallback: number) =>
            Math.min(9, Math.max(4, extractScore(scoreBlock, label) ?? fallback));

        /* ------------------ BUILD RESPONSE ------------------ */

        const verdictRaw = extractSection(analysisText, "Overall Verdict");

        const levelMatch = verdictRaw.match(
            /(Beginner|Junior|Intermediate|Strong|Hire-Ready)/i
        );

        const analysis = {
            verdict: {
                level: levelMatch?.[0] || "Unknown",
                summary: verdictRaw,
            },
            scores: {
                consistency: score("Consistency", 6),
                projectQuality: score("Project Quality", 6),
                openSource: score("Open Source", 5),
                documentation: score("Documentation", 5),
                branding: score("Personal Branding", 5),
                hiringReadiness: score("Hiring Readiness", 6),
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
