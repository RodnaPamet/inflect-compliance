/**
 * The agent register's edge verdicts, as the page asks them from a session's
 * membership claims: a write to the register API and a read of one agent's
 * register tabs. An AI admin is admitted to both, an Editor to neither, an
 * AUDITOR to the reads only where the edge lets it; a tenant absent from the
 * claims defers (admits) to the server-side gates, as at the edge.
 */
import { edgeAdmitsAgentAdminWrite, edgeAdmitsAgentTabReads } from '@/lib/agentic/agent-register-affordances';

const claims = (role: string) => ({ role: 'READER', memberships: [{ slug: 'acme', role }] });

describe('edgeAdmitsAgentAdminWrite', () => {
    it('admits OWNER, ADMIN and AI_ADMIN in the URL tenant and refuses EDITOR, READER and AUDITOR', () => {
        const verdicts = ['OWNER', 'ADMIN', 'AI_ADMIN', 'EDITOR', 'READER', 'AUDITOR'].map((role) =>
            edgeAdmitsAgentAdminWrite('acme', claims(role)),
        );
        expect(verdicts).toEqual([true, true, true, false, false, false]);
    });

    it('defers (admits) when the session carries no claims for the tenant, or none at all', () => {
        expect(edgeAdmitsAgentAdminWrite('acme', null)).toBe(true);
        expect(edgeAdmitsAgentAdminWrite('acme', {})).toBe(true);
        expect(edgeAdmitsAgentAdminWrite('acme', { role: 'ADMIN', memberships: [{ slug: 'other', role: 'ADMIN' }] })).toBe(true);
    });

    it('reads the membership of the URL tenant, not the primary role', () => {
        expect(edgeAdmitsAgentAdminWrite('acme', { role: 'OWNER', memberships: [{ slug: 'acme', role: 'EDITOR' }] })).toBe(false);
    });
});

describe('edgeAdmitsAgentTabReads', () => {
    it('admits OWNER, ADMIN and AI_ADMIN and refuses EDITOR and READER', () => {
        const verdicts = ['OWNER', 'ADMIN', 'AI_ADMIN', 'EDITOR', 'READER'].map((role) =>
            edgeAdmitsAgentTabReads('acme', 'agent-1', claims(role)),
        );
        expect(verdicts).toEqual([true, true, true, false, false]);
    });

    it('defers (admits) when the session carries no claims for the tenant, or none at all', () => {
        expect(edgeAdmitsAgentTabReads('acme', 'agent-1', undefined)).toBe(true);
        expect(edgeAdmitsAgentTabReads('acme', 'agent-1', { memberships: null })).toBe(true);
    });
});
