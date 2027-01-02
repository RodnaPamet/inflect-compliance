/**
 * One try at filing a declaration with НАП or a certificate with НОИ
 * (Inflect Business P24).
 *
 * An attempt is prepared, then handed off by the person who files it. The
 * handoff is committed BEFORE anything leaves, so a lost answer leaves a
 * record of what may have been sent, and an attempt in doubt is never
 * repeated. Only what was never sent is tried again: what an authority
 * refused is corrected, approved and filed as a new declaration.
 *
 * Declarations 1 and 6 of one month go together, because НАП refuses either
 * without the other, and each keeps its own number and answer.
 */
import type { PrismaTx } from '@/lib/db-context';
import { runInTenantContext } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { badRequest, ConflictError } from '@/lib/errors/types';
import { DECLARATION_ADAPTERS } from '@/lib/erp/declarations/adapters';
import { ERP_DECLARATION_DISPATCH_ACTIVE } from '@/lib/erp/declarations/brakes';
import type { AttemptService } from '@/lib/erp/declarations/contract';
import { assertNapAuthorityLiveInTx } from '../../filings';
import { isErpRecordId } from '../../policy';
import { certificateForAttemptInTx } from '../benefits/settle';
import { assertNoiMandateLiveInTx } from '../benefits/mandates';
import { assertNotOwnRecord } from '../own';
import { lockPayrollInTx } from '../payroll/gate';
import { PAY_RUN_TX } from '../payroll/runs';
import { invalidField } from '../payroll/setup';
import { actorId } from '../records';
import {
    assertMayFile, assertMayRecord, assertOwnerInTx, attemptCommand, attemptReplayedInTx, attemptView, auditAttempt, isOpen, lockAttemptInTx, readAttemptInTx, writeStepInTx,
    assertStep, assertVersion, type AttemptRow, type AttemptView,
} from './attempt-support';
import { asDeclarationRefusal, cleanSha256 } from './guards';
import { assertContentIntactInTx, disputed, isCurrentInTx, isDisputedInTx, monthOf, readDeclarationInTx, sourceChanged, type DeclarationRow } from './declarations';
import { assertErpEffectsOpenInTx } from '../../cutover/authority';
import { assertHandOffNotLostInTx } from '../../cutover/lost-effects';

export interface PreparedAttempts {
    readonly attempts: readonly AttemptView[];
    readonly replayed: boolean;
}

/** Create the first attempt of a service, or the next after one that was never sent. */
async function createInTx(
    db: PrismaTx, ctx: RequestContext, now: Date,
    a: { readonly service: AttemptService; readonly bookId: string; readonly subject: { readonly declarationId: string } | { readonly certificateId: string }; readonly contentHash: string; readonly ownerUserId: string; readonly authorityId: string },
    command: { readonly commandId: string; readonly commandHash: string },
): Promise<AttemptRow> {
    const last = await db.erpDeclarationAttempt.findFirst({
        where: { tenantId: ctx.tenantId, attemptService: a.service, ...a.subject }, orderBy: { attemptNo: 'desc' }, select: { id: true, attemptNo: true, attemptStatus: true },
    });
    if (last && last.attemptStatus !== 'NOT_SENT') {
        throw new ConflictError('An attempt to file this was already made. Record what became of it.', { reason: 'ERP_DECLARATION_ATTEMPT_OPEN', attemptId: last.id });
    }
    const { id } = await db.erpDeclarationAttempt.create({
        data: {
            tenantId: ctx.tenantId, bookId: a.bookId, attemptService: a.service, ...a.subject, attemptNo: (last?.attemptNo ?? 0) + 1, attemptStatus: 'READY', contentHash: a.contentHash,
            adapterCode: DECLARATION_ADAPTERS[a.service].adapterCode, attemptChannel: DECLARATION_ADAPTERS[a.service].channel, ownerUserId: a.ownerUserId, authorityId: a.authorityId,
            replacesAttemptId: last?.id ?? null, createdByUserId: actorId(ctx), ...command,
        },
        select: { id: true },
    });
    await db.erpDeclarationAttemptEvent.create({
        data: {
            tenantId: ctx.tenantId, attemptId: id, attemptVersion: 1, eventKind: 'PREPARED', fromStatus: null, toStatus: 'READY', occurredAt: now, acquisition: 'INFLECT', outcomeCodes: [],
            ownerUserId: a.ownerUserId, recordedByUserId: actorId(ctx), ...command,
        },
    });
    const row = await readAttemptInTx(db, ctx, id);
    await auditAttempt(db, ctx, row, 'PREPARED', null, []);
    return row;
}

