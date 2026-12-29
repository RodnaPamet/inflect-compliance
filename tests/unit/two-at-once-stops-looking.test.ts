/**
 * `untilWaiting` stops asking once the act it watches has ended. A question still
 * asked after its suite has ended makes Jest exit 1 although every test passed,
 * which stopped a merge queue on 2026-12-29 (#6937).
 */
import type { PrismaClient } from '@prisma/client';
import { untilWaiting } from '../helpers/two-at-once';

function databaseWhere(waiting: number) {
    const $queryRaw = jest.fn(async () => [{ waiting }]);
    return { prisma: { $queryRaw } as unknown as PrismaClient, $queryRaw };
}
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('untilWaiting', () => {
    it.each([
        ['done', () => pause(40)],
        ['refused', () => pause(40).then(() => Promise.reject(new Error('refused')))],
    ])('asks no more once the act is %s', async (_how, act) => {
        const { prisma, $queryRaw } = databaseWhere(0);
        const running = act();
        running.catch(() => undefined);
        await untilWaiting(prisma, 1, running);
        const asked = $queryRaw.mock.calls.length;
        await pause(120);
        expect($queryRaw).toHaveBeenCalledTimes(asked);
    });

    it('answers when somebody waits, whether or not the act has ended', async () => {
        const { prisma, $queryRaw } = databaseWhere(1);
        await untilWaiting(prisma, 1, pause(60));
        expect($queryRaw).toHaveBeenCalledTimes(1);
    });
});
