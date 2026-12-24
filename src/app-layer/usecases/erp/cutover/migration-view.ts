/** How a migration pack is shown, and whose key each kind's content takes (Inflect Business P27.1). */
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { dateAsDay } from '@/lib/erp/books';
import { holdsBankView, holdsHrKey, holdsPayrollView } from '../hr/policy';
import { holdsErpKey, isErpPerson } from '../policy';
import { countRows, readParts, type PackRow, type PartRow } from './migration-support';

/** A pack as every command and read answers it. */
export async function packView(db: PrismaTx, ctx: RequestContext, pack: PackRow) {
    const parts = await readParts(db, ctx, pack.id);
    const counts = await countRows(db, ctx, parts.map((p) => p.id));
    const { sourceExportedAt, cutoverDay, signedAt, acceptedAt, withdrawnAt, createdAt, ...rest } = pack;
    const manages = isErpPerson(ctx) && holdsErpKey(ctx, 'accounting_manage');
    const approves = isErpPerson(ctx) && holdsErpKey(ctx, 'accounting_approve');
    return {
        ...rest, cutoverDay: dateAsDay(cutoverDay), sourceExportedAt: sourceExportedAt.toISOString(), signedAt: signedAt?.toISOString() ?? null,
        acceptedAt: acceptedAt?.toISOString() ?? null, withdrawnAt: withdrawnAt?.toISOString() ?? null, createdAt: createdAt.toISOString(),
        parts: parts.map((p) => partView(p, counts.get(p.id))),
        can: {
            stage: manages && pack.packStatus === 'STAGING', sign: approves && pack.packStatus === 'STAGING', load: manages && pack.packStatus === 'SIGNED',
            accept: approves && pack.packStatus === 'SIGNED', withdraw: pack.packStatus === 'STAGING' ? manages : approves && pack.packStatus === 'SIGNED',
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
