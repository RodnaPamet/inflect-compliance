/** How a migration pack is shown, and whose key each kind's content takes (Inflect Business P27.1). */
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { dateAsDay } from '@/lib/erp/books';
import { isOpeningKind, MIGRATION_KINDS, type MigrationKind } from '@/lib/erp/cutover/migration';
import { approvedAloneInTx } from '../close/approver';
import { holdsBankView, holdsHrKey, holdsPayrollView } from '../hr/policy';
import { holdsErpInventoryKey, holdsErpKey, isErpPerson } from '../policy';
import { countRows, readParts, type PackRow, type PartRow } from './migration-support';

/** A pack as every command and read answers it. */
export async function packView(db: PrismaTx, ctx: RequestContext, pack: PackRow) {
    const parts = await readParts(db, ctx, pack.id);
    const counts = await countRows(db, ctx, parts.map((p) => p.id));
    const { sourceExportedAt, cutoverDay, signedAt, acceptedAt, withdrawnAt, createdAt, ...rest } = pack;
    const manages = isErpPerson(ctx) && holdsErpKey(ctx, 'accounting_manage');
    const approves = isErpPerson(ctx) && holdsErpKey(ctx, 'accounting_approve');
    const staging = pack.packStatus === 'STAGING';
    const signed = pack.packStatus === 'SIGNED';
    const toLoad = (kind: MigrationKind): boolean => parts.some((p) => p.rowKind === kind && p.rowCount > 0 && (p.partStatus === 'STAGED' || p.partStatus === 'LOADING'));
    const acceptNeedsAnother = approves && signed && (await approvedAloneInTx(db, ctx, pack.bookId, pack.signedByUserId)) === null;
    return {
        ...rest, cutoverDay: dateAsDay(cutoverDay), sourceExportedAt: sourceExportedAt.toISOString(), signedAt: signedAt?.toISOString() ?? null,
        acceptedAt: acceptedAt?.toISOString() ?? null, withdrawnAt: withdrawnAt?.toISOString() ?? null, createdAt: createdAt.toISOString(),
        parts: parts.map((p) => partView(p, counts.get(p.id))),
        /** Whoever signed the pack may not accept it as well, unless the book lets one person do both. */
        acceptNeedsAnother,
        can: {
            stage: manages && staging, sign: approves && staging, load: manages && signed, accept: approves && signed && !acceptNeedsAnother,
            // A signed pack is taken back by somebody who both prepares and approves.
            withdraw: manages && (staging || (approves && signed)),
            read: manages || approves, refresh: (manages || approves) && signed, readRows: holdsErpKey(ctx, 'accounting_manage'),
            stateStockCosts: manages && signed && parts.some((p) => p.rowKind === 'STOCK_LAYERS' && p.partStatus === 'LOADED'),
            stageKinds: manages && staging ? MIGRATION_KINDS.filter((k) => mayBringMigrationKind(ctx, k)) : [],
            loadKinds: manages && signed ? MIGRATION_KINDS.filter((k) => toLoad(k) && mayLoadMigrationKind(ctx, k)) : [],
            setAsideKinds: manages && (signed || pack.packStatus === 'WITHDRAWN')
                ? MIGRATION_KINDS.filter((k) => !isOpeningKind(k) && (k !== 'PAYROLL_YTD' || holdsPayrollView(ctx))) : [],
        },
    };
}

function partView(p: PartRow, counts: { WAITING: number; LOADED: number; HELD: number; SET_ASIDE: number } | undefined) {
    return {
        id: p.id, rowKind: p.rowKind, partStatus: p.partStatus, rowCount: p.rowCount, loadedThrough: p.loadedThrough, targetId: p.targetId, version: p.version,
        waiting: counts?.WAITING ?? 0, loaded: counts?.LOADED ?? 0, held: counts?.HELD ?? 0, setAside: counts?.SET_ASIDE ?? 0,
        loadedAt: p.loadedAt?.toISOString() ?? null, approvedByUserId: p.approvedByUserId, approvedAt: p.approvedAt?.toISOString() ?? null,
    };
}

/** Who may bring, and read, a kind's content beside the accounting key. */
export function mayReadMigrationKind(ctx: RequestContext, kind: string): boolean {
    if (kind === 'PAYROLL_YTD') return holdsPayrollView(ctx);
    if (kind === 'BANK_CUTOFFS') return holdsBankView(ctx);
    return kind !== 'LEAVE_BALANCES' || holdsHrKey(ctx, 'view');
}

/** Whether a person who prepares accounting may stage this kind. */
export const mayBringMigrationKind = (ctx: RequestContext, kind: MigrationKind): boolean =>
    kind === 'PAYROLL_YTD' ? holdsPayrollView(ctx) : kind !== 'BANK_CUTOFFS' || holdsBankView(ctx);

/** Whether that person may make ERP records of this kind: the key of typing one of them. */
export function mayLoadMigrationKind(ctx: RequestContext, kind: MigrationKind): boolean {
    switch (kind) {
        case 'CUSTOMERS': case 'SUPPLIERS': case 'ITEMS': return holdsErpKey(ctx, 'records_manage');
        case 'BANK_CUTOFFS': return holdsBankView(ctx);
        case 'LEAVE_BALANCES': return holdsHrKey(ctx, 'manage');
        case 'PAYROLL_YTD': return holdsPayrollView(ctx);
        case 'STOCK_LAYERS': return holdsErpInventoryKey(ctx, 'manage');
        default: return true;
    }
}
