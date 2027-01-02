/**
 * What the assets that left in a year do to its corporate tax (Inflect
 * Business P35). The books take out what an asset was still carried at (чл. 66,
 * ал. 1) and tax what it had left to write off (ал. 2).
 *
 * An asset's tax plan ends at the start of the month it leaves (чл. 60, ал. 2).
 * The register charges that month before the asset can leave, so the charge is
 * counted in the tax value here. The tax is the same either way; the two rows
 * of the return are not.
 */
import type { EventContent } from '../assets/events';
import { taxPlanAfterDisposal } from '../assets/tax-ruleset';

const ZERO = BigInt(0);

export interface AssetLeft {
    readonly assetId: string;
    /** The month it left. */
    readonly periodCode: string;
    readonly disposal: Pick<NonNullable<EventContent['disposal']>, 'carryingMinor' | 'taxCarryingMinor'>;
}
export interface TaxCharge { readonly assetId: string; readonly periodCode: string; readonly amountMinor: bigint }

export interface DisposalTax {
    readonly carryingMinor: bigint;
    /** With the months' own charges that `moved` names. */
    readonly taxValueMinor: bigint;
    readonly moved: readonly TaxCharge[];
    readonly movedMinor: bigint;
    /** Left when the books had written them off in full: tax goes on, and nothing is deducted at once. */
    readonly goesOn: ReadonlyArray<{ readonly assetId: string; readonly amountMinor: bigint }>;
}

export function disposalTax(left: readonly AssetLeft[], charges: readonly TaxCharge[]): DisposalTax {
    const ended = left.filter((l) => taxPlanAfterDisposal(l.disposal) === 'ENDS');
    const leftIn = new Map(ended.map((l) => [l.assetId, l.periodCode]));
    const moved = charges.filter((c) => c.periodCode >= (leftIn.get(c.assetId) ?? '9999-99') && c.amountMinor !== ZERO);
    const movedMinor = moved.reduce((n, m) => n + m.amountMinor, ZERO);
    return {
        carryingMinor: left.reduce((n, l) => n + BigInt(l.disposal.carryingMinor), ZERO),
        taxValueMinor: ended.reduce((n, l) => n + BigInt(l.disposal.taxCarryingMinor), movedMinor),
        moved, movedMinor,
        goesOn: left.filter((l) => !leftIn.has(l.assetId)).map((l) => ({ assetId: l.assetId, amountMinor: BigInt(l.disposal.taxCarryingMinor) })),
    };
}
