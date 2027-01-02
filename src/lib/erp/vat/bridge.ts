/**
 * The register-to-ledger bridge (Inflect Business P17.3): why the return's net
 * tax and the ledger's movement on its VAT accounts differ, document by
 * document. Pure.
 *
 * Every posted line on a VAT control account in the period is in exactly one
 * group, and so is every entry the return reports, so the groups always add up
 * to both sides. A group whose sides differ needs a person's sign-off before
 * the return can be approved; nothing is netted away quietly.
 */
export const BRIDGE_GROUPS = [
    'MATCHED', 'TIMING', 'NON_DEDUCTIBLE', 'PARTIAL', 'PRIOR_CORRECTION', 'SELF_CHARGE', 'LEDGER_ONLY', 'UNEXPLAINED',
] as const;
export type BridgeGroupCode = (typeof BRIDGE_GROUPS)[number];

/** The reasons a person may sign a group off with. An unexplained group always needs written words too. */
export const BRIDGE_SIGNOFF_CODES: Readonly<Record<Exclude<BridgeGroupCode, 'MATCHED'>, readonly string[]>> = {
    TIMING: ['POSTED_IN_ANOTHER_PERIOD', 'NOT_YET_POSTED'],
    NON_DEDUCTIBLE: ['TAX_BELONGS_TO_COST'],
    PARTIAL: ['COEFFICIENT_APPLIED'],
    PRIOR_CORRECTION: ['CORRECTS_AN_EARLIER_PERIOD'],
    SELF_CHARGE: ['PROTOCOL_NOT_POSTED', 'NO_CREDIT_ON_PROTOCOL'],
    LEDGER_ONLY: ['SETTLEMENT', 'OPENING_BALANCE', 'RECLASSIFICATION'],
    UNEXPLAINED: ['REVIEWED_WITH_EXPLANATION'],
};
/** Every sign-off reason, once. */
export const BRIDGE_SIGNOFF_CODE_LIST: readonly string[] = [...new Set(Object.values(BRIDGE_SIGNOFF_CODES).flat())];

/** One journal's movement on the VAT accounts: credits less debits. */
export interface LedgerVatFact {
    readonly journalId: string;
    readonly journalNumber: number | null;
    /** The ERP document it came from, or null for a journal a person wrote. */
    readonly source: { readonly kind: 'SALES_DOCUMENT' | 'SUPPLIER_BILL'; readonly id: string } | null;
    readonly netMinor: number;
    /** It moved a bill's tax to the bill's cost. */
    readonly toCost?: boolean;
}

/** One reported entry's tax: what was charged and what is claimed. */
export interface BridgeEntryFact {
    readonly entryId: string;
    readonly source: { readonly kind: 'SALES_DOCUMENT' | 'SUPPLIER_BILL'; readonly id: string } | null;
    readonly outputMinor: number;
    readonly fullCreditMinor: number;
    readonly partialTaxMinor: number;
    readonly partialCreditMinor: number;
    readonly nonDeductibleMinor: number;
    readonly adjustmentMinor: number;
    readonly selfCharged: boolean;
    /** Its own period is an earlier one. */
    readonly corrects: boolean;
}

export interface BridgeItem {
    readonly entryId: string | null;
    readonly journalId: string | null;
    readonly journalNumber: number | null;
    readonly ledgerMinor: number;
    readonly returnMinor: number;
}

export interface BridgeGroup {
    readonly code: BridgeGroupCode;
    readonly ledgerMinor: number;
    readonly returnMinor: number;
    readonly differenceMinor: number;
    readonly items: readonly BridgeItem[];
}

export interface VatBridge {
    readonly ledgerMinor: number;
    readonly returnMinor: number;
    readonly differenceMinor: number;
    readonly groups: readonly BridgeGroup[];
    /** The groups a person must sign off. */
    readonly needsSignoff: readonly Exclude<BridgeGroupCode, 'MATCHED'>[];
}

function keyOf(source: { readonly kind: string; readonly id: string }): string {
    return `${source.kind}:${source.id}`;
}

/**
 * `netReturnMinor` is box 20 less box 40. The coefficient is applied to the
 * period's total, so the cent it leaves against the sum of the entries is part
 * of the PARTIAL group rather than lost.
 */
