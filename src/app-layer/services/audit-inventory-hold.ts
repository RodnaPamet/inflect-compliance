/** Holding a test count, or a run (7c), while something is recorded in it (Infleqt Audit 7b). */
import type { PrismaTx } from '@/lib/db-context';
import { isAuditReadOnly } from '@/lib/audit-lifecycle';
import { ConflictError, notFound } from '@/lib/errors/types';
import { AuditInventoryCountRepository, type StoredCount } from '../repositories/AuditInventoryCountRepository';
import { AuditInventoryCutoffRepository, type StoredCutoffTest } from '../repositories/AuditInventoryCutoffRepository';
import { AuditInventoryRunRepository, type StoredRun } from '../repositories/AuditInventoryRunRepository';
import { AuditRepository } from '../repositories/AuditRepository';
import type { RequestContext } from '../types';

export const keyReused = () => new ConflictError('This was already used to record something else.', { reason: 'COMMAND_KEY_REUSED' });

/**
 * The count, with its audit held against being completed and the count against being
 * set aside until the end. `SHARED`: beside everybody else who only adds. `ALONE`:
 * nobody records anything in the audit meanwhile, so what is read of it stays true.
 */
export async function holdCount(db: PrismaTx, ctx: RequestContext, countId: string, how: 'SHARED' | 'ALONE' = 'SHARED'): Promise<{ count: StoredCount; assertOpen: () => void }> {
    const found = await AuditInventoryCountRepository.get(db, ctx, countId);
    const audit = found && (await (how === 'ALONE' ? AuditRepository.lockStatus(db, ctx, found.auditId) : AuditRepository.lockStatusShared(db, ctx, found.auditId)));
    const count = audit && (await AuditInventoryCountRepository.get(db, ctx, countId));
    if (!count) throw notFound('Test count not found');
    return {
        count,
        /** After what was sent before was looked for: what is saved stays saved. */
        assertOpen: () => {
            if (count.setAsideAt !== null) throw new ConflictError('This count was set aside.', { reason: 'COUNT_SET_ASIDE' });
            if (isAuditReadOnly(audit!.status)) throw new ConflictError('This audit is completed or cancelled, so nothing can be recorded in it.', { reason: 'AUDIT_CLOSED' });
        },
    };
}

/** A run, held the same way. */
export async function holdRun(db: PrismaTx, ctx: RequestContext, runId: string, how: 'SHARED' | 'ALONE' = 'SHARED'): Promise<{ run: StoredRun; assertOpen: () => void }> {
    const found = await AuditInventoryRunRepository.get(db, ctx, runId);
    const audit = found && (await (how === 'ALONE' ? AuditRepository.lockStatus(db, ctx, found.auditId) : AuditRepository.lockStatusShared(db, ctx, found.auditId)));
    const run = audit && (await AuditInventoryRunRepository.get(db, ctx, runId));
    if (!run) throw notFound('Calculation not found');
    return {
        run,
        assertOpen: () => {
            if (run.setAsideAt !== null) throw new ConflictError('This calculation was set aside.', { reason: 'RUN_SET_ASIDE' });
            if (isAuditReadOnly(audit!.status)) throw new ConflictError('This audit is completed or cancelled, so nothing can be recorded in it.', { reason: 'AUDIT_CLOSED' });
        },
    };
}

/** A cut-off test (7e), held the same way. */
export async function holdCutoffTest(db: PrismaTx, ctx: RequestContext, testId: string, how: 'SHARED' | 'ALONE' = 'SHARED'): Promise<{ test: StoredCutoffTest; assertOpen: () => void }> {
    const found = await AuditInventoryCutoffRepository.get(db, ctx, testId);
    const audit = found && (await (how === 'ALONE' ? AuditRepository.lockStatus(db, ctx, found.auditId) : AuditRepository.lockStatusShared(db, ctx, found.auditId)));
    const test = audit && (await AuditInventoryCutoffRepository.get(db, ctx, testId));
    if (!test) throw notFound('Cut-off test not found');
    return {
        test,
        assertOpen: () => {
            if (test.setAsideAt !== null) throw new ConflictError('This cut-off test was set aside.', { reason: 'CUTOFF_SET_ASIDE' });
            if (isAuditReadOnly(audit!.status)) throw new ConflictError('This audit is completed or cancelled, so nothing can be recorded in it.', { reason: 'AUDIT_CLOSED' });
        },
    };
}

/** An audit, held while something about it is recorded: refused once it is completed or cancelled. */
export async function holdAudit(db: PrismaTx, ctx: RequestContext, auditId: string): Promise<{ assertOpen: () => void }> {
    const audit = await AuditRepository.lockStatusShared(db, ctx, auditId);
    if (!audit) throw notFound('Audit not found');
    return {
        assertOpen: () => {
            if (isAuditReadOnly(audit.status)) throw new ConflictError('This audit is completed or cancelled, so nothing can be recorded in it.', { reason: 'AUDIT_CLOSED' });
        },
    };
}
