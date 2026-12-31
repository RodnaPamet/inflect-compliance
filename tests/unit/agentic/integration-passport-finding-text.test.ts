/**
 * What a passport finding says happened, and which audit entries it cites for
 * it: only entries about the very item that moved, at most ten of them, and a
 * long or missing value in a form a person can read.
 */
import { weeklyPeriod } from '@/lib/agentic/evidence-artefact';
import { buildPassportBundle, passportDigest, type IntegrationPassport } from '@/lib/agentic/integration-passport';
import {
    planPassportFindings,
    type PassportAuditEntry,
    type PassportEventCode,
    type PassportPlanInput,
} from '@/lib/agentic/integration-passport-drift';

const CONN = 'cmconnpassport00000000001';
const TOOL = `mcp__${CONN}__disable_user`;
const W41 = weeklyPeriod(new Date('2026-10-11T05:45:00.000Z'));
const W42 = weeklyPeriod(new Date('2026-10-18T05:45:00.000Z'));
const EMITTED = new Date('2026-10-11T05:45:30.000Z');
const SINCE = `in the window since ${EMITTED.toISOString()}`;

function passport(over: Partial<Omit<IntegrationPassport, 'digest'>> = {}): IntegrationPassport {
    const members: Omit<IntegrationPassport, 'digest'> = {
        connectionId: CONN,
        name: 'Directory',
        endpoint: { origin: 'https://mcp.example.test', urlDigest: 'digest-1' },
        enabled: true,
        grantKind: 'app-only',
        scope: { stored: 'api://a/.default', effective: 'api://a/.default', defaulted: false },
        audience: ['api://a'],
        pinnedTools: [],
        grantedAgents: [],
        writeRung: { mode: 'DRY_RUN', storedUnrecognised: null, since: null },
        priorStatePairings: [],
        parameterSets: [],
        owner: { userId: 'usr_owner', accountable: true },
        lastValidated: { at: '2026-10-01T10:00:00.000Z', status: 'ok' },
        ...over,
    };
    return { ...members, digest: passportDigest(members) };
}

const pin = (over: Partial<IntegrationPassport['pinnedTools'][number]> = {}) => ({
    toolName: TOOL, descriptionHash: 'd1', schemaHash: 's1', manifestHash: 'm1', annotationsHash: 'a1', revision: 1,
    approvalSource: 'APPROVED', approvedByUserId: 'usr_approver', approvedAt: '2026-10-02T08:00:00.000Z',
    previousManifestHash: null, declaresWrite: null, ...over,
});

const parameterSet = (id: string, revision: number) => ({
    id, toolName: TOOL, label: 'default', revision, parametersHash: `p${revision}`, approvalSource: 'APPROVED',
    approvedByUserId: 'usr_owner', targetPopulation: 'ACTIVE_EMPLOYEES', pending: false,
});

function audit(id: string, over: Partial<PassportAuditEntry> = {}): PassportAuditEntry {
    return {
        id, action: 'INTEGRATION_CONNECTION_UPDATED', entity: 'IntegrationConnection', entityId: CONN, userId: 'usr_admin',
        createdAt: new Date('2026-10-14T12:00:00.000Z'), detailsJson: {}, metadataJson: null, ...over,
    };
}

function plan(before: IntegrationPassport, after: IntegrationPassport, over: Partial<PassportPlanInput> = {}) {
    return planPassportFindings({
        period: W42,
        current: [after],
        prior: { status: 'VERIFIED', bundle: buildPassportBundle(W41, [before]), emittedAt: EMITTED },
        citations: [],
        citationsTruncated: false,
        notEvidenced: [],
        ...over,
    });
}

/** The one finding of `code`, for one connection between two weeks. */
function finding(code: PassportEventCode, before: IntegrationPassport, after: IntegrationPassport, citations: PassportAuditEntry[] = []) {
    const found = plan(before, after, { citations }).assert.filter((f) => f.code === code);
    expect(found).toHaveLength(1);
    return found[0];
}

describe('a changed scope and audience', () => {
    const none = passport({ scope: { stored: null, effective: 'offline_access', defaulted: true }, audience: [] });

    it('says which side was a default nobody typed', () => {
        expect(finding('EFFECTIVE_SCOPE_CHANGED', none, passport()).description).toContain(
            'changed: offline_access (defaulted) → api://a/.default.',
        );
        expect(finding('EFFECTIVE_SCOPE_CHANGED', passport(), none).description).toContain(
            'changed: api://a/.default → offline_access (defaulted).',
        );
    });

    it('tells an audience of nothing from one that is not known', () => {
        expect(finding('AUDIENCE_CHANGED', passport(), none).description).toContain('changed: [api://a] → (empty).');
        expect(finding('AUDIENCE_CHANGED', none, passport({ audience: 'unknown' })).description).toContain(
            'changed: (empty) → unknown.',
        );
    });

    it('repeats at most 512 characters of a value', () => {
        const long = passport({ audience: [`api://${'x'.repeat(2_000)}`] });
        const [, shown] = /→ \[(.*?)\]/.exec(finding('AUDIENCE_CHANGED', passport(), long).description) ?? [];
        expect(shown).toHaveLength(512);
        expect(shown.endsWith('x…')).toBe(true);
    });
});

