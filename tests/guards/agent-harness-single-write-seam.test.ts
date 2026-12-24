/**
 * The harness tables have one write seam each (#3665), and so do the third-party
 * application scan tables beside them.
 *
 * A scan is evidence that an agent population was inventoried and how far it
 * was read, and a level on a `DiscoveredAgent` is meant to be what the ladder
 * derived from verified verdicts. Both claims hold only while the verifying
 * usecase is the one thing that writes those rows: a second writer could put a
 * level on an agent that no signed report ever carried, and nothing reading the
 * row could tell. The same goes for the trusted keys (a second writer decides
 * whose reports count) and for acceptances (a second writer closes a shortfall
 * without its owner).
 *
 * Same shape as `directory-identity-tables-single-write-seam.test.ts`: the
 * population comes from git, the detector never anchors on the client's name,
 * raw SQL is a second path, and an allowlisted seam that stops writing fails.
 */
import { readFileSync } from 'fs';

import { repoFiles, repoRelative } from '../helpers/repo-files';
import { codeOf } from '../helpers/source-blocks';

/** Prisma delegate → its table, and the only file that may write it. */
const SEAMS = {
    agentHarnessScan: { table: 'AgentHarnessScan', seam: 'src/app-layer/usecases/agent-harness-scans.ts' },
    agentHarnessScanItem: { table: 'AgentHarnessScanItem', seam: 'src/app-layer/usecases/agent-harness-scans.ts' },
    discoveredAgent: { table: 'DiscoveredAgent', seam: 'src/app-layer/usecases/agent-harness-scans.ts' },
    agentHarnessScannerKey: { table: 'AgentHarnessScannerKey', seam: 'src/app-layer/usecases/agent-harness-scanner-keys.ts' },
    // The scanner's second report (`scanent-integrations/1`): the third-party
    // applications a directory has granted access to. One writer, for the
    // scans' reason: a row there is meant to be what a signed, verified report
    // said and what the contract's planner concluded from it.
    thirdPartyAppScan: { table: 'ThirdPartyAppScan', seam: 'src/app-layer/usecases/third-party-app-scans.ts' },
    discoveredThirdPartyApp: { table: 'DiscoveredThirdPartyApp', seam: 'src/app-layer/usecases/third-party-app-scans.ts' },
    thirdPartyAppScanItem: { table: 'ThirdPartyAppScanItem', seam: 'src/app-layer/usecases/third-party-app-scans.ts' },
    // The scanner's third report (`scanent-agent-rules/1`): what static rules
    // found in the MCP tool definitions it read. One writer, for the same reason.
    agentRuleScan: { table: 'AgentRuleScan', seam: 'src/app-layer/usecases/agent-rule-scans.ts' },
    agentRuleScanItem: { table: 'AgentRuleScanItem', seam: 'src/app-layer/usecases/agent-rule-scans.ts' },
    // A prober's report (`scanent-probes/1`, step 8a): one writer of the run
    // tables, for the scans' reason, and one of each key register — the prober
    // keys decide whose reports count, the approver keys whose engagements do.
    probeRun: { table: 'ProbeRun', seam: 'src/app-layer/usecases/probe-runs.ts' },
    probeRunTarget: { table: 'ProbeRunTarget', seam: 'src/app-layer/usecases/probe-runs.ts' },
    probeRunOutcome: { table: 'ProbeRunOutcome', seam: 'src/app-layer/usecases/probe-runs.ts' },
    agentProberKey: { table: 'AgentProberKey', seam: 'src/app-layer/usecases/agent-prober-keys.ts' },
    probeApproverKey: { table: 'ProbeApproverKey', seam: 'src/app-layer/usecases/probe-approver-keys.ts' },
    agentHarnessAcceptance: { table: 'AgentHarnessAcceptance', seam: 'src/app-layer/usecases/agent-harness-acceptance.ts' },
    // A review run's parsed owner suggestion (#3728). One writer, because it is
    // the only place the run's answer is held to the skill's output contract and
    // to the agent the run was asked about: a second writer could put a
    // suggestion on screen that no review gave, and the Register dialog would
    // show it to the person choosing the owner.
    discoveredAgentAttribution: {
        table: 'DiscoveredAgentAttribution',
        seam: 'src/app-layer/usecases/agent-harness-attribution.ts',
    },
    // The estate declarations (#3678): which scanner covers which estate, at what
    // cadence and with whom accountable for each source. A second writer could
    // point an estate at a scanner that scans something else, and its health
    // would read fresh.
    agentHarnessEstate: { table: 'AgentHarnessEstate', seam: 'src/app-layer/usecases/agent-harness-estates.ts' },
    agentHarnessEstateSource: { table: 'AgentHarnessEstateSource', seam: 'src/app-layer/usecases/agent-harness-estates.ts' },
    // Not a harness table, held here because the rule is the same one (#3673):
    // the peer's card pin is the only thing that admits it, so exactly one file
    // may write the row that carries the pin.
    peerAgent: { table: 'PeerAgent', seam: 'src/app-layer/usecases/peer-agents.ts' },
    // And for the same reason (#3680): a tenant skill's approval is what lets
    // its text reach a model, so exactly one file may write the rows that carry
    // the text, the review stamps and the pinned hash.
    tenantSkill: { table: 'TenantSkill', seam: 'src/app-layer/usecases/tenant-skills.ts' },
    tenantSkillVersion: { table: 'TenantSkillVersion', seam: 'src/app-layer/usecases/tenant-skills.ts' },
    // And for the same reason (#4143): a profile version's approval is what
    // lets its instructions reach a model, so exactly one file may write the
    // rows that carry the text, the review stamps and the pointer in force.
    agentProfile: { table: 'AgentProfile', seam: 'src/app-layer/usecases/agent-profiles.ts' },
    agentProfileVersion: { table: 'AgentProfileVersion', seam: 'src/app-layer/usecases/agent-profiles.ts' },
    // Spending authority (Agent Pay Phase 1, D-L1-9). The review stamp is what
    // lets an agent with an envelope go into service, so exactly one file may
    // write the rows that carry the envelope, its declaration and its review.
    agentSpendingAuthority: {
        table: 'AgentSpendingAuthority',
        seam: 'src/app-layer/usecases/agent-spending-authority.ts',
    },
    // An agent's signing key directory (Agent Pay 2.4). What a read found is
    // evidence, written conditionally on the URL that was read, so exactly one
    // file may write it: the daily check records through it.
    agentSigningDirectory: {
        table: 'AgentSigningDirectory',
        seam: 'src/app-layer/usecases/agent-signing-directory.ts',
    },
    // A2A messaging (#3679). A receipt is evidence of what crossed the
    // boundary, a kill is evidence of a stop, and a credential decides which
    // agent a peer reaches: one writer each, so none can be written by a path
    // that skipped the checks its writer makes.
    peerAgentMessage: { table: 'PeerAgentMessage', seam: 'src/app-layer/usecases/a2a-messages.ts' },
    peerAgentKillSwitch: { table: 'PeerAgentKillSwitch', seam: 'src/app-layer/usecases/a2a-peer-kill.ts' },
    peerAgentInboundCredential: {
        table: 'PeerAgentInboundCredential',
        seam: 'src/app-layer/usecases/a2a-peer-credentials.ts',
    },
    // A2A peer invitations (#3752, owner decisions 2026-11-11): created,
    // revoked and claimed in one file, so the single-use rule has one writer.
    peerInvitation: { table: 'PeerInvitation', seam: 'src/app-layer/usecases/peer-invitations.ts' },
    // A2A push notifications (#6123). The subscription decides where a push
    // goes and the outbox what is sent, so one file writes both, the one that
    // checks the URL against the peer's saved one and re-admits the peer
    // before every send. The trigger's INSERT is the database's, not code.
    a2aPushSubscription: { table: 'A2aPushSubscription', seam: 'src/app-layer/usecases/a2a-push.ts' },
    a2aPushDelivery: { table: 'A2aPushDelivery', seam: 'src/app-layer/usecases/a2a-push.ts' },
    // The tenant's own A2A signing key (owner decision 2026-10-19). One writer,
    // because it is the only place the seed is decrypted and the only place a
    // rotation can be refused to anybody but an OWNER.
    tenantA2aSigningKey: { table: 'TenantA2aSigningKey', seam: 'src/app-layer/usecases/a2a-signing-key.ts' },
    // The card's stored ML-DSA-65 signatures (post-quantum step 6, owner decision
    // 2026-12-07): written next to the key that made them, by the same module.
    tenantA2aCardSignature: { table: 'TenantA2aCardSignature', seam: 'src/app-layer/usecases/a2a-signing-key.ts' },
} as const;
type Delegate = keyof typeof SEAMS;

