import type { Place } from './identity';

export type Tracked = Place & { id: string; rule: string; file_path: string; line: number | null; status: string };
export type Located = Place & { rule: string; file: string; line: number };
/** new: seen for the first time. baseline: was perhaps there before, but no earlier scan could see it. */
export type FindingState = 'new' | 'baseline' | 'open';
export type Match = { trackId: string | null; state: FindingState; unclear: boolean };
export type Missing = { id: string; status: 'not_detected' | 'not_checked' };

type FileView = {
    /** Files whose content was read, with Git's ID of that content. */
    read: Record<string, string>;
    /** Every file of the repository, or null when GitHub did not return the whole list. */
    all: Set<string> | null;
};

/**
 * Decides which findings of a scan are the same problems as before. A finding that fits several earlier
 * ones equally well is marked unclear, so it never takes over the pull request or dismissal of another one.
 */
export function matchFindings(tracked: Tracked[], current: Located[], now: FileView, before: FileView | null, sameRules: boolean): { matches: Match[]; missing: Missing[] } {
    const matches: Array<Match | null> = current.map(() => null);
    const open = new Set(tracked.filter(({ status }) => status !== 'not_detected'));
    const unclearBefore = new Set<string>();
    const pair = (old: Tracked, index: number) => { matches[index] = { trackId: old.id, state: 'open', unclear: false }; open.delete(old); };

    const groups = new Map<string, number[]>();
    current.forEach((finding, index) => {
        const key = JSON.stringify([finding.rule, finding.file, finding.identity]);
        groups.set(key, [...(groups.get(key) ?? []), index]);
    });
    for (const indexes of groups.values()) {
        const { rule, file, identity } = current[indexes[0]];
        const same = () => [...open].filter((old) => old.rule === rule && old.file_path === file && old.identity === identity)
            .sort((a, b) => (a.line ?? 0) - (b.line ?? 0));
        const left = () => indexes.filter((index) => !matches[index]);
        // 1. The lines around it are the same, and only one place on each side has them.
        for (const index of indexes) {
            const fits = same().filter((old) => old.context === current[index].context);
            const rivals = left().filter((other) => current[other].context === current[index].context);
            if (fits.length === 1 && rivals.length === 1) pair(fits[0], index);
        }
        // 2. As many as before: their order decides.
        const old = same();
        const rest = left();
        if (old.length === rest.length) rest.forEach((index, at) => pair(old[at], index));
        else if (old.length > 0 && rest.length > 0) {
            for (const index of rest) matches[index] = { trackId: null, state: 'open', unclear: true };
            for (const one of old) { open.delete(one); unclearBefore.add(one.id); }
        }
    }

    // 3. The file is gone, and exactly one other file, which is new, has the same problem.
    if (now.all) {
        for (const old of [...open]) {
            if (now.all.has(old.file_path)) continue;
            const fits = (finding: Located, index: number) => !matches[index] && finding.rule === old.rule && finding.identity === old.identity
                && (!before?.all || !before.all.has(finding.file));
            const found = current.map((finding, index) => (fits(finding, index) ? index : -1)).filter((index) => index >= 0);
            const rivals = [...open].filter((other) => other !== old && other.rule === old.rule && other.identity === old.identity && !now.all!.has(other.file_path));
            if (found.length === 1 && rivals.length === 0) pair(old, found[0]);
        }
    }

    // A file the earlier scan could not read may have had the problem all along.
    const couldSee = (file: string) => before !== null && sameRules && (file in before.read || (before.all !== null && !before.all.has(file)));
    return {
        matches: matches.map((match, index) => match ?? { trackId: null, state: couldSee(current[index].file) ? 'new' : 'baseline', unclear: false }),
        missing: [
            ...[...open].map(({ id, file_path }): Missing => ({
                id, status: sameRules && (file_path in now.read || (now.all !== null && !now.all.has(file_path))) ? 'not_detected' : 'not_checked',
            })),
            ...[...unclearBefore].map((id): Missing => ({ id, status: 'not_checked' })),
        ],
    };
}
