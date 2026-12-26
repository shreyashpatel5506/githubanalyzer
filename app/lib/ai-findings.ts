/** Reads JSON out of an AI answer, with or without code fences. Null if there is none. */
export function parseAiJson<T>(raw: string): T | null {
    const text = raw.replace(/```(?:json)?/gi, '');
    const start = text.search(/[[{]/);
    if (start === -1) return null;
    const end = text.lastIndexOf(text[start] === '[' ? ']' : '}');
    try {
        return JSON.parse(text.slice(start, end + 1)) as T;
    } catch {
        return null;
    }
}

/** Reads a JSON array of findings. Throws, so a bad answer is not shown as "no problems found". */
export function parseAiList(raw: string): Record<string, unknown>[] {
    const parsed = parseAiJson<unknown>(raw);
    if (!Array.isArray(parsed)) throw new Error('The AI returned an unreadable answer. Please try again.');
    return parsed.filter((item) => item && typeof item === 'object');
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Text of a "## Title" section, up to the next "## " heading. */
export function extractSection(text: string, title: string): string {
    const match = text.match(new RegExp(`##\\s*${escapeRegExp(title)}[^\\n]*\\n([\\s\\S]*?)(?=\\n##\\s|$)`, 'i'));
    return match ? match[1].trim() : '';
}

/** Finds "Label: 7/10", "Label: 7" or "**Label:** 7". Null when the AI gave no score. */
export function extractScore(text: string, label: string): number | null {
    const match = text.match(new RegExp(`${escapeRegExp(label)}[*\\s]*:?[*\\s]*(\\d+(?:\\.\\d+)?)`, 'i'));
    return match ? Number(match[1]) : null;
}

export function parseBullets(text: string): { title: string; description: string }[] {
    return text.split('\n').map((line) => line.trim()).filter(Boolean).map((line) => {
        const match = line.match(/\*\*(.+?):?\*\*\s*:?\s*(.*)/);
        return match
            ? { title: match[1], description: match[2] }
            : { title: 'Observation', description: line.replace(/^[-*]\s+/, '') };
    });
}

export function parseFixPlan(text: string): { phase: string; goal: string; deliverables: string[] }[] {
    return text.split('\n').map((line) => line.trim()).filter(Boolean).map((line) => ({
        phase: line.match(/Hours?\s*(\d+\s*[–—-]\s*\d+)/i)?.[1] || 'Phase',
        goal: line,
        deliverables: [],
    }));
}
