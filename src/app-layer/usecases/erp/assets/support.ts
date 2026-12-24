/**
 * What ERP's fixed-asset usecases share (Inflect Business P18.1): cleaning
 * what a person typed, the book's accounts and dimensions, the period a
 * charge falls in, and posting a journal exactly once.
 *
 * @module usecases/erp/assets/support
 */
import type { AuditEventDetails } from '@/app-layer/events/audit';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { badRequest, ConflictError, forbidden } from '@/lib/errors/types';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { EURO_CHANGEOVER_DATE, isCalendarDay } from '@/lib/erp/books';
import { DIMENSION_CODE, ERP_MAX_MINOR, minorAsText, normaliseAccountCode } from '@/lib/erp/ledger';
import { ERP_ASSETS_SOURCE_SYSTEM } from '@/lib/erp/close/contract';
import { FULL_SHARE_BP, type AssetShare } from '@/lib/erp/assets/depreciation';
import type { AssetPostingLine } from '@/lib/erp/assets/register';
import { postErpSourceEvent } from '../journals';
import { recordErpDenial } from '../policy';

/** The currency a register is kept in: assets are kept from the euro on. */
export const ASSET_CURRENCY = 'EUR';
/** The most components one asset has. */
export const ASSET_COMPONENTS_MAX = 20;
/** The most ways one asset's cost is shared. */
export const ASSET_SHARES_MAX = 20;
export const ASSET_LIFE_MONTHS_MAX = 1200;

/** Why a draft, a change or a batch was closed without taking effect. */
export const ASSET_CLOSED_CODES = [
    'ENTERED_IN_ERROR', 'DUPLICATE', 'WRONG_SOURCE', 'WRONG_AMOUNT', 'WRONG_CLASS', 'WRONG_LIFE', 'WRONG_DATE', 'WRONG_ALLOCATION',
    'MISSING_EVIDENCE', 'NOT_AN_ASSET', 'NO_LONGER_NEEDED',
] as const;
export type AssetClosedCode = (typeof ASSET_CLOSED_CODES)[number];

export function audit(event: string, details: Record<string, unknown>): AuditEventDetails {
    return { category: 'custom', event, ...details };
}

export function cleanAssetLabel(raw: unknown, field = 'label'): string {
    const label = sanitizePlainText(typeof raw === 'string' ? raw : '').trim();
    if (label.length < 1 || label.length > 160) throw badRequest('A name is 1 to 160 characters.', { reason: 'ERP_FIELD_INVALID', field });
    return label;
}

export function cleanDay(value: unknown, field: string): string {
    if (!isCalendarDay(value)) throw badRequest('A day is a real date written YYYY-MM-DD.', { reason: 'ERP_FIELD_INVALID', field });
    return value;
}

/** A whole amount in minor units between two bounds. */
export function cleanMinor(value: unknown, field: string, min: number): number {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > ERP_MAX_MINOR) {
        throw badRequest('This amount is outside what the ledger takes.', { reason: 'ERP_FIELD_INVALID', field });
    }
    return value;
}

export function cleanMonths(value: unknown, field: string): number {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > ASSET_LIFE_MONTHS_MAX) {
        throw badRequest('A useful life is 1 to 1200 whole months.', { reason: 'ERP_FIELD_INVALID', field });
    }
    return value;
}

/** Days before the changeover are kept in leva, where this register keeps nothing. */
export function refuseBeforeEuro(day: string, field: string): void {
    if (day < EURO_CHANGEOVER_DATE) {
        throw badRequest('The fixed-asset register is kept in euro, from January 2026.', { reason: 'ERP_ASSET_BEFORE_EURO', field });
    }
}

const accountSelect = { code: true, kind: true, controlKind: true, restricted: true, requiredDimensions: true, effectiveTo: true } as const;

/**
 * The named accounts of the book's chart, each one the register may post to:
 * a posting account that no subledger keeps and nobody restricted. An account
 * that asks for a dimension takes only lines carrying it, so only the two
 * cost-carrying roles may (`mayAskFor`).
 */
