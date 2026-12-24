/**
 * Signing a parallel month off, and carrying the result to the live workspace
 * (Inflect Business P27.2).
 *
 * The person who signs reads ERP again, not the figures the checks kept: a
 * check whose records moved since is stale and is made again. What comes out is
 * a certificate of codes, counts and hashes. It names no person, no amount and
 * no taxpayer number, only a keyed digest of it.
 *
 * Nothing reads across workspaces. The live one is handed the certificate by
 * value and believes it because of the seal, which only this deployment can
 * make: a certificate somebody wrote by hand has none.
 */
import { timingSafeEqual } from 'node:crypto';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { canonicalJson } from '@/lib/canonical-json';
import { badRequest, ConflictError, forbidden, internal } from '@/lib/errors/types';
import {
    PARALLEL_CERTIFICATE_CONTRACT, PARALLEL_CHECK_KINDS, parallelGaps, parseParallelCertificate, type ParallelCause, type ParallelCertificate, type ParallelCheckKind,
} from '@/lib/erp/cutover/parallel';
import { contentHashOf } from '@/lib/erp/vat/hash';
import { keyedChangeDigest } from '@/lib/security/encryption';
import { approvedAloneInTx } from '../close/approver';
import { readCloseScopeInTx } from '../close/scope';
import { readProvisionalCloseInTx } from '../close/snapshot';
import { assertVersion } from '../close/support';
import { assertErp, assertErpPerson, erpStaleVersion, recordErpDenial } from '../policy';
import { asJson, lockTaxBook, readTaxBook } from '../tax-support';
import { isErpRehearsalInTx } from './authority';
import { parallelSideDigest, readParallelErpSideInTx } from './parallel-checks';
import {
    assertParallelOpen, latestFactOf, latestParallelChecksInTx, lockParallelRunInTx, PARALLEL_CHECKS_MAX, parallelAudit, parallelRunSelect, parallelRunView, parallelScopeInTx, readParallelRunInTx,
    type LatestParallelCheck, type ParallelRunRow,
} from './parallel-runs';

/** The seal is made under the key that a rotation of the master key does not move. */
const sealOf = (certificate: unknown): string => keyedChangeDigest('erp-parallel-certificate/1', canonicalJson(certificate));
const taxpayerDigestOf = (taxpayerId: string): string => keyedChangeDigest('erp-parallel-taxpayer/1', taxpayerId);

const HEX = /^[0-9a-f]{64}$/;
const sameHex = (a: unknown, b: string): boolean => typeof a === 'string' && HEX.test(a) && timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));

/** What leaves the rehearsal workspace, in one piece. */
export interface SealedParallelCertificate {
    readonly certificate: ParallelCertificate;
    readonly certificateHash: string;
    readonly seal: string;
}

/** The certificate, when its content, its hash and its seal belong together. */
function trustedCertificate(value: { certificate: unknown; certificateHash: unknown; seal: unknown }): ParallelCertificate | null {
    const certificate = parseParallelCertificate(value.certificate);
    return certificate && sameHex(value.certificateHash, contentHashOf(certificate)) && sameHex(value.seal, sealOf(certificate)) ? certificate : null;
}

// ─── Signing off ──────────────────────────────────────────────────────────

const causesOf = (c: LatestParallelCheck): Partial<Record<ParallelCause, number>> => {
    const causes: Partial<Record<ParallelCause, number>> = {};
    for (const v of c.variances) if (v.causeCode) causes[v.causeCode as ParallelCause] = (causes[v.causeCode as ParallelCause] ?? 0) + 1;
    return causes;
};

/** Everybody who opened the month, checked any revision of it or explained a difference. */
async function preparersInTx(db: PrismaTx, run: ParallelRunRow, tenantId: string): Promise<string[]> {
    const checked = await db.erpParallelCheck.findMany({ where: { tenantId, runId: run.id }, distinct: ['recordedByUserId'], select: { recordedByUserId: true }, take: PARALLEL_CHECKS_MAX });
    const explained = await db.erpParallelVariance.findMany({
        where: { tenantId, runId: run.id, explainedByUserId: { not: null } }, distinct: ['explainedByUserId'], select: { explainedByUserId: true }, take: PARALLEL_CHECKS_MAX,
    });
    return [run.openedByUserId, ...checked.map((c) => c.recordedByUserId), ...explained.map((v) => v.explainedByUserId as string)];
}