export function buildBridge(input: {
    readonly ledger: readonly LedgerVatFact[];
    readonly entries: readonly BridgeEntryFact[];
    /** Documents reported in another period, by `kind:id`. */
    readonly reportedElsewhere: ReadonlySet<string>;
    readonly netReturnMinor: number;
}): VatBridge {
    const items = new Map<BridgeGroupCode, BridgeItem[]>(BRIDGE_GROUPS.map((g) => [g, []]));
    const put = (code: BridgeGroupCode, item: BridgeItem) => items.get(code)?.push(item);

    const bySource = new Map<string, LedgerVatFact[]>();
    for (const fact of input.ledger) {
        if (!fact.source) {
            put('LEDGER_ONLY', { entryId: null, journalId: fact.journalId, journalNumber: fact.journalNumber, ledgerMinor: fact.netMinor, returnMinor: 0 });
            continue;
        }
        const key = keyOf(fact.source);
        bySource.set(key, [...(bySource.get(key) ?? []), fact]);
    }

    let returned = 0;
    for (const e of input.entries) {
        const credited = e.fullCreditMinor + e.partialCreditMinor + e.adjustmentMinor;
        const returnMinor = e.outputMinor - credited;
        returned += returnMinor;
        const key = e.source ? keyOf(e.source) : null;
        const facts = key ? bySource.get(key) ?? [] : [];
        if (key) bySource.delete(key);
        const ledgerMinor = facts.reduce((sum, f) => sum + f.netMinor, 0);
        const item: BridgeItem = {
            entryId: e.entryId, journalId: facts[0]?.journalId ?? null, journalNumber: facts[0]?.journalNumber ?? null, ledgerMinor, returnMinor,
        };
        const partialGap = e.partialTaxMinor - e.partialCreditMinor;
        const difference = returnMinor - ledgerMinor;
        if (difference === 0) put('MATCHED', item);
        else if (e.corrects) put('PRIOR_CORRECTION', item);
        else if (facts.length === 0) put(e.selfCharged ? 'SELF_CHARGE' : 'TIMING', item);
        else if (e.selfCharged) put('SELF_CHARGE', item);
        else if (partialGap !== 0 && difference === partialGap) put('PARTIAL', item);
        else if (e.nonDeductibleMinor !== 0 && difference === e.nonDeductibleMinor) put('NON_DEDUCTIBLE', item);
        else if (partialGap !== 0 && e.nonDeductibleMinor !== 0 && difference === partialGap + e.nonDeductibleMinor) {
            put('PARTIAL', { ...item, returnMinor: ledgerMinor + partialGap });
            put('NON_DEDUCTIBLE', { ...item, ledgerMinor: 0, returnMinor: e.nonDeductibleMinor });
        } else put('UNEXPLAINED', item);
    }

    for (const [key, facts] of bySource) {
        const code: BridgeGroupCode = input.reportedElsewhere.has(key) ? 'TIMING' : 'UNEXPLAINED';
        for (const f of facts) {
            put(f.toCost ? 'NON_DEDUCTIBLE' : code, { entryId: null, journalId: f.journalId, journalNumber: f.journalNumber, ledgerMinor: f.netMinor, returnMinor: 0 });
        }
    }

    const rounding = input.netReturnMinor - returned;
    if (rounding !== 0) put('PARTIAL', { entryId: null, journalId: null, journalNumber: null, ledgerMinor: 0, returnMinor: rounding });

    const groups = BRIDGE_GROUPS.map((code): BridgeGroup => {
        const rows = items.get(code) ?? [];
        const ledgerMinor = rows.reduce((sum, i) => sum + i.ledgerMinor, 0);
        const returnMinor = rows.reduce((sum, i) => sum + i.returnMinor, 0);
        return { code, ledgerMinor, returnMinor, differenceMinor: returnMinor - ledgerMinor, items: rows };
    }).filter((g) => g.items.length > 0);
    const ledgerMinor = groups.reduce((sum, g) => sum + g.ledgerMinor, 0);
    const returnMinor = groups.reduce((sum, g) => sum + g.returnMinor, 0);
    return {
        ledgerMinor, returnMinor, differenceMinor: returnMinor - ledgerMinor, groups,
        // Any item whose sides differ needs a person, also when a group's items happen to cancel out.
        needsSignoff: groups
            .filter((g) => g.code !== 'MATCHED' && g.items.some((i) => i.returnMinor !== i.ledgerMinor))
            .map((g) => g.code as Exclude<BridgeGroupCode, 'MATCHED'>),
    };
}