export async function assertAssetAccounts(
    db: PrismaTx, ctx: RequestContext, bookId: string, wanted: ReadonlyArray<{ field: string; code: string; mayAskFor?: readonly string[] }>,
): Promise<void> {
    const rows = await db.erpAccount.findMany({
        where: { tenantId: ctx.tenantId, bookId, code: { in: [...new Set(wanted.map((w) => w.code))] } }, select: accountSelect, take: wanted.length,
    });
    const byCode = new Map(rows.map((r) => [r.code, r]));
    for (const { field, code, mayAskFor = [] } of wanted) {
        const a = byCode.get(code);
        if (!a) throw badRequest('This account is not in the book\'s chart.', { reason: 'ERP_ASSET_ACCOUNT_UNKNOWN', field, accountCode: code });
        if (a.kind !== 'POSTING' || a.controlKind !== 'NONE' || a.restricted) {
            throw badRequest('Fixed assets post only to open posting accounts that no subledger keeps.', { reason: 'ERP_ASSET_ACCOUNT_REFUSED', field, accountCode: code });
        }
        if (a.requiredDimensions.some((d) => !mayAskFor.includes(d))) {
            throw badRequest('This account asks for a dimension the fixed-asset journals do not carry.', { reason: 'ERP_ASSET_ACCOUNT_DIMENSION', field, accountCode: code });
        }
    }
}

export function cleanAccountCode(value: unknown, field: string): string {
    const code = normaliseAccountCode(value);
    if (!code) throw badRequest('An account code is digits with up to two dotted parts.', { reason: 'ERP_FIELD_INVALID', field });
    return code;
}

export interface AssetShareInput {
    costCenter?: string | null;
    department?: string | null;
    shareBp: number;
}

/** Who carries the cost, in one fixed order. Nothing named: nobody in particular. */
export function cleanShares(raw: readonly AssetShareInput[] | undefined): AssetShare[] {
    if (raw === undefined || raw.length === 0) return [{ costCenter: null, department: null, shareBp: FULL_SHARE_BP }];
    if (raw.length > ASSET_SHARES_MAX) throw badRequest('At most 20 shares.', { reason: 'ERP_FIELD_INVALID', field: 'shares' });
    const code = (v: string | null | undefined): string | null => {
        if (v === null || v === undefined) return null;
        const c = v.trim().toUpperCase();
        if (!DIMENSION_CODE.test(c)) throw badRequest('A cost centre or department is named by its code.', { reason: 'ERP_FIELD_INVALID', field: 'shares' });
        return c;
    };
    const shares = raw.map((s) => ({ costCenter: code(s.costCenter), department: code(s.department), shareBp: s.shareBp }));
    if (shares.some((s) => !Number.isInteger(s.shareBp) || s.shareBp < 1) || shares.reduce((a, s) => a + s.shareBp, 0) !== FULL_SHARE_BP) {
        throw badRequest('Shares are whole parts of 10000 and add up to exactly 10000.', { reason: 'ERP_ASSET_SHARES', field: 'shares' });
    }
    const keyed = shares.map((s) => ({ s, key: `${s.costCenter ?? ''}|${s.department ?? ''}` })).sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    if (new Set(keyed.map((k) => k.key)).size !== keyed.length) {
        throw badRequest('The same cost centre and department are named twice.', { reason: 'ERP_ASSET_SHARES', field: 'shares' });
    }
    return keyed.map((k) => k.s);
}