/** The checks whose records say something else than when they were made. */
async function staleKindsInTx(db: PrismaTx, ctx: RequestContext, run: ParallelRunRow, checks: readonly LatestParallelCheck[]): Promise<ParallelCheckKind[]> {
    const scope = await readCloseScopeInTx(db, ctx.tenantId, run.bookId, run.periodCode);
    const stale: ParallelCheckKind[] = [];
    for (const c of checks) { // guardrail-allow: n+1 — one read per area of the month, at most ten.
        const kind = c.checkKind as ParallelCheckKind;
        const kept = c.erpFiguresJson as { digest?: string; payRunId?: string };
        // The first payroll check is about the month's own run, so a newer one makes it stale.
        const side = await readParallelErpSideInTx(db, ctx, scope, kind, kind === 'PAYROLL' ? null : kept.payRunId ?? null);
        if ('waits' in side || parallelSideDigest(kind, side) !== kept.digest) stale.push(kind);
    }
    return stale;
}

/** Sign the month off as somebody who prepared none of it, and make its certificate. */
export async function signOffErpParallelRun(ctx: RequestContext, runId: string, input: { expectedVersion: number }) {
    await assertErpPerson(ctx, 'accounting_approve', 'ErpParallelRun', runId);
    const expectedVersion = assertVersion(input.expectedVersion);
    const outcome = await runInTenantContext(ctx, async (db) => {
        const run = await lockParallelRunInTx(db, ctx, runId);
        if (run.runStatus === 'SIGNED_OFF' && run.version === expectedVersion + 1 && run.signedOffByUserId === ctx.userId) {
            return { run: parallelRunView(run), ...(await sealedOfInTx(db, ctx, run.id)), replayed: true };
        }
        assertParallelOpen(run);
        if (run.version !== expectedVersion) throw erpStaleVersion('parallel month', parallelRunView(run));
        const approvedAlone = await approvedAloneInTx(db, ctx, run.bookId, ...(await preparersInTx(db, run, ctx.tenantId)));
        if (approvedAlone === null) return { selfApproval: true as const };

        const scope = await parallelScopeInTx(db, ctx.tenantId, run);
        const latest = await latestParallelChecksInTx(db, ctx.tenantId, run.id);
        const gaps = parallelGaps(scope, latest.map(latestFactOf));
        if (gaps.missing.length > 0) throw new ConflictError('Some areas of the month were not compared yet.', { reason: 'ERP_PARALLEL_INCOMPLETE', checkKinds: gaps.missing });
        if (gaps.unexplained.length > 0) throw new ConflictError('Some differences are not explained yet.', { reason: 'ERP_PARALLEL_UNEXPLAINED', checkKinds: gaps.unexplained });
        if (gaps.secondNotSeparate) throw new ConflictError('The second payroll check is about another pay run, or is made by another person.', { reason: 'ERP_PARALLEL_SECOND_NOT_SEPARATE' });
        const close = await readProvisionalCloseInTx(db, ctx.tenantId, run.bookId, run.periodCode);
        const lockedClose = close?.closeStatus === 'LOCKED' ? await db.erpCloseRun.findFirst({ where: { id: close.runId, tenantId: ctx.tenantId }, select: { revision: true } }) : null;
        if (!close || !lockedClose) throw new ConflictError('Close and lock the month in ERP first.', { reason: 'ERP_PARALLEL_MONTH_NOT_LOCKED' });
        const checks = scope.map((kind) => {
            const check = latest.find((c) => c.checkKind === kind);
            if (!check) throw internal('A check of the month is missing.');
            return check;
        });
        const stale = await staleKindsInTx(db, ctx, run, checks);
        if (stale.length > 0) throw new ConflictError('ERP\'s records moved since these checks. Check them again.', { reason: 'ERP_PARALLEL_CHECK_STALE', checkKinds: stale });

        const book = await readTaxBook(db, ctx, run.bookId);
        const signedOffAt = new Date();
        const certificate: ParallelCertificate = {
            contract: PARALLEL_CERTIFICATE_CONTRACT, runId: run.id, periodCode: run.periodCode, taxpayerDigest: taxpayerDigestOf(book.taxpayerId), scope, notInScope: PARALLEL_CHECK_KINDS.filter((k) => !scope.includes(k)),
            checks: checks.map((c) => ({
                checkKind: c.checkKind as ParallelCheckKind, revision: c.revision, checkResult: c.checkResult as 'MATCHES' | 'DIFFERS',
                linesCompared: (c.erpFiguresJson as { linesCompared: number }).linesCompared, contentHash: c.contentHash, causes: causesOf(c),
            })),
            closeRevision: lockedClose.revision, closeFrozenHash: close.frozenHash, approvedAlone, signedAt: signedOffAt.toISOString(),
        };
        // The live workspace parses it strictly, so one it would refuse is never signed.
        if (!parseParallelCertificate(certificate)) throw internal('The certificate of the month is not complete.');
        const certificateHash = contentHashOf(certificate);
        const seal = sealOf(certificate);
        const after = await db.erpParallelRun.update({
            where: { id: run.id },
            data: { runStatus: 'SIGNED_OFF', signedOffByUserId: ctx.userId, signedOffAt, approvedAlone, certificateJson: asJson(certificate), certificateHash, certificateSeal: seal, version: run.version + 1 },
            select: parallelRunSelect,
        });
        await logEvent(db, ctx, {
            action: 'ERP_PARALLEL_RUN_SIGNED_OFF', entityType: 'ErpParallelRun', entityId: run.id,
            detailsJson: parallelAudit('erp_parallel_run_signed_off', run, { checkKinds: scope, certificateHash, closeRevision: lockedClose.revision, approvedAlone }),
        });
        return { run: parallelRunView(after), certificate, certificateHash, seal, replayed: false };
    });
    if ('selfApproval' in outcome) {
        await recordErpDenial(ctx, 'ErpParallelRun', runId, 'ERP_PARALLEL_SELF_SIGNOFF');
        throw forbidden('Somebody who did not prepare the parallel month signs it off.', { reason: 'ERP_PARALLEL_SELF_SIGNOFF' });
    }
    return outcome;
}

