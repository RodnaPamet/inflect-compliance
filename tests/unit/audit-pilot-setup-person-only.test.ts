/**
 * The pilot set-up is a PERSON's act (#3807). Since the page reaches it as the
 * signed-in owner, a request carrying an API key, an agent or a job context is
 * refused `OWNER_NOT_A_PERSON` before anything is read — the plans it would
 * write are set only by a person who owns the auditor
 * (`AUDIT_PROCEDURE_PLAN_OWNER_ONLY`), and an owner's own key is not them.
 */
const runInTenantContext = jest.fn(() => {
    throw new Error('read before the person check');
});
jest.mock('@/lib/db-context', () => ({ runInTenantContext }));

import { setUpAuditPilotAsOwner } from '@/app-layer/usecases/audit-pilot-setup';
import { makeRequestContext } from '../helpers/make-context';

describe('setUpAuditPilotAsOwner — a person, never a credential', () => {
    it.each([
        ['an API key', { apiKeyId: 'key_1' }],
        ['an agent', { agentId: 'agt_1' }],
        ['a job', { actorType: 'JOB' as const }],
    ])('refuses %s before any read', async (_label, over) => {
        const ctx = makeRequestContext('OWNER', over);
        for (const apply of [false, true]) {
            const r = await setUpAuditPilotAsOwner(ctx, { apply });
            expect(r).toMatchObject({ ok: false, refusal: 'OWNER_NOT_A_PERSON' });
        }
        expect(runInTenantContext).not.toHaveBeenCalled();
    });

    it('reads the membership for a signed-in person (the paired positive)', async () => {
        await expect(setUpAuditPilotAsOwner(makeRequestContext('OWNER'), { apply: false })).rejects.toThrow(
            'read before the person check',
        );
        expect(runInTenantContext).toHaveBeenCalledTimes(1);
    });
});

/**
 * WHOSE AUDITOR IT IS — #6173.
 *
 * The pilot used to register the auditor as the CALLER and read the caller's
 * line of defence, which made a sole-OWNER workspace unable to use it at all:
 * the owner must be SECOND line, and `setMembershipLineOfDefence` never writes
 * one's own membership, so with one OWNER nobody could declare it.
 *
 * `ownerUserId` names the member who is to own the agent. The caller still does
 * every write and still needs the keys for them; what moves is who is
 * accountable, and therefore whose line and independence are read.
 */
describe('whose auditor the pilot sets up', () => {
    const CALLER = 'user_caller';
    const NAMED = 'user_named';

    /** Records the membership `where`, then stops before anything else reads. */
    function recordLookup(membership: unknown, stop = false) {
        const seen: Array<Record<string, unknown>> = [];
        runInTenantContext.mockImplementation((async (_ctx: unknown, fn: (db: unknown) => unknown) =>
            fn({
                tenantMembership: {
                    findFirst: async (args: { where: Record<string, unknown> }) => {
                        seen.push(args.where);
                        if (stop) throw new Error('STOP after the membership read');
                        return membership;
                    },
                },
            })) as unknown as typeof runInTenantContext);
        return seen;
    }

    afterEach(() => {
        runInTenantContext.mockReset();
    });

    it('reads the CALLER when no owner is named', async () => {
        const seen = recordLookup(null, true);
        await expect(
            setUpAuditPilotAsOwner(makeRequestContext('OWNER', { userId: CALLER }), { apply: false }),
        ).rejects.toThrow('STOP after the membership read');
        expect(seen[0]).toMatchObject({ userId: CALLER });
    });

    it('reads the NAMED member when one is given', async () => {
        // The whole point: the line of defence and independence read belong to
        // the member who will own the agent, not to whoever is driving.
        const seen = recordLookup(null, true);
        await expect(
            setUpAuditPilotAsOwner(makeRequestContext('OWNER', { userId: CALLER }), { apply: false, ownerUserId: NAMED }),
        ).rejects.toThrow('STOP after the membership read');
        expect(seen[0]).toMatchObject({ userId: NAMED });
    });

    it('refuses a named owner who holds no membership, by its own name', async () => {
        recordLookup(null);
        const r = await setUpAuditPilotAsOwner(makeRequestContext('OWNER', { userId: CALLER }), {
            apply: false,
            ownerUserId: NAMED,
        });
        expect(r).toMatchObject({ ok: false, refusal: 'OWNER_NOT_A_MEMBER' });
    });

    it('still refuses a named owner who is not second line', async () => {
        // The control this change must not weaken: naming another member does
        // not get around the independence requirement, it only moves whose
        // membership answers it.
        recordLookup({ status: 'ACTIVE', lineOfDefence: 'FIRST', role: 'ADMIN' });
        const r = await setUpAuditPilotAsOwner(makeRequestContext('OWNER', { userId: CALLER }), {
            apply: false,
            ownerUserId: NAMED,
        });
        expect(r).toMatchObject({ ok: false, refusal: 'OWNER_NOT_SECOND_LINE' });
    });

    it('still refuses a credential even when it names a human owner', async () => {
        // A person drives it, whoever ends up owning the agent.
        const seen = recordLookup(null, true);
        const r = await setUpAuditPilotAsOwner(makeRequestContext('OWNER', { userId: CALLER, apiKeyId: 'key_1' }), {
            apply: false,
            ownerUserId: NAMED,
        });
        expect(r).toMatchObject({ ok: false, refusal: 'OWNER_NOT_A_PERSON' });
        expect(seen).toEqual([]);
    });
});