/** Every named cost centre and department is an active value of the book, and an account that asks for one gets it. */
export async function assertShares(db: PrismaTx, ctx: RequestContext, bookId: string, shares: readonly AssetShare[], accounts: readonly string[]): Promise<void> {
    const wanted = [
        ...shares.filter((s) => s.costCenter !== null).map((s) => ({ dimension: 'COST_CENTER' as const, code: s.costCenter as string })),
        ...shares.filter((s) => s.department !== null).map((s) => ({ dimension: 'DEPARTMENT' as const, code: s.department as string })),
    ];
    if (wanted.length > 0) {
        const rows = await db.erpDimensionValue.findMany({
            where: { tenantId: ctx.tenantId, bookId, active: true, OR: wanted }, select: { dimension: true, code: true }, take: wanted.length,
        });
        const known = new Set(rows.map((r) => `${r.dimension}:${r.code}`));
        const missing = wanted.find((x) => !known.has(`${x.dimension}:${x.code}`));
        if (missing) throw badRequest('This cost centre or department is not an active value of the book.', { reason: 'ERP_ASSET_DIMENSION_UNKNOWN', dimension: missing.dimension, code: missing.code });
    }
    const asking = await db.erpAccount.findMany({
        where: { tenantId: ctx.tenantId, bookId, code: { in: [...accounts] } }, select: { code: true, requiredDimensions: true }, take: accounts.length,
    });
    for (const a of asking) {
        if ((a.requiredDimensions.includes('COST_CENTER') && shares.some((s) => !s.costCenter)) || (a.requiredDimensions.includes('DEPARTMENT') && shares.some((s) => !s.department))) {
            throw badRequest('The expense account asks for a cost centre or department on every share.', { reason: 'ERP_ASSET_DIMENSION_REQUIRED', accountCode: a.code });
        }
    }
}

/** The month's period, open: nothing is charged into a closed one. */
export async function assertPeriodOpen(db: PrismaTx, ctx: RequestContext, bookId: string, periodCode: string): Promise<void> {
    const period = await db.erpFiscalPeriod.findFirst({ where: { tenantId: ctx.tenantId, bookId, periodCode }, select: { status: true } });
    if (!period) throw new ConflictError('This month has not been opened in the book.', { reason: 'ERP_PERIOD_NOT_OPEN', periodCode });
    if (period.status !== 'OPEN') throw new ConflictError('This month is closed.', { reason: 'ERP_PERIOD_CLOSED', periodCode });
}

/** Undecided batches and changes read at once; both are kept few by their own rules. */
const UNDECIDED_READ_MAX = 5000;

/** The ids the register's journals are posted under, one per record. */
export const assetEventIds = {
    capitalisation: (assetId: string) => `asset-cap:${assetId}`,
    change: (eventId: string) => `asset-evt:${eventId}`,
    depreciation: (runId: string) => `asset-dep:${runId}`,
} as const;

/**
 * How the ledger holds a record's journal: not at all, standing, waiting for
 * somebody (a draft, or a reversal nobody posted yet), or undone (reversed, or
 * its draft discarded). An undone journal never stands again, and its record's
 * id is used up, so the record is set aside and prepared anew.
 */
async function recordJournal(db: PrismaTx, tenantId: string, bookId: string, eventId: string): Promise<{ standing: 'NONE' | 'POSTED' | 'WAITING' | 'UNDONE'; journalId: string | null }> {
    const found = await db.erpSourceEvent.findFirst({
        where: { tenantId, bookId, eventId },
        select: { journalId: true, journal: { select: { status: true, reversals: { where: { status: { not: 'DISCARDED' } }, select: { status: true }, take: 2 } } } },
    });
    if (!found) return { standing: 'NONE', journalId: null };
    const { status, reversals } = found.journal;
    const undone = status === 'DISCARDED' || reversals.some((r) => r.status === 'POSTED');
    return { standing: undone ? 'UNDONE' : status === 'POSTED' && reversals.length === 0 ? 'POSTED' : 'WAITING', journalId: found.journalId };
}

function refuseWaitingJournal(journalId: string | null): never {
    throw new ConflictError('The ledger still holds a draft journal of this record or of its reversal. Post or discard that draft first.', { reason: 'ERP_ASSET_JOURNAL_WAITING', journalId });
}

/** The journal a stopped approval left behind, to finish with; null when nothing was posted. */
export async function journalToFinishInTx(db: PrismaTx, tenantId: string, bookId: string, eventId: string): Promise<string | null> {
    const { standing, journalId } = await recordJournal(db, tenantId, bookId, eventId);
    if (standing === 'WAITING') return refuseWaitingJournal(journalId);
    if (standing === 'UNDONE') throw new ConflictError('The journal of this record was undone in the ledger. Set the record aside and prepare it again.', { reason: 'ERP_ASSET_JOURNAL_UNDONE', journalId });
    return journalId;
}

