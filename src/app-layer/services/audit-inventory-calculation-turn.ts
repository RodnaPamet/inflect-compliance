/**
 * WHOSE TURN IT IS TO CALCULATE (Infleqt Audit 7c). Three locks, each for its own thing:
 *
 *   - One calculation or draw at a time in a workspace. It also keeps the numbers of
 *     the runs apart.
 *   - A large one is as heavy as an import, so the two never run side by side, and
 *     neither runs in the quiet hours. It takes its own place first and then asks,
 *     under the lock of the imports' turns, whether one is at work; an import that
 *     asks for its turn looks at that place. So whichever comes second sees the first.
 *     When both come at once, one of them tries again.
 *   - The audit is not held here at all: that is for the end, for milliseconds.
 *
 * Nobody waits in line. Whoever finds it taken is told what they wait for.
 */
import type { PrismaTx } from '@/lib/db-context';
import { prisma } from '@/lib/prisma';
import { ConflictError } from '@/lib/errors/types';
import { CALCULATIONS_AN_HOUR, CALCULATION_TRANSACTION_MS, LARGE_CALCULATION_ROWS } from '@/lib/audit-inventory/runs';
import { AuditDatasetRepository } from '../repositories/AuditDatasetRepository';
import { AuditInventoryReadRepository } from '../repositories/AuditInventoryReadRepository';
import { AuditInventoryRunRepository } from '../repositories/AuditInventoryRunRepository';
import type { RequestContext } from '../types';
import { pausedUntil } from './audit-dataset-pause';

const HOUR = 3_600_000;

/** `rows`: of the datasets it reads, together. Everything taken is held until the caller's transaction ends. */
export async function takeCalculationTurn(db: PrismaTx, ctx: RequestContext, rows: number): Promise<void> {
    if (!(await AuditInventoryReadRepository.takeDrawTurn(db, ctx))) {
        throw new ConflictError('Another calculation is running in this workspace. Try again in a minute.', { reason: 'CALCULATION_WAITS', waitsFor: 'ANOTHER_CALCULATION' });
    }
    const made = await AuditInventoryRunRepository.madeSince(db, ctx, new Date(Date.now() - HOUR), CALCULATIONS_AN_HOUR);
    if (made.length >= CALCULATIONS_AN_HOUR) {
        const after = new Date(made[0]!.getTime() + HOUR).toISOString();
        throw new ConflictError(`This workspace made ${CALCULATIONS_AN_HOUR} calculations in the last hour. Try again later.`, { reason: 'CALCULATION_WAITS', waitsFor: 'HOUR_IS_FULL', after });
    }
    if (rows <= LARGE_CALCULATION_ROWS) return;

    if (!(await AuditDatasetRepository.takeCalculationPlace(db))) {
        throw new ConflictError('Another large calculation is running. Try again in a minute.', { reason: 'CALCULATION_WAITS', waitsFor: 'ANOTHER_CALCULATION' });
    }
    const { paused, working } = await prisma.$transaction(async (owner) => {
        await AuditDatasetRepository.lockTurns(owner);
        return { paused: pausedUntil(CALCULATION_TRANSACTION_MS), working: (await AuditDatasetRepository.countTurns(owner)).working };
    });
    if (paused !== null) {
        const after = paused.toISOString();
        throw new ConflictError('Large calculations do not run between 00:00 and 05:30 UTC. Try again after that.', { reason: 'CALCULATION_WAITS', waitsFor: 'QUIET_HOURS', after });
    }
    if (working > 0) {
        throw new ConflictError('Client data is being imported or added up. Your calculation can start when that ends.', { reason: 'CALCULATION_WAITS', waitsFor: 'CLIENT_DATA' });
    }
}