const WRITE_VERBS = 'create|createMany|createManyAndReturn|update|updateMany|updateManyAndReturn|upsert|delete|deleteMany';
const RAW_METHOD_RE = /\$(?:executeRawUnsafe|executeRaw|queryRawUnsafe|queryRaw)/g;
const SQL_MUTATORS = /\b(INSERT\s+INTO|UPDATE|DELETE\s+FROM|TRUNCATE|MERGE\s+INTO)\b/i;

interface Write {
    delegate: Delegate;
    detail: string;
}

/** The text of one raw statement, call or tagged-template form, bounded by its own delimiters. */
function rawStatementAfter(code: string, from: number): string {
    let i = from;
    while (i < code.length && /\s/.test(code[i])) i++;
    const open = code[i];
    if (open !== '(' && open !== '`') return '';
    if (open === '(') {
        let depth = 0;
        for (let j = i; j < code.length; j++) {
            if (code[j] === '(') depth++;
            else if (code[j] === ')' && --depth === 0) return code.slice(i, j + 1);
        }
        return code.slice(i);
    }
    for (let j = i + 1; j < code.length; j++) {
        if (code[j] === '\\') { j++; continue; }
        if (code[j] === '`') return code.slice(i, j + 1);
    }
    return code.slice(i);
}

export function findWrites(code: string): Write[] {
    const out: Write[] = [];
    for (const delegate of Object.keys(SEAMS) as Delegate[]) {
        // `\b…\s*\.` so `agentHarnessScan` does not also match `agentHarnessScanItem`.
        const re = new RegExp(`\\b${delegate}\\s*\\.\\s*(${WRITE_VERBS})\\s*\\(`, 'g');
        let m: RegExpExecArray | null;
        while ((m = re.exec(code)) !== null) out.push({ delegate, detail: `${delegate}.${m[1]}(` });
    }
    RAW_METHOD_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = RAW_METHOD_RE.exec(code)) !== null) {
        const stmt = rawStatementAfter(code, m.index + m[0].length);
        if (!SQL_MUTATORS.test(stmt)) continue;
        for (const [delegate, { table }] of Object.entries(SEAMS) as [Delegate, (typeof SEAMS)[Delegate]][]) {
            if (new RegExp(`["'\`\\s.]${table}["'\`\\s]`).test(stmt)) out.push({ delegate, detail: `${m[0]}(… ${table} …)` });
        }
    }
    return out;
}

