/**
 * How each row of the governance pack reads when it carries, or lacks, the
 * part an assessor looks for: what nobody checked, what is still in force,
 * what was never decided, and how many rows the page left out.
 */
import { DOCUMENT_ROW_CAP, renderGovernancePackDocument, type PackDocumentInput } from '@/lib/agentic/pack-document';

const GENERATED = new Date('2026-05-04T09:30:00.000Z');
const WINDOW = { days: 90, since: new Date('2026-02-03T09:30:00.000Z') };

type SectionKey = Exclude<keyof PackDocumentInput['pack'], 'generatedAt' | 'tenantId'>;

const EMPTY: Record<SectionKey, object> = {
    inventory: { agents: [], legacyPlaceholderPresent: false },
    asiCoverage: { frameworkInstalled: false, framework: null, agents: [] },
    approvals: {
        unobservable: [], signals: [], thresholds: {},
        sampleAudit: { sampled: 0, answered: 0, pending: 0, concurred: 0, dissented: 0, indeterminate: 0 },
    },
    incidents: { kills: [], drillCanaryKills: [], drills: [], breakers: [] },
    thirdParty: { agents: [], toolManifests: [] },
    workpaperReview: {
        counts: { drawn: 0, unassigned: 0, awaiting: 0, concurred: 0, dissented: 0, indeterminate: 0, concluded: 0 },
        samplePercent: 100,
    },
    spendingAuthority: { envelopes: [], findings: [], discovery: { state: 'COMPLETE', reasons: [] } },
};

/** The document's lines, with one section's body changed. */
function linesOf(key: SectionKey, body: object, truncated = false): string[] {
    const section = (k: SectionKey) => ({
        reportId: k,
        generatedAt: GENERATED,
        window: WINDOW,
        truncated: k === key && truncated,
        metrics: {},
        definitions: [],
        body: { ...EMPTY[k], ...(k === key ? body : {}) },
    });
    return renderGovernancePackDocument({
        pack: {
            generatedAt: GENERATED,
            tenantId: 'tenant-1',
            inventory: section('inventory'),
            asiCoverage: section('asiCoverage'),
            approvals: section('approvals'),
            incidents: section('incidents'),
            thirdParty: section('thirdParty'),
            workpaperReview: section('workpaperReview'),
            spendingAuthority: section('spendingAuthority'),
        },
        enforcing: true,
        unboundCredentials: 0,
        exportedByUserId: 'user-1',
        workspaceName: 'Synthetic Workspace',
    }).split('\n').map((line) => line.trim());
}

const many = <T,>(n: number, of: (i: number) => T) => Array.from({ length: n }, (_, i) => of(i));

