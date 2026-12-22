/**
 * What a payroll reader without the medical key sees of somebody's sickness
 * (Inflect Business P23). Pay cannot be explained without the sick-pay step,
 * so the step stays with its days and its amount. When the sickness began, the
 * absence it came from and everything else read of it are left out. Pure.
 */
import type { PayrollInput, PayslipLine } from '@/lib/erp/payroll/types';
import type { FiguresChange } from './comparison';

const SICK_PAY = 'EMPLOYER_SICK_PAY';

/** Sick-pay steps numbered in order: their stored key says the day the sickness began. */
export function withoutSicknessKeys<T extends { readonly key: string; readonly code: string }>(lines: readonly T[]): T[] {
    let n = 0;
    return lines.map((l) => (l.code === SICK_PAY ? { ...l, key: `sick-pay:${++n}` } : l));
}

export function withoutSicknessDetail(lines: readonly PayslipLine[]): PayslipLine[] {
    return withoutSicknessKeys(lines).map((l) => {
        if (l.code !== SICK_PAY) return l;
        const { onsetOn: _onset, ...operands } = l.operands;
        return { ...l, sourceId: null, operands };
    });
}

/** A comparison between two months, its sick-pay steps named without their day. Compare first: the day is what matches them. */
export const withoutSicknessChanges = (change: FiguresChange): FiguresChange => ({ ...change, lines: withoutSicknessKeys(change.lines) });

export type WithheldInput = Omit<PayrollInput, 'sickness'>;

export function withoutSicknessInput(input: PayrollInput): WithheldInput {
    const { sickness: _sickness, ...rest } = input;
    return rest;
}