async function sealedOfInTx(db: PrismaTx, ctx: RequestContext, runId: string): Promise<SealedParallelCertificate> {
    const row = await db.erpParallelRun.findFirst({ where: { id: runId, tenantId: ctx.tenantId, runStatus: 'SIGNED_OFF' }, select: { certificateJson: true, certificateHash: true, certificateSeal: true } });
    if (!row) throw new ConflictError('This month is not signed off.', { reason: 'ERP_PARALLEL_NOT_SIGNED_OFF' });
    const certificate = trustedCertificate({ certificate: row.certificateJson, certificateHash: row.certificateHash, seal: row.certificateSeal });
    if (!certificate) throw internal('The stored certificate does not check out.');
    return { certificate, certificateHash: row.certificateHash as string, seal: row.certificateSeal as string };
}

/** The certificate of a month that is signed off, to be carried to the live workspace. */
export async function getErpParallelCertificate(ctx: RequestContext, runId: string): Promise<SealedParallelCertificate> {
    await assertErp(ctx, 'view', 'ErpParallelRun', runId);
    return runInTenantContext(ctx, async (db) => sealedOfInTx(db, ctx, (await readParallelRunInTx(db, ctx, runId)).id));
}

// ─── In the live workspace ────────────────────────────────────────────────

const takenSelect = { id: true, bookId: true, periodCode: true, certificateHash: true, takenByUserId: true, createdAt: true } as const;