/** Answer a repeated command with what it made. */
async function madeBefore(db: PrismaTx, ctx: RequestContext, commandIds: readonly string[], commandHash: string, now: Date): Promise<PreparedAttempts | null> {
    const rows = await db.erpDeclarationAttempt.findMany({ where: { tenantId: ctx.tenantId, commandId: { in: [...commandIds] } }, select: { id: true, commandHash: true }, take: commandIds.length });
    if (rows.length === 0) return null;
    if (rows.some((r) => r.commandHash !== commandHash)) throw new ConflictError('This command id was used for something else.', { reason: 'ERP_COMMAND_REUSED' });
    const attempts: AttemptView[] = [];
    for (const r of rows) attempts.push(attemptView(await readAttemptInTx(db, ctx, r.id), now));
    return { attempts, replayed: true };
}

export interface PrepareDeclarationAttemptsInput {
    readonly declarationId: string;
    /** НАП's authority for the social insurance declarations. */
    readonly authorityId: string;
    /** Who answers for what becomes of it. */
    readonly ownerUserId: string;
    readonly commandId: string;
}

/** Get an approved declaration ready to file: one attempt for each form it holds. Nothing leaves. */
export async function prepareDeclarationAttempts(ctx: RequestContext, input: PrepareDeclarationAttemptsInput, now = new Date()): Promise<PreparedAttempts> {
    await assertMayFile(ctx, 'NAP', 'ErpDeclaration', input.declarationId);
    const { commandId, commandHash } = attemptCommand(ctx, input.commandId, { declarationId: input.declarationId, authorityId: input.authorityId, ownerUserId: input.ownerUserId });
    return asDeclarationRefusal(() => runInTenantContext(ctx, async (db) => {
        await lockPayrollInTx(db, ctx.tenantId, (await readDeclarationInTx(db, ctx, input.declarationId)).bookId);
        const d = await readDeclarationInTx(db, ctx, input.declarationId);
        const wanted: readonly AttemptService[] = [...(d.recordCount > 0 ? ['NAP_D1' as const] : []), ...(d.columnCount > 0 ? ['NAP_D6' as const] : [])];
        const before = await madeBefore(db, ctx, wanted.map((s) => `${commandId}:${s}`), commandHash, now);
        if (before) return before;
        if (d.declarationStatus !== 'APPROVED' || d.settledOutcome !== null) {
            throw new ConflictError('Only an approved declaration that is not settled is filed.', { reason: 'ERP_DECLARATION_NOT_APPROVED' });
        }
        if (await isDisputedInTx(db, ctx.tenantId, monthOf(d))) throw disputed();
        await assertFileableInTx(db, ctx, d, now);
        await assertAuthority(db, ctx, input.authorityId, d.bookId, now);
        await assertOwnerInTx(db, ctx, input.ownerUserId, 'chosen');
        const latest = await db.erpDeclarationAttempt.findMany({
            where: { tenantId: ctx.tenantId, declarationId: d.id }, orderBy: { attemptNo: 'desc' }, distinct: ['attemptService'], select: { attemptService: true, attemptStatus: true }, take: 2,
        });
        // One form answered and the other never sent: only the other is tried again.
        const open = wanted.filter((s) => { const l = latest.find((x) => x.attemptService === s); return !l || l.attemptStatus === 'NOT_SENT'; });
        if (open.length === 0) throw new ConflictError('An attempt to file this was already made. Record what became of it.', { reason: 'ERP_DECLARATION_ATTEMPT_OPEN' });
        const attempts: AttemptView[] = [];
        for (const service of open) {
            attempts.push(attemptView(await createInTx(db, ctx, now, {
                service, bookId: d.bookId, subject: { declarationId: d.id }, contentHash: d.contentHash, ownerUserId: input.ownerUserId, authorityId: input.authorityId,
            }, { commandId: `${commandId}:${service}`, commandHash }), now));
        }
        return { attempts, replayed: false };
    }, PAY_RUN_TX));
}

/**
 * It still says what payroll says; or half of it is at the authority already.
 * Then the other half follows as it was approved, because until both are
 * answered the month takes no correction. The next declaration carries the change.
 */
async function assertFileableInTx(db: PrismaTx, ctx: RequestContext, d: DeclarationRow, now: Date): Promise<void> {
    await assertContentIntactInTx(db, ctx.tenantId, { id: d.id });
    if (await isCurrentInTx(db, ctx, d, now)) return;
    const begun = await db.erpDeclarationAttempt.count({ where: { tenantId: ctx.tenantId, declarationId: d.id, attemptStatus: { notIn: ['READY', 'NOT_SENT'] } } });
    if (begun === 0) throw sourceChanged();
}