describe('the register', () => {
    const agent = (over: object = {}) => ({
        agentId: 'a1', name: 'Reader', status: 'ACTIVE', autonomyLevel: 1, unattended: false,
        ownerName: 'Synthetic Owner', ownerUserId: 'user-7', provenance: 'FIRST_PARTY', riskTier: 'LOW',
        assessmentState: 'CURRENT', killState: 'NOT_KILLED', policyCardVersion: 3, ...over,
    });
    const ownerLine = (over: object) =>
        linesOf('inventory', { agents: [agent(over)] }).find((line) => line.startsWith('Owner:'));

    it('names the owner and the card version, or the owner’s id and that there is no card', () => {
        expect(ownerLine({})).toBe(
            'Owner: Synthetic Owner · Provenance: FIRST_PARTY · Risk tier: LOW (CURRENT) · Policy card: v3 · NOT_KILLED',
        );
        expect(ownerLine({ ownerName: null, policyCardVersion: null, riskTier: null })).toBe(
            'Owner: user-7 · Provenance: FIRST_PARTY · Risk tier: UNSCORED (CURRENT) · Policy card: NONE · NOT_KILLED',
        );
    });

    it('says on which rail an agent may spend, and which of them nobody else reviewed', () => {
        const spendingAuthority = [
            { rail: 'AP4M', status: 'ACTIVE', unreviewed: true },
            { rail: 'AGENT_PAY_TOKEN', status: 'ACTIVE', unreviewed: false },
        ];
        expect(linesOf('inventory', { agents: [agent({ spendingAuthority })] })).toContain(
            'Spending authority: AP4M ACTIVE (UNREVIEWED), AGENT_PAY_TOKEN ACTIVE',
        );
        expect(linesOf('inventory', { agents: [agent()] }).join('\n')).not.toContain('Spending authority:');
    });

    it('cuts a long name, and says none for one that was only markup', () => {
        const named = (name: string) => linesOf('inventory', { agents: [agent({ name })] }).find((l) => l.includes('[a1]'));
        expect(named('n'.repeat(5_000))).toMatch(/^n{200}… \[a1\]/);
        expect(named('<b></b>')).toMatch(/^\(none\) \[a1\]/);
    });

    it('says how many agents it left out, and nothing at exactly the cap', () => {
        const at = (n: number) => linesOf('inventory', { agents: many(n, (i) => agent({ agentId: `a${i}` })) });
        expect(at(DOCUMENT_ROW_CAP + 2)).toContain('… and 2 more, not enumerated here.');
        expect(at(DOCUMENT_ROW_CAP).join('\n')).not.toContain('not enumerated here');
    });
});

describe('ASI coverage in an installed framework', () => {
    const agent = (over: object = {}) => ({
        agentId: 'a1', name: 'Reader', covered: ['ASI01'], partiallyCovered: [], reviewNeeded: [], uncovered: [],
        notApplicable: [], ...over,
    });
    const asi = (over: object, truncated = false) =>
        linesOf('asiCoverage', { frameworkInstalled: true, framework: { key: 'asi', name: 'Agentic' }, ...over }, truncated);

    it('marks a claim nobody checked and an open risk, and leaves an empty list unmarked', () => {
        const open = asi({ agents: [agent({ reviewNeeded: ['ASI02', 'ASI03'], uncovered: ['ASI10'] })] });
        expect(open).toContain('Claimed, unverified: ASI02, ASI03  ← a claim nobody has checked');
        expect(open).toContain('UNCOVERED:          ASI10  ← open findings');
        const closed = asi({ agents: [agent()] });
        expect(closed).toContain('Claimed, unverified: (none)');
        expect(closed).toContain('UNCOVERED:          (none)');
    });

    it('names the framework, and says none when the pack holds no name for it', () => {
        expect(asi({ agents: [] })).toContain('Framework: Agentic [asi]');
        expect(asi({ agents: [], framework: null })).toContain('Framework: (none) [(none)]');
    });

    it('says how many agents it left out', () => {
        expect(asi({ agents: many(DOCUMENT_ROW_CAP + 1, (i) => agent({ agentId: `a${i}` })) })).toContain(
            '… and 1 more, not enumerated here.',
        );
    });

    it('blames the bound that fired, whichever of the two the body names', () => {
        const rows = expect.stringMatching(/^TRUNCATED — the underlying population/);
        const edges = expect.stringMatching(/^TRUNCATED — more than [\d,]+ mappings between frameworks/);
        const onlyRows = asi({ agents: [], agentsTruncated: true }, true);
        expect(onlyRows).toContainEqual(rows);
        expect(onlyRows).not.toContainEqual(edges);
        const onlyEdges = asi({ agents: [], mappingEdgesTruncated: true }, true);
        expect(onlyEdges).toContainEqual(edges);
        expect(onlyEdges).not.toContainEqual(rows);
        // A body that names neither falls back on the report's own flag.
        expect(asi({ agents: [] }, true)).toContainEqual(rows);
    });
});

