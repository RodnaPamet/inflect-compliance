/**
 * Whether a run still gives the figures it gave (Inflect Business P23): worked
 * out again from its own frozen inputs, rules and profile, whatever has
 * changed since. Reads only, and no brake stops it.
 */
import { runInTenantReadContext } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { PAYROLL_ENGINE_VERSION, type PayslipLine } from '@/lib/erp/payroll/types';
import { canonicalJson } from '@/lib/canonical-json';
import { holdsMedicalView } from '../policy';
import { assertPayrollRead } from './gate';
import { withoutSicknessKeys } from './medical-redaction';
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
    /**
     * `REPRODUCED`: every payslip, line, total and hash, and never over no
     * payslip. `ENGINE_CHANGED`: another version of the calculation made the
     * run, so nothing was compared and nothing is said about its figures.
     */
    readonly outcome: 'REPRODUCED' | 'DIFFERENT' | 'ENGINE_CHANGED';
    /** Null where nothing was compared. */
    readonly rulesSame: boolean | null;
    readonly totalsSame: boolean | null;
    readonly payslips: readonly PayslipVerification[];
}

function linesOf(s: RecalculatedSlip, medical: boolean): PayslipVerification {
    const stored = new Map((s.stored.figures?.lines ?? []).map((l) => [l.key, l]));
    const again = new Map((s.again?.figures?.lines ?? []).map((l) => [l.key, l]));
    const keys = [...new Set([...stored.keys(), ...again.keys()])];
    const text = (l: PayslipLine | undefined) => (l ? canonicalJson(l) : null);
    const differences = keys.filter((k) => text(stored.get(k)) !== text(again.get(k))).map((key) => ({
        key, code: (stored.get(key) ?? again.get(key))?.code ?? '', storedMinor: stored.get(key)?.amountMinor ?? null, againMinor: again.get(key)?.amountMinor ?? null,
    }));
    return {
        employmentId: s.stored.employmentId, same: s.same && differences.length === 0, linesCompared: keys.length,
        differences: (medical ? differences : withoutSicknessKeys(differences)).map(({ code: _code, ...d }) => d),
    };
}

export async function verifyErpPayRun(ctx: RequestContext, runId: string): Promise<PayRunVerification> {
    await assertPayrollRead(ctx, 'ErpPayRun', runId);
    return runInTenantReadContext(ctx, async (db) => {
        const run = await readPayRunInTx(db, ctx, runId);
        if (run.engineVersion !== PAYROLL_ENGINE_VERSION) return { runId: run.id, outcome: 'ENGINE_CHANGED', rulesSame: null, totalsSame: null, payslips: [] };
        const again = await recalculateRunInTx(
            db, ctx.tenantId, run, await readSlipsInTx(db, ctx.tenantId, run.id), await readRunContentInTx(db, ctx.tenantId, run.id),
        );
        const payslips = again.slips.map((s) => linesOf(s, holdsMedicalView(ctx)));
        const reproduced = again.same && payslips.every((p) => p.same);
        await recordPayRead(db, ctx, 'ErpPayRun', run.id);
        return {
            runId: run.id, outcome: reproduced ? 'REPRODUCED' : 'DIFFERENT', rulesSame: again.rulesSame, totalsSame: again.totalsSame, payslips,
        };
    }, PAY_RUN_TX);
}