async function assertAuthority(db: PrismaTx, ctx: RequestContext, authorityId: string, bookId: string, now: Date): Promise<void> {
    if (!isErpRecordId(authorityId)) throw new ConflictError('This authority cannot be used now.', { reason: 'ERP_NAP_AUTHORITY_UNKNOWN' });
    const book = await db.erpBook.findFirstOrThrow({ where: { id: bookId, tenantId: ctx.tenantId }, select: { taxpayerId: true } });
    await assertNapAuthorityLiveInTx(db, ctx.tenantId, authorityId, { service: 'SOCIAL_INSURANCE_DECLARATION', taxpayerId: book.taxpayerId }, now);
}

/** Get an approved certificate ready to file, by the person a live mandate names. Nothing leaves. */
export async function prepareCertificateAttempt(ctx: RequestContext, input: { readonly certificateId: string; readonly mandateId: string; readonly commandId: string }, now = new Date()): Promise<PreparedAttempts> {
    await assertMayFile(ctx, 'NOI', 'ErpNoiCertificate', input.certificateId);
    await assertNotOwnRecord(ctx, 'certificate', input.certificateId);
    const { commandId, commandHash } = attemptCommand(ctx, input.commandId, { certificateId: input.certificateId, mandateId: input.mandateId });
    return asDeclarationRefusal(() => runInTenantContext(ctx, async (db) => {
        const c = await certificateForAttemptInTx(db, ctx, input.certificateId);
        const before = await madeBefore(db, ctx, [commandId], commandHash, now);
        if (before) return before;
        assertCertificateFileable(c);
        await assertNoiMandateLiveInTx(db, ctx, input.mandateId, { bookId: c.bookId, signerUserId: actorId(ctx) }, now);
        const row = await createInTx(db, ctx, now, {
            service: c.annex === 'ANNEX_9' ? 'NOI_ANNEX_9' : 'NOI_ANNEX_10', bookId: c.bookId, subject: { certificateId: c.id }, contentHash: c.contentHash, ownerUserId: actorId(ctx), authorityId: input.mandateId,
        }, { commandId, commandHash });
        return { attempts: [attemptView(row, now)], replayed: false };
    }));
}

function assertCertificateFileable(c: { readonly status: string; readonly decided: boolean; readonly sourceChanged: boolean }): void {
    if (c.status !== 'APPROVED' || c.decided) throw new ConflictError('Only an approved certificate that is not answered is filed.', { reason: 'ERP_BENEFIT_NOT_APPROVED' });
    if (c.sourceChanged) throw new ConflictError('The absence or the employment changed since this was prepared. Put it aside and prepare it again.', { reason: 'ERP_BENEFIT_SOURCE_CHANGED' });
}

export interface HandOffInput {
    readonly attempts: ReadonlyArray<{
        readonly attemptId: string; readonly expectedVersion: number; readonly signedSha256?: string;
        /** The missing record of a restore this one records: it was filed already, outside ERP. */
        readonly recordsLostEffectId?: string;
    }>;
    readonly commandId: string;
}

/**
 * A person takes what is ready to the authority's portal. From here on it is
 * assumed to have arrived until somebody says what happened. Every form ready
 * for one declaration goes in the same act.
 */