it('a kill names the agent or the whole workspace, and only one in force says so', () => {
    const kill = {
        scope: 'AGENT', agentName: 'Reader', reason: 'Wrong answers', engagedByUserId: 'user-2',
        engagedAt: GENERATED, durationMinutes: 12, stillInForce: false,
    };
    const lines = linesOf('incidents', {
        kills: [kill, { ...kill, scope: 'TENANT', agentName: null, durationMinutes: 30, stillInForce: true }],
        ownerDepartedKills: [{}],
    });
    expect(lines).toEqual(expect.arrayContaining([
        `${GENERATED.toISOString()} · AGENT scope · Reader`,
        'Duration: 12 min',
        `${GENERATED.toISOString()} · TENANT scope · whole workspace`,
        'Duration: 30 min — STILL IN FORCE',
    ]));
    const departed = (from: string[]) => from.find((line) => line.startsWith("Kills engaged because an agent's owner left"));
    expect(departed(lines)).toMatch(/: 1$/);
    expect(departed(linesOf('incidents', {}))).toMatch(/: 0$/);
});

describe('third-party assurance', () => {
    const vendorAgent = (latestCompletedAssessment: object | null) => ({
        agentId: 'a1', name: 'Reader', vendorName: 'Synthetic Vendor', vendorUnresolved: false, latestCompletedAssessment,
    });
    const assessment = (latest: object | null) =>
        linesOf('thirdParty', { agents: [vendorAgent(latest)] }).find((line) => line.startsWith('Assessment:'));

    it('gives the assessment’s day and rating, or that it has neither, or that there is none', () => {
        expect(assessment({ status: 'APPROVED', decidedAt: GENERATED, riskRating: 'LOW' })).toBe(
            `Assessment: APPROVED, decided ${GENERATED.toISOString()}, rating LOW`,
        );
        expect(assessment({ status: 'APPROVED', decidedAt: null, riskRating: null })).toBe(
            'Assessment: APPROVED, decided (never), rating (none)',
        );
        expect(assessment(null)).toBe('Assessment: NONE COMPLETED — this supplier has never been assessed.');
    });

    it('gives each tool’s pinned revision, or unpinned, and marks a blocked one', () => {
        const lines = linesOf('thirdParty', {
            toolManifests: [
                { toolName: 'read_mail', status: 'MATCHES', blocked: false, revision: 4 },
                { toolName: 'send_mail', status: 'UNPINNED', blocked: true, revision: null },
            ],
        });
        expect(lines).toContain('read_mail · MATCHES · rev 4');
        expect(lines).toContain('send_mail · UNPINNED · unpinned · BLOCKED');
    });
});

it('spending: lists up to the cap on each rail and of the findings, and counts the rest', () => {
    const lines = linesOf('spendingAuthority', {
        envelopes: many(DOCUMENT_ROW_CAP + 3, (i) => ({
            agentId: `a${i}`, agentName: `Buyer ${i}`, agentStatus: 'ACTIVE', rail: 'AP4M', status: 'ACTIVE',
            reviewedAt: null, unreviewed: true, openFindings: 0,
        })),
        findings: many(DOCUMENT_ROW_CAP + 5, (i) => ({
            id: `f${i}`, about: 'PAYS_WITHOUT_DECLARATION', rail: null, severity: 'HIGH', status: 'OPEN',
            raisedAt: GENERATED.toISOString(), agentId: `a${i}`, agentName: `Buyer ${i}`,
        })),
    });
    expect(lines).toContain('… and 3 more, not enumerated here.');
    expect(lines).toContain('… and 5 more, not enumerated here.');
    expect(lines).toContain(`Open findings about spending: ${DOCUMENT_ROW_CAP + 5}`);
    expect(lines.filter((line) => line.includes('last review: (never) (AWAITING A SECOND PERSON)'))).toHaveLength(DOCUMENT_ROW_CAP);
    expect(lines.filter((line) => line.includes('(finding f'))).toHaveLength(DOCUMENT_ROW_CAP);
});
