/**
 * A month's figures as a provisional close freezes them (Inflect Business
 * P18.2). The freeze, the final lock and the statements all build them here,
 * so a snapshot is current exactly while the ledger and the sources still
 * give its hash.
 */
import type { PrismaTx } from '@/lib/db-context';
import type { CloseSourceReading } from '@/lib/erp/close/contract';
import { freezeClose, type FrozenClose } from '@/lib/erp/close/snapshot';
import { readCloseScopeInTx, resultBeforeTaxInTx, type CloseScope } from './scope';
import { readCloseSourcesInTx } from './sources';

/** The figures of a month from what was already read. */
export async function frozenCloseOfInTx(db: PrismaTx, scope: CloseScope, sources: readonly CloseSourceReading[]): Promise<{ content: FrozenClose; hash: string }> {
    return freezeClose({
        bookId: scope.bookId, periodCode: scope.periodCode, currency: scope.currency,
        trialBalance: scope.ledger.map((l) => ({
            accountCode: l.accountCode, currency: l.currency, statementLine: l.statementLine, debitMinor: l.debitMinor.toString(), creditMinor: l.creditMinor.toString(),
        })),
        sources, resultBeforeTaxMinor: (await resultBeforeTaxInTx(db, scope)).toString(),
    });
}

/** Whether a frozen month still says what the ledger and every source say now. */
export async function closeSnapshotIsCurrentInTx(
    db: PrismaTx, tenantId: string, bookId: string, periodCode: string, frozenHash: string,
): Promise<boolean> {
    const scope = await readCloseScopeInTx(db, tenantId, bookId, periodCode);
    const { hash } = await frozenCloseOfInTx(db, scope, await readCloseSourcesInTx(db, scope));
    return hash === frozenHash;
}

export interface ProvisionalClose {
    readonly runId: string;
    readonly closeStatus: 'PROVISIONAL' | 'LOCKED';
    readonly snapshotNo: number;
    readonly frozenHash: string;
    readonly frozenAt: Date;
    readonly frozen: FrozenClose;
    /** The frozen figures still say what the ledger and every source say now. */
    readonly current: boolean;
}

/** The frozen figures of a month for work that cannot wait for the lock, such as tax; null while nothing is frozen. */
export async function readProvisionalCloseInTx(db: PrismaTx, tenantId: string, bookId: string, periodCode: string): Promise<ProvisionalClose | null> {
    const run = await db.erpCloseRun.findFirst({
        where: { tenantId, bookId, periodCode, closeStatus: { in: ['PROVISIONAL', 'LOCKED'] } },
        select: { id: true, closeStatus: true, snapshotNo: true },
    });
    if (!run || run.snapshotNo === null) return null;
    const snapshot = await db.erpCloseSnapshot.findFirst({
        where: { tenantId, closeRunId: run.id, snapshotNo: run.snapshotNo }, select: { snapshotNo: true, frozenHash: true, frozenJson: true, createdAt: true },
    });
    if (!snapshot) return null;
    const locked = run.closeStatus === 'LOCKED';
    return {
        runId: run.id, closeStatus: locked ? 'LOCKED' : 'PROVISIONAL', snapshotNo: snapshot.snapshotNo, frozenHash: snapshot.frozenHash, frozenAt: snapshot.createdAt,
        frozen: snapshot.frozenJson as unknown as FrozenClose,
        current: locked || await closeSnapshotIsCurrentInTx(db, tenantId, bookId, periodCode, snapshot.frozenHash),
    };
}
