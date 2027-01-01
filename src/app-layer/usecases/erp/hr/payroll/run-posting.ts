/**
 * An approved pay run in the books (Inflect Business P23): one accrual of
 * totals, dated the run's accrual day, and never a person or their pay. It goes
 * to the accounts in the posting map the run was approved with, never to ones
 * chosen since.
 *
 * A correction is a source of its own, so its journal adds its difference to
 * what the month already booked. Posting again finds the journal of the first
 * time and finishes a stamp that was interrupted. Accounts marked restricted
 * leave the journal a draft for a second person, and the run is stamped once
 * that person has posted it.
 */
import type { PrismaTx } from '@/lib/db-context';
import { runInTenantContext, runInTenantReadContext } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { logEvent } from '@/app-layer/events/audit';
import { ConflictError, internal } from '@/lib/errors/types';
import { dateAsDay } from '@/lib/erp/books';
import { minorAsText } from '@/lib/erp/ledger';
import { PAY_RUN_DOCUMENT_TYPE, planPayrollJournal, type PayrollJournalLine } from '@/lib/erp/payroll/posting';
import { postErpSourceEvent } from '../../journals';
import { assertErpPerson } from '../../policy';
import { actorId } from '../records';
import { holdsHrKey } from '../policy';
import { asPayrollRefusal, assertPayrollApprove, assertPayrollPrepare, lockPayrollInTx } from './gate';
import { pinnedPostingMapInTx, postingMapMissing, type PostingMapInUse } from './posting-maps';
import { readPayRunInTx, readRunContentInTx, type PayRunRow } from './run-records';

export interface PayRunPostingReceipt {
    readonly id: string;
    readonly version: number;
    /** Null for a correction that moves nothing owed. */
    readonly journalId: string | null;
    readonly journalStatus: string | null;
    /** The run is in the books. False while its journal waits for a second person. */
    readonly posted: boolean;
    readonly replayed: boolean;
}

interface PostedSource {
    readonly journalId: string;
    readonly revision: number;
    readonly status: string;
}

/** The run's newest journal, whatever became of it. */
async function sourceOfInTx(db: PrismaTx, tenantId: string, run: Pick<PayRunRow, 'id' | 'bookId'>): Promise<PostedSource | null> {
    const event = await db.erpSourceEvent.findFirst({
        where: { tenantId, bookId: run.bookId, documentType: PAY_RUN_DOCUMENT_TYPE, sourceId: run.id },
        orderBy: { revision: 'desc' }, select: { journalId: true, revision: true, journal: { select: { status: true } } },
    });
    return event && { journalId: event.journalId, revision: event.revision, status: event.journal.status };
}

function accountCodeOf(map: PostingMapInUse, role: PayrollJournalLine['role']): string {
    const account = map.accounts[role];
    // A run that withholds this tax is not prepared under a map without the account.
    if (account === null) throw internal('A pay run has an amount its posting map names no account for.');
    return account.code;
}

async function post(ctx: RequestContext, run: PayRunRow, lines: readonly PayrollJournalLine[], map: PostingMapInUse, revision: number): Promise<PostedSource> {
    const journal = await postErpSourceEvent(ctx, run.bookId, {
        eventId: revision === 1 ? `erp:${run.id}:payroll_accrual` : `erp:${run.id}:payroll_accrual:${revision}`,
        sourceSystem: 'ERP', documentType: PAY_RUN_DOCUMENT_TYPE, sourceId: run.id, revision, effectType: 'PAYROLL_ACCRUAL',
        subledger: 'PAYROLL', entryDate: dateAsDay(run.accrualOn), memo: `Payroll ${run.periodCode}, run ${run.runNumber}`,
        lines: lines.map((l) => ({
            accountCode: accountCodeOf(map, l.role), side: l.debitMinor > 0 ? 'DEBIT' : 'CREDIT',
            amount: minorAsText(l.debitMinor > 0 ? l.debitMinor : l.creditMinor), memo: l.memo,
        })),
        precondition: async (db) => {
            const now = await readPayRunInTx(db, ctx, run.id);
            if (now.runStatus !== 'APPROVED' || now.postedAt !== null) {
                throw new ConflictError('Only an approved pay run is posted, once.', { reason: 'ERP_PAYROLL_NOT_APPROVED' });
            }
        },
    });
    return { journalId: journal.id, revision, status: journal.status };
}

/** Post an approved run. A second call has no further effect. */
export async function postErpPayRun(ctx: RequestContext, runId: string): Promise<PayRunPostingReceipt> {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpPayRun', runId);
    await (holdsHrKey(ctx, 'payroll_approve') ? assertPayrollApprove : assertPayrollPrepare)(ctx, 'ErpPayRun', runId);
    const { run, source, lines, map } = await runInTenantReadContext(ctx, async (db) => {
        const row = await readPayRunInTx(db, ctx, runId);
        const { totals } = await readRunContentInTx(db, ctx.tenantId, row.id);
        return {
            run: row, source: await sourceOfInTx(db, ctx.tenantId, row), lines: planPayrollJournal(totals, row.periodCode),
            map: await pinnedPostingMapInTx(db, ctx.tenantId, row),
        };
    });
    if (run.runStatus !== 'APPROVED') {
        throw new ConflictError('Only an approved pay run is posted, once.', { reason: 'ERP_PAYROLL_NOT_APPROVED' });
    }
    if (run.postedAt !== null) {
        return { id: run.id, version: run.version, journalId: run.postedJournalId, journalStatus: source?.status ?? null, posted: true, replayed: true };
    }
    let journal: PostedSource | null = source;
    if (lines.length > 0 && (journal === null || journal.status === 'DISCARDED')) {
        if (map === null) throw postingMapMissing();
        journal = await post(ctx, run, lines, map, (journal?.revision ?? 0) + 1);
    }
    if (journal !== null && journal.status !== 'POSTED') {
        return { id: run.id, version: run.version, journalId: journal.journalId, journalStatus: journal.status, posted: false, replayed: source !== null };
    }
    return asPayrollRefusal(() => stamp(ctx, run, journal));
}

/** Write on the run which journal holds it. Only the first caller does. */
async function stamp(ctx: RequestContext, read: PayRunRow, journal: PostedSource | null): Promise<PayRunPostingReceipt> {
    return runInTenantContext(ctx, async (db) => {
        await lockPayrollInTx(db, ctx.tenantId, read.bookId);
        const run = await readPayRunInTx(db, ctx, read.id);
        const receipt = (version: number, replayed: boolean) => ({
            id: run.id, version, journalId: journal?.journalId ?? null, journalStatus: journal?.status ?? null, posted: true, replayed,
        });
        if (run.postedAt !== null) return receipt(run.version, true);
        await db.erpPayRun.update({
            where: { id: run.id, version: run.version },
            data: { postedJournalId: journal?.journalId ?? null, postedAt: new Date(), postedByUserId: actorId(ctx), version: { increment: 1 } },
            select: { id: true },
        });
        await logEvent(db, ctx, {
            action: 'ERP_PAY_RUN_POSTED', entityType: 'ErpPayRun', entityId: run.id,
            detailsJson: {
                category: 'custom', event: 'erp_pay_run_posted', bookId: run.bookId, periodCode: run.periodCode, runKind: run.runKind,
                journalId: journal?.journalId ?? null,
            },
        });
        return receipt(run.version + 1, false);
    });
}
