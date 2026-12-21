/**
 * CRM's migration contract (Inflect Business P13.1), `inflect-crm-migration/1`.
 *
 * The scoped, versioned API a workspace's CRM is moved through: a client reads
 * every kind page by page (`GET …/crm/migration/export`), and reads the
 * server's own reconciliation figures once (`GET …/crm/migration/summary`).
 * The figures are counted by the database, independently of the pages; a
 * client recomputes the same figures from the rows it received
 * (`summarizeCrmMigrationRows`) and compares the two (`compareCrmMigrationSummaries`).
 * Any difference names what to look at: a count, an owner's share, a currency
 * total, the stored documents or the timeline's links. A migration is complete
 * only when there is none.
 *
 * Pure: no database and no server import, so a migration tool, a test and the
 * usecase share one definition of every figure.
 *
 * ═══ WHAT `/1` HOLDS ═══
 *
 * The six record kinds of the owner export (`inflect-crm-export/1`), and two
 * more: `timeline-links` (which record each timeline fact names, its kind and
 * time, never its text) and `documents` (each stored quote document: revision,
 * language, size and SHA-256, never its bytes). A later contract adds a kind,
 * never a column to an existing one.
 */

export const CRM_MIGRATION_CONTRACT = 'inflect-crm-migration/1';

export const CRM_MIGRATION_KINDS = [
    'accounts',
    'people',
    'account-people',
    'leads',
    'deals',
    'quote-revisions',
    'timeline-links',
    'documents',
] as const;
export type CrmMigrationKind = (typeof CRM_MIGRATION_KINDS)[number];

export function isCrmMigrationKind(value: string): value is CrmMigrationKind {
    return (CRM_MIGRATION_KINDS as readonly string[]).includes(value);
}

/** The kinds whose rows name an owner, and so are counted per owner. */
export const CRM_MIGRATION_OWNED_KINDS = ['accounts', 'people', 'leads', 'deals'] as const;
export type CrmMigrationOwnedKind = (typeof CRM_MIGRATION_OWNED_KINDS)[number];

/** The owner key a row with no owner is counted under. */
export const CRM_MIGRATION_NO_OWNER = '-';

/**
 * The reconciliation figures. Amounts are decimal text per currency, never a
 * float, and never summed across currencies: CRM keeps the source currency.
 */
export interface CrmMigrationSummary {
    contract: typeof CRM_MIGRATION_CONTRACT;
    counts: Record<CrmMigrationKind, number>;
    /** Per owned kind: rows per owner user id (`-` for none). */
    owners: Record<CrmMigrationOwnedKind, Record<string, number>>;
    /** Deal amounts per currency, and quote revision gross per currency. */
    currencyTotals: {
        deals: Record<string, string>;
        quoteRevisionsGross: Record<string, string>;
    };
    /** Timeline facts per kind, and how many name an account, a person or a lead. */
    timeline: {
        byKind: Record<string, number>;
        linkedTo: { account: number; person: number; lead: number };
    };
    /** Stored documents: how many, their total size, and one digest over `id:sha256` in id order. */
    documents: { count: number; totalBytes: number; digest: string };
}

export interface CrmMigrationMismatch {
    /** Where the figures differ: `counts.deals`, `owners.accounts.<userId>`, `currencyTotals.deals.EUR`, … */
    path: string;
    expected: string | number | null;
    actual: string | number | null;
}

/** A row as the export returns it. */
export type CrmMigrationRow = Record<string, unknown>;

function emptyCounts(): Record<CrmMigrationKind, number> {
    return Object.fromEntries(CRM_MIGRATION_KINDS.map((k) => [k, 0])) as Record<CrmMigrationKind, number>;
}

function emptyOwners(): Record<CrmMigrationOwnedKind, Record<string, number>> {
    return { accounts: {}, people: {}, leads: {}, deals: {} };
}

/** Minor units from decimal text, by digits: exact for any size. */
export function decimalToMinor(text: string, minorDigits: number): bigint {
    const m = /^(-)?(\d+)(?:\.(\d+))?$/.exec(text.trim());
    if (!m) throw new RangeError(`Not a decimal amount: ${text}`);
    const fraction = (m[3] ?? '').padEnd(minorDigits, '0');
    if (fraction.length > minorDigits) throw new RangeError(`Too many decimals: ${text}`);
    const value = BigInt(`${m[2]}${fraction}`);
    return m[1] ? -value : value;
}

/** Decimal text from minor units, by digits. */
export function minorToDecimal(minor: bigint, minorDigits: number): string {
    const negative = minor < BigInt(0);
    const text = (negative ? -minor : minor).toString();
    if (minorDigits === 0) return `${negative ? '-' : ''}${text}`;
    const padded = text.padStart(minorDigits + 1, '0');
    return `${negative ? '-' : ''}${padded.slice(0, -minorDigits)}.${padded.slice(-minorDigits)}`;
}

/** The SHA-256 the documents' digest is taken with, supplied by the caller (Node or Web Crypto). */
export type Sha256Hex = (text: string) => string;