describe('a changed pin', () => {
    const changed = (from: boolean | null, to: boolean | null) =>
        finding(
            'PIN_CHANGED',
            passport({ pinnedTools: [pin({ declaresWrite: from })] }),
            passport({ pinnedTools: [pin({ declaresWrite: to, revision: 2 })] }),
        ).description;

    it('says what the write declaration became, one nobody recorded included', () => {
        expect(changed(null, true)).toContain('Write declaration: not recorded → declares a write.');
        expect(changed(false, null)).toContain('Write declaration: read-only → not recorded.');
        expect(changed(true, false)).toContain('Redeclared read-only: the tool leaves the external write ladder.');
        expect(changed(true, true)).not.toContain('declaration');
    });

    it('is a baseline until a person approves it, and closes on an approval nobody is named for', () => {
        const at = (over: Parameters<typeof pin>[0]) => plan(passport(), passport({ pinnedTools: [pin(over)] }));
        const baseline = at({ approvalSource: 'BASELINE' }).assert.find((f) => f.code === 'PIN_BASELINE');
        expect(baseline).toMatchObject({ severity: 'HIGH', type: 'NONCONFORMITY' });
        expect(at({ approvedByUserId: null }).resolve).toContainEqual({
            sourceRef: baseline?.sourceRef,
            because: 'pin approved at revision 1 by unrecorded',
        });
        // A source this build does not know is neither: it opens nothing and closes nothing.
        const unknown = at({ approvalSource: 'IMPORTED' });
        expect(unknown.assert.some((f) => f.code === 'PIN_BASELINE')).toBe(false);
        expect(unknown.resolve.some((r) => r.sourceRef === baseline?.sourceRef)).toBe(false);
    });
});

describe('what is cited', () => {
    const disabled = (citations: PassportAuditEntry[]) =>
        finding('CONNECTION_DISABLED', passport(), passport({ enabled: false }), citations).description;

    it('lists ten entries and counts the rest, a change by no person as system', () => {
        const entries = Array.from({ length: 12 }, (_, i) => audit(`aud_${i}`, i === 0 ? { userId: null } : {}));
        const text = disabled(entries);
        expect(text).toContain(`Audit entries ${SINCE}: aud_0 INTEGRATION_CONNECTION_UPDATED by system at `);
        expect(text).toContain('aud_9 ');
        expect(text).not.toContain('aud_10 ');
        expect(text).toContain('(+2 more).');
        expect(disabled(entries.slice(0, 10))).not.toContain('more)');
    });

    it('names, for a parameter set, only the entries about that set', () => {
        const entry = (id: string, over: Partial<PassportAuditEntry> = {}) =>
            audit(id, { action: 'EXTERNAL_TOOL_PARAMETERS_APPROVED', entity: 'ExternalToolParameterSet', entityId: 'set_1', ...over });
        const text = finding(
            'PARAMETER_SET_REVISED',
            passport({ parameterSets: [parameterSet('set_1', 1)] }),
            passport({ parameterSets: [parameterSet('set_1', 2)] }),
            [
                entry('aud_this'),
                entry('aud_other_set', { entityId: 'set_2' }),
                entry('aud_other_record', { entity: 'IntegrationConnection' }),
                entry('aud_other_act', { action: 'MCP_TOOL_MANIFEST_APPROVED' }),
            ],
        ).description;
        expect(text).toContain('moved from revision 1 to 2: parametersHash p1 → p2');
        expect(text).toContain(`${SINCE}: aud_this EXTERNAL_TOOL_PARAMETERS_APPROVED by usr_admin at 2026-10-14T12:00:00.000Z.`);
        expect(text).not.toContain('aud_other');
    });

    it('names, for an agent’s grant, only the entries about that agent and tool', () => {
        const entry = (id: string, over: Partial<PassportAuditEntry> = {}) =>
            audit(id, {
                action: 'AGENT_TOOL_REVOKED', entity: 'RegisteredAgent', entityId: 'agt_1',
                detailsJson: { before: { toolName: TOOL } }, ...over,
            });
        const text = finding(
            'GRANT_REMOVED',
            passport({ grantedAgents: [{ agentId: 'agt_1', toolName: TOOL, grantedByUserId: 'usr_granter', createdAt: '2026-10-03T08:00:00.000Z' }] }),
            passport(),
            [entry('aud_this'), entry('aud_other_agent', { entityId: 'agt_2' }), entry('aud_no_tool', { detailsJson: 'x' })],
        ).description;
        expect(text).toContain('aud_this AGENT_TOOL_REVOKED');
        expect(text).not.toMatch(/aud_other_agent|aud_no_tool/);
    });
});

it('an owner who is no longer a member is named as such, and owns no finding', () => {
    const left = passport({ owner: { userId: 'usr_left', accountable: false } });
    const changed = finding('OWNER_CHANGED', passport(), left);
    expect(changed.description).toContain('usr_owner → usr_left, who holds no active membership of this tenant.');
    expect(changed.assigneeUserId).toBeNull();
    const kept = finding('OWNER_CHANGED', passport(), passport({ owner: { userId: 'usr_new', accountable: true } }));
    expect(kept.description).toContain('usr_owner → usr_new. ');
    expect(kept.assigneeUserId).toBe('usr_new');
});

it('a title carries a short connection id whole, and the end of a long one', () => {
    const title = (connectionId: string) =>
        finding('CONNECTION_DISABLED', passport({ connectionId }), passport({ connectionId, enabled: false })).title;
    expect(title('conn-1')).toMatch(/\(conn-1\)$/);
    expect(title(CONN)).toMatch(/\(…00000001\)$/);
});