describe('the harness tables have one write seam each', () => {
    const files = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] });
    const scanned = files.map((abs) => ({ rel: repoRelative(abs), writes: findWrites(codeOf(readFileSync(abs, 'utf8'))) }));

    it('scans the tree and finds exactly the seams writing', () => {
        expect(files.length).toBeGreaterThan(500);
        expect(scanned.filter((s) => s.writes.length > 0).map((s) => s.rel).sort()).toEqual([
            'src/app-layer/usecases/a2a-messages.ts',
            'src/app-layer/usecases/a2a-peer-credentials.ts',
            'src/app-layer/usecases/a2a-peer-kill.ts',
            'src/app-layer/usecases/a2a-push.ts',
            'src/app-layer/usecases/a2a-signing-key.ts',
            'src/app-layer/usecases/agent-harness-acceptance.ts',
            'src/app-layer/usecases/agent-harness-attribution.ts',
            'src/app-layer/usecases/agent-harness-estates.ts',
            'src/app-layer/usecases/agent-harness-scanner-keys.ts',
            'src/app-layer/usecases/agent-harness-scans.ts',
            'src/app-layer/usecases/agent-prober-keys.ts',
            'src/app-layer/usecases/agent-profiles.ts',
            'src/app-layer/usecases/agent-rule-scans.ts',
            'src/app-layer/usecases/agent-signing-directory.ts',
            'src/app-layer/usecases/agent-spending-authority.ts',
            'src/app-layer/usecases/peer-agents.ts',
            'src/app-layer/usecases/peer-invitations.ts',
            'src/app-layer/usecases/probe-approver-keys.ts',
            'src/app-layer/usecases/probe-runs.ts',
            'src/app-layer/usecases/tenant-skills.ts',
            'src/app-layer/usecases/third-party-app-scans.ts',
        ]);
    });

    it('no file outside its seam writes a harness table', () => {
        const trespassers = scanned.flatMap(({ rel, writes }) =>
            writes
                .filter((w) => SEAMS[w.delegate].seam !== rel)
                .map((w) => `${rel}: ${w.detail} — ${SEAMS[w.delegate].table} is written only by ${SEAMS[w.delegate].seam}`),
        );
        expect(trespassers).toEqual([]);
    });

    it('every seam actually writes its table', () => {
        const dead = (Object.keys(SEAMS) as Delegate[]).filter(
            (d) => !scanned.find((s) => s.rel === SEAMS[d].seam)?.writes.some((w) => w.delegate === d),
        );
        expect(dead).toEqual([]);
    });
});

describe('the detector is not vacuous', () => {
    it('catches a delegate write on any receiver, and tells a table from its prefix', () => {
        expect(findWrites('await tx.discoveredAgent.updateMany({ data })').map((w) => w.detail)).toEqual([
            'discoveredAgent.updateMany(',
        ]);
        expect(findWrites('await db.agentHarnessScanItem.createMany({ data })').map((w) => w.delegate)).toEqual([
            'agentHarnessScanItem',
        ]);
        // A delegate whose name EXTENDS another's is its own table, not its prefix's.
        expect(findWrites('await db.discoveredAgentAttribution.updateMany({ data })').map((w) => w.delegate)).toEqual([
            'discoveredAgentAttribution',
        ]);
    });

    it('catches raw SQL in both call forms and ignores a raw read', () => {
        expect(findWrites('await prisma.$executeRawUnsafe(`UPDATE "DiscoveredAgent" SET x = 1`)').map((w) => w.delegate)).toEqual([
            'discoveredAgent',
        ]);
        expect(findWrites('await prisma.$queryRaw`DELETE FROM "AgentHarnessAcceptance"`').map((w) => w.delegate)).toEqual([
            'agentHarnessAcceptance',
        ]);
        expect(findWrites('await prisma.$queryRaw`SELECT * FROM "AgentHarnessScan"`')).toEqual([]);
    });

    it('does not read a comment as a write', () => {
        expect(findWrites(codeOf('// db.agentHarnessScan.create({})\nconst x = 1;'))).toEqual([]);
    });
});