export async function handOffAttempts(ctx: RequestContext, input: HandOffInput, now = new Date()): Promise<PreparedAttempts> {
    const asked = [...input.attempts].sort((a, b) => a.attemptId.localeCompare(b.attemptId)).map((a) => ({ ...a, signedSha256: cleanSha256(a.signedSha256, 'signedSha256') }));
    if (asked.length === 0 || asked.length > 2 || new Set(asked.map((a) => a.attemptId)).size !== asked.length) throw badRequest('Name the attempts that go together.', invalidField('attempts'));
    const { commandId, commandHash } = attemptCommand(ctx, input.commandId, { step: 'HANDED_OFF', asked });
    // Every one named, not the first alone: the key and the caller's own record are asked before anything is told of it.
    for (const a of asked) await assertMayRecord(ctx, a.attemptId);
    return asDeclarationRefusal(() => runInTenantContext(ctx, async (db) => {
        const rows: AttemptRow[] = [];
        for (const a of asked) rows.push(await lockAttemptInTx(db, ctx, a.attemptId));
        const command = (a: AttemptRow) => ({ commandId: `${commandId}:${a.attemptService}`, commandHash });
        // A repeated click learns what happened. It never sends again.
        if (await attemptReplayedInTx(db, ctx, rows[0].id, command(rows[0]))) return { attempts: rows.map((r) => attemptView(r, now)), replayed: true };
        if (!ERP_DECLARATION_DISPATCH_ACTIVE) throw new ConflictError('Handing filings off is switched off.', { reason: 'ERP_DECLARATION_DISPATCH_PAUSED' });
        rows.forEach((r, i) => { assertStep(r, 'HANDED_OFF'); assertVersion(r, asked[i].expectedVersion, now); });
        const { declarationId, certificateId } = rows[0];
        if (rows.some((r) => r.declarationId !== declarationId || r.certificateId !== certificateId)) throw badRequest('These attempts file different things.', invalidField('attempts'));
        if (declarationId) {
            const ready = await db.erpDeclarationAttempt.count({ where: { tenantId: ctx.tenantId, declarationId, attemptStatus: 'READY' } });
            if (ready !== rows.length) throw new ConflictError('Both forms of this month are filed together. Hand them off in one step.', { reason: 'ERP_DECLARATION_PAIR' });
            const d = await readDeclarationInTx(db, ctx, declarationId);
            if (await isDisputedInTx(db, ctx.tenantId, monthOf(d))) throw disputed();
            await assertFileableInTx(db, ctx, d, now);
        }
        await assertErpEffectsOpenInTx(db, ctx, { bookId: rows[0].bookId, domain: 'PAYROLL', act: 'SEND' });
        // Those that record a filing already made go first, so the other form of the pair is asked about what is left.
        const recording = rows.map((r, i) => ({ r, lost: asked[i].recordsLostEffectId })).sort((a, b) => Number(!a.lost) - Number(!b.lost));
        for (const { r, lost } of recording) {
            const sourceReference = r.declarationId ?? (r.certificateId as string);
            await assertHandOffNotLostInTx(db, ctx, { bookId: r.bookId, kind: 'DECLARATION', sourceReference, recordId: r.id, recordsLostEffectId: lost });
        }
        const filed: AttemptView[] = [];
        for (const [i, a] of rows.entries()) {
            if (a.certificateId) {
                assertCertificateFileable(await certificateForAttemptInTx(db, ctx, a.certificateId));
                await assertNoiMandateLiveInTx(db, ctx, a.authorityId, { bookId: a.bookId, signerUserId: actorId(ctx) }, now);
            } else {
                await assertAuthority(db, ctx, a.authorityId, a.bookId, now);
                await assertOwnerInTx(db, ctx, a.ownerUserId, 'already');
            }
            filed.push(attemptView(await writeStepInTx(db, ctx, a, command(a), {
                kind: 'HANDED_OFF', occurredAt: now, acquisition: 'INFLECT', signedSha256: asked[i].signedSha256, data: { dispatchedAt: now, dispatchedByUserId: actorId(ctx) },
            }), now));
        }
        return { attempts: filed, replayed: false };
    }, PAY_RUN_TX));
}

/** Give an unsettled НАП attempt to somebody else to answer for. A НОИ one stays with its named signer. */
export async function changeAttemptOwner(ctx: RequestContext, attemptId: string, input: { readonly expectedVersion: number; readonly ownerUserId: string; readonly commandId: string }, now = new Date()): Promise<AttemptView & { readonly replayed: boolean }> {
    await assertMayFile(ctx, 'NAP', 'ErpDeclarationAttempt', attemptId);
    const command = attemptCommand(ctx, input.commandId, { attemptId, step: 'OWNER_CHANGED', expectedVersion: input.expectedVersion, ownerUserId: input.ownerUserId });
    return asDeclarationRefusal(() => runInTenantContext(ctx, async (db) => {
        const a = await lockAttemptInTx(db, ctx, attemptId);
        if (await attemptReplayedInTx(db, ctx, a.id, command)) return { ...attemptView(a, now), replayed: true };
        if (!isOpen(a.attemptStatus) || !a.declarationId) throw new ConflictError('The attempt is not at this step.', { reason: 'ERP_DECLARATION_ATTEMPT_STATE', attemptStatus: a.attemptStatus });
        assertVersion(a, input.expectedVersion, now);
        await assertOwnerInTx(db, ctx, input.ownerUserId, 'chosen');
        return { ...attemptView(await writeStepInTx(db, ctx, a, command, { kind: 'OWNER_CHANGED', occurredAt: now, acquisition: 'INFLECT', ownerUserId: input.ownerUserId }), now), replayed: false };
    }));
}

