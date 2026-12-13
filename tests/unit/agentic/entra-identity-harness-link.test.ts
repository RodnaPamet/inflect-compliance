/**
 * Microsoft Agent 365 Step 4 (owner decision 2026-12-13): the Entra agent
 * identities Inflect created become the register's second record of which
 * discovered agent a register row is. The pure decision; the ingest's wiring is
 * tests/integration/agent-entra-identity-harness-link.test.ts.
 */
import { registerClaimsFor, reportedObjectIds, type OwnEntraIdentityRow } from '@/lib/agentic/entra-identity-harness-link';

const OID = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
const OID2 = '9a1b2c3d-0000-4000-8000-00000000abcd';
const sp = (oid: string) => `entra:sp:${oid}`;

const row = (over: Partial<OwnEntraIdentityRow> = {}): OwnEntraIdentityRow => ({
    registeredAgentId: 'agent-a',
    entraObjectId: OID,
    agentStatus: 'ACTIVE',
    agentDeleted: false,
    ...over,
});

describe('reportedObjectIds', () => {
    it('maps each Entra object id to the discoveredId that names it, lower-cased, and ignores other ids', () => {
        const m = reportedObjectIds([sp(OID.toUpperCase()), 'okta:app:x', 'entra:sp:not-a-guid']);
        expect([...m]).toEqual([[OID, sp(OID.toUpperCase())]]);
    });

    it('drops an object id two of the report\'s ids name: which one the identity is would be a guess', () => {
        expect(reportedObjectIds([sp(OID), sp(OID.toUpperCase())]).size).toBe(0);
    });

    it('keeps an object id reported twice under the same spelling', () => {
        expect(reportedObjectIds([sp(OID), sp(OID)]).get(OID)).toBe(sp(OID));
    });
});

describe('registerClaimsFor', () => {
    it('an ACTIVE identity of a live, linkable agent claims the principal it names', () => {
        const r = registerClaimsFor([sp(OID.toUpperCase())], new Map(), [row()]);
        expect(r.claims.get(sp(OID.toUpperCase()))).toEqual({ registeredAgentId: 'agent-a', status: 'ACTIVE', deleted: false });
        expect([...r.byIdentity]).toEqual([sp(OID.toUpperCase())]);
        expect(r.conflicts).toEqual([]);
    });

    it('matches the stored object id case-insensitively', () => {
        const r = registerClaimsFor([sp(OID)], new Map(), [row({ entraObjectId: OID.toUpperCase() })]);
        expect(r.claims.get(sp(OID))?.registeredAgentId).toBe('agent-a');
    });

    it('claims nothing for a principal the scan does not report', () => {
        const r = registerClaimsFor([sp(OID2)], new Map(), [row()]);
        expect(r.claims.size).toBe(0);
        expect(r.byIdentity.size).toBe(0);
    });

    it.each([
        ['RETIRED', false],
        ['ACTIVE', true],
    ])('an agent with status %s (soft-deleted: %s) does not claim, under the intake\'s own allowlist', (status, deleted) => {
        const r = registerClaimsFor([sp(OID)], new Map(), [row({ agentStatus: status, agentDeleted: deleted })]);
        expect(r.claims.size).toBe(0);
    });

    it('DRAFT and SUSPENDED agents claim, as an intake row would', () => {
        for (const status of ['DRAFT', 'SUSPENDED']) {
            expect(registerClaimsFor([sp(OID)], new Map(), [row({ agentStatus: status })]).claims.size).toBe(1);
        }
    });

    it('keeps the intake\'s claim when both records name the same row', () => {
        const intake = new Map([[sp(OID), { registeredAgentId: 'agent-a', status: 'DRAFT', deleted: false }]]);
        const r = registerClaimsFor([sp(OID)], intake, [row()]);
        expect(r.claims.get(sp(OID))).toEqual({ registeredAgentId: 'agent-a', status: 'DRAFT', deleted: false });
        expect(r.byIdentity.size).toBe(0);
        expect(r.conflicts).toEqual([]);
    });

    it('when the intake and the identity name different live rows, neither claims, and the conflict is returned', () => {
        const intake = new Map([[sp(OID), { registeredAgentId: 'agent-b', status: 'ACTIVE', deleted: false }]]);
        const r = registerClaimsFor([sp(OID)], intake, [row()]);
        expect(r.claims.has(sp(OID))).toBe(false);
        expect(r.conflicts).toEqual([
            { discoveredId: sp(OID), identityRegisteredAgentId: 'agent-a', intakeRegisteredAgentId: 'agent-b' },
        ]);
    });

    it('an intake claim that cannot link gives way to the identity\'s', () => {
        const intake = new Map([[sp(OID), { registeredAgentId: 'agent-b', status: 'RETIRED', deleted: false }]]);
        const r = registerClaimsFor([sp(OID)], intake, [row()]);
        expect(r.claims.get(sp(OID))?.registeredAgentId).toBe('agent-a');
        expect(r.byIdentity.has(sp(OID))).toBe(true);
        expect(r.conflicts).toEqual([]);
    });

    it('two identity rows naming one object id for different agents claim nothing', () => {
        const r = registerClaimsFor([sp(OID)], new Map(), [row(), row({ registeredAgentId: 'agent-b' })]);
        expect(r.claims.size).toBe(0);
        expect(r.conflicts).toEqual([]);
    });

    it('leaves every other intake claim as it was', () => {
        const other = { registeredAgentId: 'agent-z', status: 'ACTIVE', deleted: false };
        const r = registerClaimsFor([sp(OID), 'okta:app:z'], new Map([['okta:app:z', other]]), [row()]);
        expect(r.claims.get('okta:app:z')).toBe(other);
        expect(r.claims.size).toBe(2);
    });
});
