/**
 * The agent register's edge verdicts, as the page asks them from a session's
 * membership claims: a write to the register API and a read of one agent's
 * register tabs, and the Memory page's reads, deletes and adds. An AI admin is admitted to both, an Editor to neither, an
 * AUDITOR to the reads only where the edge lets it; a tenant absent from the
 * claims defers (admits) to the server-side gates, as at the edge.
 */
import {
    agentMemoryAffordances,
    edgeAdmitsAgentAdminWrite,
    edgeAdmitsAgentMemory,
    edgeAdmitsAgentTabReads,
} from '@/lib/agentic/agent-register-affordances';
import { makeRequestContext } from '../../helpers/make-context';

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

describe('edgeAdmitsAgentMemory', () => {
    // The real middleware's own gate, over every membership role a custom role can sit on.
    it.each(['GET', 'DELETE', 'POST'] as const)('%s: admits OWNER, ADMIN and AI_ADMIN and no other membership', (method) => {
        const verdicts = Object.fromEntries(
            ['OWNER', 'ADMIN', 'AI_ADMIN', 'EDITOR', 'READER', 'AUDITOR', 'EXTERNAL_AUDITOR', 'CLIENT'].map((role) => [
                role,
                edgeAdmitsAgentMemory('acme', claims(role), method),
            ]),
        );
        expect(verdicts).toEqual({
            OWNER: true,
            ADMIN: true,
            AI_ADMIN: true,
            EDITOR: false,
            READER: false,
            AUDITOR: false,
            EXTERNAL_AUDITOR: false,
            CLIENT: false,
        });
    });

    it('defers (admits) when the session carries no claims for the tenant', () => {
        expect(edgeAdmitsAgentMemory('acme', { memberships: [{ slug: 'other', role: 'READER' }] }, 'GET')).toBe(true);
    });
});

describe('agentMemoryAffordances', () => {
    const ctxWith = (view: boolean, manage: boolean) => {
        const ctx = makeRequestContext('ADMIN');
        return { ...ctx, appPermissions: { ...ctx.appPermissions, agent_memory: { view, manage, recall: true } } };
    };

    it('needs the key AND the edge, each for its own act', () => {
        expect(agentMemoryAffordances(ctxWith(true, true), 'acme', claims('ADMIN'))).toEqual({ canRead: true, canManage: true, canAdd: true });
        expect(agentMemoryAffordances(ctxWith(true, false), 'acme', claims('ADMIN'))).toEqual({ canRead: true, canManage: false, canAdd: false });
        expect(agentMemoryAffordances(ctxWith(false, false), 'acme', claims('ADMIN'))).toEqual({ canRead: false, canManage: false, canAdd: false });
        // A custom role granting both keys on another membership opens nothing.
        for (const role of ['EDITOR', 'READER', 'AUDITOR']) {
            expect(agentMemoryAffordances(ctxWith(true, true), 'acme', claims(role))).toEqual({ canRead: false, canManage: false, canAdd: false });
        }
    });
});