/** Take a rehearsal's certificate into the live workspace: the same company's, unchanged, and sealed here. */
export async function takeErpParallelCertificate(ctx: RequestContext, bookId: string, input: { certificate: unknown; certificateHash: unknown; seal: unknown }) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpParallelCertificate', bookId);
    const certificate = trustedCertificate(input);
    if (!certificate) throw badRequest('This is not a certificate of a parallel month, or it was changed.', { reason: 'ERP_PARALLEL_CERTIFICATE_INVALID' });
    const certificateHash = contentHashOf(certificate);
    return runInTenantContext(ctx, async (db) => {
        const book = await readTaxBook(db, ctx, bookId);
        await lockTaxBook(db, book.id);
        if (await isErpRehearsalInTx(db, ctx.tenantId)) throw new ConflictError('A certificate goes to the live workspace, not to a rehearsal.', { reason: 'ERP_PARALLEL_LIVE_ONLY' });
        if (certificate.taxpayerDigest !== taxpayerDigestOf(book.taxpayerId)) throw new ConflictError('This certificate is another company\'s.', { reason: 'ERP_PARALLEL_OTHER_COMPANY' });
        const before = await db.erpParallelCertificate.findFirst({ where: { tenantId: ctx.tenantId, bookId: book.id, certificateHash }, select: takenSelect });
        if (before) return { ...before, replayed: true };
        const row = await db.erpParallelCertificate.create({
            data: {
                tenantId: ctx.tenantId, bookId: book.id, periodCode: certificate.periodCode, certificateJson: asJson(certificate), certificateHash, certificateSeal: sealOf(certificate), takenByUserId: ctx.userId as string,
            },
            select: takenSelect,
        });
        await logEvent(db, ctx, {
            action: 'ERP_PARALLEL_CERTIFICATE_TAKEN', entityType: 'ErpParallelCertificate', entityId: row.id,
            detailsJson: parallelAudit('erp_parallel_certificate_taken', row, { certificateHash, checkKinds: certificate.scope }),
        });
        return { ...row, replayed: false };
    });
}

export interface ErpParallelStanding {
    readonly certificateId: string;
    readonly periodCode: string;
    readonly certificateHash: string;
    readonly scope: readonly ParallelCheckKind[];
    /** One person signed what they had prepared, which the rehearsal's book allowed. */
    readonly approvedAlone: boolean;
    readonly signedAt: string;
    readonly takenAt: Date;
}

/** The certificates a book holds, the newest month first. One that no longer checks out, or is another company's, is left out. */
export async function readErpParallelStandingInTx(db: PrismaTx, tenantId: string, bookId: string): Promise<ErpParallelStanding[]> {
    const book = await db.erpBook.findFirst({ where: { id: bookId, tenantId }, select: { taxpayerId: true } });
    if (!book) return [];
    const rows = await db.erpParallelCertificate.findMany({
        where: { tenantId, bookId }, orderBy: [{ periodCode: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }], select: { ...takenSelect, certificateJson: true, certificateSeal: true }, take: 24,
    });
    return rows.flatMap((r) => {
        const c = trustedCertificate({ certificate: r.certificateJson, certificateHash: r.certificateHash, seal: r.certificateSeal });
        if (!c || c.periodCode !== r.periodCode || c.taxpayerDigest !== taxpayerDigestOf(book.taxpayerId)) return [];
        return [{ certificateId: r.id, periodCode: r.periodCode, certificateHash: r.certificateHash, scope: c.scope, approvedAlone: c.approvedAlone, signedAt: c.signedAt, takenAt: r.createdAt }];
    });
}

export async function listErpParallelCertificates(ctx: RequestContext, query: { bookId: string }) {
    await assertErp(ctx, 'view', 'ErpParallelCertificate', query.bookId);
    return runInTenantContext(ctx, async (db) => {
        const book = await readTaxBook(db, ctx, query.bookId);
        return { bookId: book.id, certificates: await readErpParallelStandingInTx(db, ctx.tenantId, book.id) };
    });
}
