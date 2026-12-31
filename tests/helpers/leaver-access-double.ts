/**
 * For a unit suite about another rule of an act that ends a membership: the
 * person leaves nothing behind, and whoever makes a key is an active member.
 * Both are proved on a real database in
 * tests/integration/leaver-keys-and-links.test.ts.
 */
import { strictMock } from './strict-mock';

export const leavesNothing = () =>
    strictMock('@/app-layer/usecases/leaver-access', jest.requireActual('@/app-layer/usecases/leaver-access'), {
        stopLeaverAccessInTx: async () => [],
        isActiveMemberLocked: async () => true,
        recordStoppedAccess: async () => undefined,
        recordStoppedAccessAcross: async () => undefined,
    });

export const anActiveMaker = () =>
    strictMock('@/app-layer/usecases/active-maker', jest.requireActual('@/app-layer/usecases/active-maker'), {
        lockActiveMaker: async () => undefined,
    });
