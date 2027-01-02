/** Which files a scan read, and why the others were left out. Saved with every scan. */
export type ScanCoverage = {
    /** Files in the repository. */
    total: number;
    scanned: number;
    unsupportedType: number;
    excludedFolder: number;
    tooLarge: number;
    /** Left out because the plan's limit of files per scan was reached. */
    overLimit: number;
    unreadable: number;
    empty: number;
    /** True when GitHub did not return the complete file list. */
    listCut: boolean;
};

const files = (count: number) => `${count} ${count === 1 ? 'file' : 'files'}`;

/** "Scanned 12 of 40 files. Not scanned: 28 of a type we do not read." */
export function describeCoverage(coverage: ScanCoverage): string {
    const reasons = ([
        [coverage.unsupportedType, 'of a type we do not read'],
        [coverage.excludedFolder, 'in skipped folders, such as node_modules, dist or public'],
        [coverage.tooLarge, 'too large'],
        [coverage.overLimit, 'over the file limit of your plan'],
        [coverage.unreadable, 'that GitHub did not return'],
        [coverage.empty, 'without content'],
    ] as const).filter(([count]) => count > 0).map(([count, reason]) => `${count} ${reason}`);
    return `Scanned ${coverage.scanned} of ${files(coverage.total)}.`
        + (reasons.length > 0 ? ` Not scanned: ${reasons.join(', ')}.` : '')
        + (coverage.listCut ? ' GitHub returned only part of the file list, because the repository is very large.' : '');
}
