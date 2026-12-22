/**
 * Whether a run still gives the figures it gave (Inflect Business P23): worked
 * out again from its own frozen inputs, rules and profile, whatever has
 * changed since. Reads only, and no brake stops it.
 */
import { runInTenantReadContext } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { PAYROLL_ENGINE_VERSION, type PayslipLine } from '@/lib/erp/payroll/types';
import { canonicalJson } from '@/lib/canonical-json';
import { assertPayrollRead } from './gate';
import {
    readPayRunInTx, recordPayRead, readRunContentInTx, readSlipsInTx, recalculateRunInTx, type RecalculatedSlip,
} from './run-records';
import { PAY_RUN_TX } from './runs';

export interface LineDifference {
    readonly key: string;
    /** In cents; null where that side has no such line. */
    readonly storedMinor: number | null;
    readonly againMinor: number | null;
}

export interface PayslipVerification {
    readonly employmentId: string;
    readonly same: boolean;
    readonly linesCompared: number;
    readonly differences: readonly LineDifference[];
}

export interface PayRunVerification {
    readonly runId: string;
    /** Every payslip, line, total and hash is reproduced. Never true over no payslip. */
    readonly reproduced: boolean;
    readonly rulesSame: boolean;
    readonly totalsSame: boolean;
    /** The engine that made the run is the one that just worked it out again. */
    readonly engineSame: boolean;
    readonly payslips: readonly PayslipVerification[];
}

function linesOf(s: RecalculatedSlip): PayslipVerification {
    const stored = new Map((s.stored.figures?.lines ?? []).map((l) => [l.key, l]));
    const again = new Map((s.again?.figures?.lines ?? []).map((l) => [l.key, l]));
    const keys = [...new Set([...stored.keys(), ...again.keys()])];
    const text = (l: PayslipLine | undefined) => (l ? canonicalJson(l) : null);
    const differences = keys.filter((k) => text(stored.get(k)) !== text(again.get(k))).map((key) => ({
        key, storedMinor: stored.get(key)?.amountMinor ?? null, againMinor: again.get(key)?.amountMinor ?? null,
    }));
    return { employmentId: s.stored.employmentId, same: s.same && differences.length === 0, linesCompared: keys.length, differences };
}

export async function verifyErpPayRun(ctx: RequestContext, runId: string): Promise<PayRunVerification> {
    await assertPayrollRead(ctx, 'ErpPayRun', runId);
    return runInTenantReadContext(ctx, async (db) => {
        const run = await readPayRunInTx(db, ctx, runId);
        const again = await recalculateRunInTx(
            db, ctx.tenantId, run, await readSlipsInTx(db, ctx.tenantId, run.id), await readRunContentInTx(db, ctx.tenantId, run.id),
        );
        const payslips = again.slips.map(linesOf);
        const reproduced = again.same && payslips.every((p) => p.same);
        await recordPayRead(db, ctx, 'ErpPayRun', run.id);
        return {
            runId: run.id, reproduced, rulesSame: again.rulesSame, totalsSame: again.totalsSame,
            engineSame: run.engineVersion === PAYROLL_ENGINE_VERSION, payslips,
        };
    }, PAY_RUN_TX);
}
