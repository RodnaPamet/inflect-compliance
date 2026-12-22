/**
 * What a membership's end says about what was given to it
 * (`usecases/membership-standing.ts`): what the audit row carries, and whose
 * auditor agents are looked at again. The clearing itself is proven against the
 * database in tests/integration/owner-grants-end-with-the-membership.test.ts.
 */
jest.mock('@/app-layer/usecases/auditor-independence', () => ({
    lockAuditorIndependence: jest.fn(),
    lockAuditorIndependenceAcross: jest.fn(),
    reconcileAuditorIndependenceInTx: jest.fn(),
}));

import { reconcileAuditorIndependenceInTx } from '@/app-layer/usecases/auditor-independence';
import {
    clearedCodes,
    reportAuditorsAcrossInTx,
    reportAuditorsOfEndedMembersInTx,
    standingClearedDetails,
    type HeldStanding,
} from '@/app-layer/usecases/membership-standing';
import { makeRequestContext } from '../helpers/make-context';

const held = (userId: string, over: Partial<HeldStanding> = {}): HeldStanding => ({
    tenantId: 'tenant-1',
    userId,
    restrictedAccess: [],
    lineOfDefence: null,
    moduleRoles: [],
    ...over,
});
const reconcile = jest.mocked(reconcileAuditorIndependenceInTx);
const db = {} as never;

beforeEach(() => jest.clearAllMocks());

describe('what the audit row says was cleared', () => {
    it('names the codes, and neither the person nor the workspace', () => {
        const standing = held('u-1', {
            restrictedAccess: ['erp.payroll_view'],
            lineOfDefence: 'SECOND',
            moduleRoles: [{ module: 'PM', role: 'ADMIN' }],
        });
        expect(standingClearedDetails(standing)).toEqual({
            standingCleared: {
                restrictedAccess: ['erp.payroll_view'],
                lineOfDefence: 'SECOND',
                moduleRoles: [{ module: 'PM', role: 'ADMIN' }],
            },
        });
    });

    it('says nothing when nothing was held', () => {
        expect(standingClearedDetails(undefined)).toEqual({});
        expect(clearedCodes(undefined)).toBeNull();
    });
});

describe('whose auditor agents are looked at again', () => {
    it('only the owners whose line of defence ended', async () => {
        const ctx = makeRequestContext('OWNER', { tenantId: 'tenant-1' });
        await reportAuditorsOfEndedMembersInTx(db, ctx, [
            held('no-line', { restrictedAccess: ['erp.bank_view'] }),
            held('second', { lineOfDefence: 'SECOND' }),
        ]);
        expect(reconcile.mock.calls).toEqual([
            [db, ctx, { trigger: 'OWNER_MEMBERSHIP_ENDED', ownerUserIds: ['second'] }],
        ]);
    });

    it('nobody when no line ended', async () => {
        await reportAuditorsOfEndedMembersInTx(db, makeRequestContext('OWNER'), [held('no-line')]);
        await reportAuditorsAcrossInTx(db, 'req-1', [held('no-line')]);
        expect(reconcile).not.toHaveBeenCalled();
    });

    it('an act of the organization reports in each workspace, as the platform and not as a person', async () => {
        await reportAuditorsAcrossInTx(db, 'req-1', [
            held('u-1', { tenantId: 'tenant-a', lineOfDefence: 'SECOND' }),
            held('u-1', { tenantId: 'tenant-b' }),
            held('u-1', { tenantId: 'tenant-c', lineOfDefence: 'FIRST' }),
        ]);
        expect(reconcile.mock.calls.map(([, ctx]) => [ctx.tenantId, ctx.actorType, ctx.requestId])).toEqual([
            ['tenant-a', 'JOB', 'req-1'],
            ['tenant-c', 'JOB', 'req-1'],
        ]);
    });
});