/** The text the documents' digest is taken over: `id:sha256` lines in id order. */
export function documentDigestInput(docs: readonly { id: string; sha256: string }[]): string {
    return [...docs]
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
        .map((d) => `${d.id}:${d.sha256}`)
        .join('\n');
}

function bump(map: Record<string, number>, key: string, by = 1): void {
    map[key] = (map[key] ?? 0) + by;
}

function str(value: unknown): string | null {
    return typeof value === 'string' ? value : null;
}

/**
 * The figures recomputed from exported rows, as a client holding every page
 * computes them. `minorDigits` gives a currency's minor-unit digits (the
 * server's own rule, `minorUnitDigits`).
 */
export function summarizeCrmMigrationRows(
    rows: Partial<Record<CrmMigrationKind, readonly CrmMigrationRow[]>>,
    minorDigits: (currency: string) => number,
    sha256Hex: Sha256Hex,
): CrmMigrationSummary {
    const counts = emptyCounts();
    const owners = emptyOwners();
    const deals = new Map<string, bigint>();
    const gross = new Map<string, bigint>();
    const byKind: Record<string, number> = {};
    const linkedTo = { account: 0, person: 0, lead: 0 };
    const docs: { id: string; sha256: string }[] = [];
    let totalBytes = 0;

    for (const kind of CRM_MIGRATION_KINDS) {
        const list = rows[kind] ?? [];
        counts[kind] = list.length;
        for (const row of list) {
            if ((CRM_MIGRATION_OWNED_KINDS as readonly string[]).includes(kind)) {
                bump(owners[kind as CrmMigrationOwnedKind], str(row.ownerUserId) ?? CRM_MIGRATION_NO_OWNER);
            }
            if (kind === 'deals') {
                const currency = str(row.currency);
                const amount = str(row.amount);
                if (currency && amount !== null) {
                    deals.set(currency, (deals.get(currency) ?? BigInt(0)) + decimalToMinor(amount, minorDigits(currency)));
                }
            } else if (kind === 'quote-revisions') {
                const currency = str(row.currency);
                const value = str(row.gross);
                if (currency && value !== null) {
                    gross.set(currency, (gross.get(currency) ?? BigInt(0)) + decimalToMinor(value, minorDigits(currency)));
                }
            } else if (kind === 'timeline-links') {
                bump(byKind, str(row.kind) ?? '?');
                if (str(row.accountId)) linkedTo.account += 1;
                if (str(row.personId)) linkedTo.person += 1;
                if (str(row.leadId)) linkedTo.lead += 1;
            } else if (kind === 'documents') {
                const id = str(row.id);
                const sha = str(row.sha256);
                if (id && sha) docs.push({ id, sha256: sha });
                if (typeof row.sizeBytes === 'number') totalBytes += row.sizeBytes;
            }
        }
    }

    const totals = (map: Map<string, bigint>) =>
        Object.fromEntries([...map].sort(([a], [b]) => (a < b ? -1 : 1)).map(([c, v]) => [c, minorToDecimal(v, minorDigits(c))]));

    return {
        contract: CRM_MIGRATION_CONTRACT,
        counts,
        owners,
        currencyTotals: { deals: totals(deals), quoteRevisionsGross: totals(gross) },
        timeline: { byKind, linkedTo },
        documents: { count: docs.length, totalBytes, digest: sha256Hex(documentDigestInput(docs)) },
    };
}

function compareMaps(path: string, expected: Record<string, number | string>, actual: Record<string, number | string>, out: CrmMigrationMismatch[]): void {
    const keys = [...new Set([...Object.keys(expected), ...Object.keys(actual)])].sort();
    for (const key of keys) {
        const e = expected[key] ?? null;
        const a = actual[key] ?? null;
        if (e !== a) out.push({ path: `${path}.${key}`, expected: e, actual: a });
    }
}

/**
 * Every figure that differs, in a fixed order. Empty means the two sides
 * reconcile. A different contract is itself the only mismatch reported: the
 * figures of two contracts are not comparable.
 */
export function compareCrmMigrationSummaries(expected: CrmMigrationSummary, actual: CrmMigrationSummary): CrmMigrationMismatch[] {
    if (expected.contract !== actual.contract) {
        return [{ path: 'contract', expected: expected.contract, actual: actual.contract }];
    }
    const out: CrmMigrationMismatch[] = [];
    compareMaps('counts', expected.counts, actual.counts, out);
    for (const kind of CRM_MIGRATION_OWNED_KINDS) compareMaps(`owners.${kind}`, expected.owners[kind], actual.owners[kind], out);
    compareMaps('currencyTotals.deals', expected.currencyTotals.deals, actual.currencyTotals.deals, out);
    compareMaps('currencyTotals.quoteRevisionsGross', expected.currencyTotals.quoteRevisionsGross, actual.currencyTotals.quoteRevisionsGross, out);
    compareMaps('timeline.byKind', expected.timeline.byKind, actual.timeline.byKind, out);
    compareMaps('timeline.linkedTo', expected.timeline.linkedTo, actual.timeline.linkedTo, out);
    compareMaps('documents', expected.documents, actual.documents, out);
    return out;
}