/** Refuse to set a record aside while its journal stands on the ledger, or may yet. */
export async function assertNoJournalStands(db: PrismaTx, tenantId: string, bookId: string, eventId: string): Promise<void> {
    const { standing, journalId } = await recordJournal(db, tenantId, bookId, eventId);
    if (standing === 'WAITING') refuseWaitingJournal(journalId);
    if (standing === 'POSTED') throw new ConflictError('This is posted already. Approve it again to finish it.', { reason: 'ERP_ASSET_ALREADY_POSTED' });
}

/**
 * A batch or a change whose journal is posted, or waits as a draft, and which
 * is not stamped yet: it is on the ledger and nowhere in the register, so nothing that reads the
 * register's figures may go ahead until somebody approves it again.
 */
export async function assertNothingUnfinished(db: PrismaTx, ctx: RequestContext, bookId: string, exceptId?: string): Promise<void> {
    const other = { tenantId: ctx.tenantId, bookId, ...(exceptId ? { id: { not: exceptId } } : {}) };
    const runs = await db.erpDepreciationRun.findMany({ where: { ...other, runStatus: 'PREPARED' }, select: { id: true }, orderBy: { createdAt: 'desc' }, take: UNDECIDED_READ_MAX });
    const changes = await db.fixedAssetEvent.findMany({ where: { ...other, eventStatus: 'PROPOSED' }, select: { id: true }, orderBy: { createdAt: 'desc' }, take: UNDECIDED_READ_MAX });
    const eventIds = [...runs.map((r) => assetEventIds.depreciation(r.id)), ...changes.map((e) => assetEventIds.change(e.id))];
    if (eventIds.length === 0) return;
    const half = await db.erpSourceEvent.findFirst({
        where: { tenantId: ctx.tenantId, bookId, eventId: { in: eventIds }, journal: { status: { not: 'DISCARDED' }, reversals: { none: { status: 'POSTED' } } } }, select: { documentType: true, sourceId: true },
    });
    if (!half) return;
    if (half.documentType === 'DEPRECIATION') throw new ConflictError('A depreciation batch is posted and not finished. Approve it again to finish it.', { reason: 'ERP_DEPRECIATION_UNFINISHED', runId: half.sourceId });
    throw new ConflictError('A change to an asset is posted and not finished. Approve it again to finish it.', { reason: 'ERP_ASSET_CHANGE_UNFINISHED', eventId: half.sourceId });
}

/** Post one record's journal, once. The caller stamps the record with it afterwards. */
export async function postAssetJournal(
    ctx: RequestContext, bookId: string,
    record: { eventId: string; documentType: string; sourceId: string; effectType: string; entryDate: string; memo: string; documentRef: string },
    lines: readonly AssetPostingLine[], precondition: (db: PrismaTx) => Promise<void>,
): Promise<string> {
    const posted = await postErpSourceEvent(ctx, bookId, {
        eventId: record.eventId, sourceSystem: ERP_ASSETS_SOURCE_SYSTEM, documentType: record.documentType, sourceId: record.sourceId, revision: 1,
        effectType: record.effectType, entryDate: record.entryDate, memo: record.memo, precondition,
        lines: lines.map((l) => ({
            accountCode: l.accountCode, side: l.side, amount: minorAsText(l.amountMinor), currency: ASSET_CURRENCY, costCenter: l.costCenter, department: l.department,
            documentRef: record.documentRef,
        })),
    });
    if (posted.status !== 'POSTED') {
        throw new ConflictError('An account of this journal is restricted now, so it waits as a draft journal. Post or discard that draft, then come back to this record.', { reason: 'ERP_ASSET_JOURNAL_NOT_POSTED', journalId: posted.id });
    }
    return posted.id;
}

/** Two people decide: the one who prepared a record never approves it. */
export async function refuseSelfApproval(ctx: RequestContext, entity: string, entityId: string): Promise<never> {
    await recordErpDenial(ctx, entity, entityId, 'ERP_ASSET_SELF_APPROVAL');
    throw forbidden('Another person approves what you prepared.', { reason: 'ERP_ASSET_SELF_APPROVAL' });
}

