/**
 * The SARIF parser over the shapes scanners vary on: malformed runs and
 * results are skipped, a rule is found by its index, titles and severities
 * fall back in their documented order, and CWE refs are read out of nested
 * objects and numeric security-severity values.
 */
import { createHash } from 'node:crypto';
import { parseSarif } from '@/app-layer/services/sarif';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

describe('parseSarif — malformed and partial input', () => {
    it('skips runs and results that are not objects, and keeps the last named tool', () => {
        const out = parseSarif({
            runs: [
                null,
                'not a run',
                { tool: { driver: { name: 'Trivy' } }, results: 'nope' },
                { tool: {}, results: [null, 7, { ruleId: 'r1', level: 'warning' }] },
            ],
        });
        expect(out.toolName).toBe('Trivy');
        expect(out.source).toBe('TRIVY');
        expect(out.scanType).toBe('SCA');
        expect(out.findings).toHaveLength(1);
        expect(out.findings[0]).toMatchObject({
            ruleId: 'r1',
            severity: 'MEDIUM',
            title: 'r1',
            description: null,
            location: null,
            cweIds: [],
        });
    });

    it('reports an Unknown tool with no driver name and no rules list', () => {
        const out = parseSarif({ runs: [{ tool: { driver: { rules: 'x' } }, results: [{}] }] });
        expect(out.toolName).toBe('Unknown');
        expect(out.source).toBe('OTHER');
        expect(out.findings[0].ruleId).toBe('unknown-rule');
        expect(out.findings[0].severity).toBe('LOW');
        expect(out.findings[0].fingerprint).toBe(sha('unknown-rule\0\0\0'));
    });
});

describe('parseSarif — rule resolution', () => {
    const rules = [
        { name: 'no id here' },
        { id: 'sql.injection', name: '  SQL injection  ', properties: { 'security-severity': 9.5 } },
    ];

    it('finds the rule by its index when the result names no ruleId', () => {
        const out = parseSarif({
            runs: [{ tool: { driver: { name: 'CodeQL', rules } }, results: [{ ruleIndex: 1 }] }],
        });
        expect(out.findings[0]).toMatchObject({ ruleId: 'sql.injection', title: 'SQL injection', severity: 'CRITICAL' });
    });

    it('falls back to unknown-rule when the indexed rule has no id, but still reads that rule', () => {
        const out = parseSarif({
            runs: [{ tool: { driver: { name: 'CodeQL', rules } }, results: [{ ruleIndex: 0, level: 'ERROR' }] }],
        });
        expect(out.findings[0]).toMatchObject({ ruleId: 'unknown-rule', title: 'no id here', severity: 'HIGH' });
    });

    it('uses an out-of-range index as no rule at all', () => {
        const out = parseSarif({
            runs: [{ tool: { driver: { name: 'CodeQL', rules } }, results: [{ ruleIndex: 9 }] }],
        });
        expect(out.findings[0]).toMatchObject({ ruleId: 'unknown-rule', title: 'unknown-rule' });
    });

    it('skips a rule entry that is null when indexing rules by id', () => {
        const out = parseSarif({
            runs: [{ tool: { driver: { name: 'Semgrep', rules: [null, { id: 'a' }] } }, results: [{ ruleId: 'a' }] }],
        });
        expect(out.findings[0].ruleId).toBe('a');
    });
});

describe('parseSarif — title, location and severity fallbacks', () => {
    it('titles from the first line of the message, capped at 200 characters', () => {
        const long = 'x'.repeat(250);
        const out = parseSarif({
            runs: [
                {
                    tool: { driver: { name: 'Semgrep', rules: [{ id: 'r', shortDescription: { text: '   ' }, name: '' }] } },
                    results: [{ ruleId: 'r', message: { text: `  ${long}\nsecond line  ` } }],
                },
            ],
        });
        expect(out.findings[0].title).toBe('x'.repeat(200));
        expect(out.findings[0].description).toBe(`${long}\nsecond line`);
    });

    it('treats a whitespace-only message as no description', () => {
        const out = parseSarif({ runs: [{ results: [{ ruleId: 'r', message: { text: '   ' } }] }] });
        expect(out.findings[0].description).toBeNull();
        expect(out.findings[0].title).toBe('r');
    });

    it('locates by file alone when there is no start line', () => {
        const out = parseSarif({
            runs: [
                {
                    results: [
                        { ruleId: 'r', locations: [{ physicalLocation: { artifactLocation: { uri: 'src/a.ts' } } }] },
                    ],
                },
            ],
        });
        expect(out.findings[0].location).toBe('src/a.ts');
    });

    it('reads a numeric security-severity from the result, and ignores a NaN or blank one', () => {
        const run = (properties: Record<string, unknown>) =>
            parseSarif({ runs: [{ results: [{ ruleId: 'r', level: 'note', properties }] }] }).findings[0].severity;
        expect(run({ 'security-severity': 7.1 })).toBe('HIGH');
        expect(run({ 'security-severity': '4.0' })).toBe('MEDIUM');
        expect(run({ 'security-severity': Number.NaN })).toBe('LOW');
        expect(run({ 'security-severity': ' ' })).toBe('LOW');
        expect(run({ 'security-severity': 'high' })).toBe('LOW');
    });

    it('maps an unrecognised level to LOW', () => {
        const out = parseSarif({ runs: [{ results: [{ ruleId: 'r', level: 'catastrophic' }] }] });
        expect(out.findings[0].severity).toBe('LOW');
    });
});

describe('parseSarif — CWE extraction and fingerprints', () => {
    it('reads CWE refs out of nested objects and arrays, deduplicated', () => {
        const out = parseSarif({
            runs: [
                {
                    results: [
                        {
                            ruleId: 'r',
                            properties: { tags: ['security', 'cwe_89'], meta: { ref: 'CWE 79', n: 3, z: null } },
                            taxa: [{ id: 'CWE-89' }],
                        },
                    ],
                },
            ],
        });
        expect(out.findings[0].cweIds).toEqual(['CWE-89', 'CWE-79']);
    });

    it('uses the first non-blank partial fingerprint when no full one is given', () => {
        const out = parseSarif({
            runs: [
                {
                    results: [
                        {
                            ruleId: 'r',
                            fingerprints: { a: '  ', b: 5 },
                            partialFingerprints: { primaryLocationLineHash: 'abc123' },
                        },
                    ],
                },
            ],
        });
        expect(out.findings[0].fingerprint).toBe(sha('r\0abc123'));
    });
});
