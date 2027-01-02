/** The three kinds of findings: where they are stored, and how their page is named. */
export const FINDING_TYPES = {
    bug: { table: 'bugs', key: 'bugs', path: 'bugs', answerKey: 'bugs', title: 'Bug Detection Report', breadcrumb: 'Bugs', what: 'bugs', paid: true },
    security: { table: 'security_issues', key: 'security_issues', path: 'security', answerKey: 'issues', title: 'Security Scan Results', breadcrumb: 'Security', what: 'security issues', paid: true },
    'code-smell': { table: 'code_smells', key: 'code_smells', path: 'code-smells', answerKey: 'smells', title: 'Code Smells Analysis', breadcrumb: 'Code Smells', what: 'code smells', paid: false },
} as const;
export type FindingType = keyof typeof FINDING_TYPES;
