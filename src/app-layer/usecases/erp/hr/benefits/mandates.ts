/**
 * Who may file certificates to НОИ for an employer (Inflect Business P24.2):
 * the person annex 13 names, with where the signed paper is kept.
 *
 * A mandate opens what a certificate says, so it is asked for by one person
 * and put in force by another, never by whom it names. It is not changed:
 * another period or another person is another mandate.
 */
import type { Prisma } from '@prisma/client';
import type { PrismaTx } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { CONFINED_ROLES } from '@/lib/roles';
import { dateAsDay, dayAsDate } from '@/lib/erp/books';
import { MANDATE_REVOCATION_CODES, type MandateRevocationCode } from '@/lib/erp/benefits/contract';
import type { MandateState, NoiMandateView, RequestMandateInput } from '@/lib/erp/benefits/wire';
import { assertSeatsInTx } from '@/lib/server/module-seat-people';
import { assertErpCommandId, erpStaleVersion, isErpRecordId } from '../../policy';
import { sofiaDay } from '../../tax-support';
import { invalidField, readPayrollBookInTx, requireOneOf, requireReference } from '../payroll/setup';
import { refuseHr } from '../policy';
import { actorId, memberNamesInTx, requireDay } from '../records';
import { assertBenefits, benefitDigest, commandReused, mayBenefits, readBenefits, writeBenefits } from './gate';

const ENTITY = 'ErpNoiMandate';
/** More mandates than one employer gives. */
const TAKE = 200;

const mandateSelect = {
    id: true, bookId: true, signerUserId: true, evidenceReference: true, evidenceSha256: true, validFrom: true, validTo: true, requestedByUserId: true,
    activatedByUserId: true, activatedAt: true, revokedByUserId: true, revokedAt: true, revocationCode: true, commandHash: true, version: true,
} satisfies Prisma.ErpNoiMandateSelect;
type MandateRow = Prisma.ErpNoiMandateGetPayload<{ select: typeof mandateSelect }>;

/** By Bulgaria's calendar, as the database judges it. */
function mandateState(m: Pick<MandateRow, 'activatedAt' | 'revokedAt' | 'validFrom' | 'validTo'>, now: Date): MandateState {
    const today = sofiaDay(now);
    if (m.revokedAt !== null) return 'REVOKED';
    if (m.activatedAt === null) return 'REQUESTED';
    if (today < dateAsDay(m.validFrom)) return 'NOT_YET_VALID';
    return m.validTo !== null && today > dateAsDay(m.validTo) ? 'EXPIRED' : 'LIVE';
}

async function viewsInTx(db: PrismaTx, ctx: RequestContext, rows: readonly MandateRow[], now: Date): Promise<NoiMandateView[]> {
    const names = await memberNamesInTx(db, ctx.tenantId, rows.flatMap((m) => [m.signerUserId, m.requestedByUserId, m.activatedByUserId]));
    return rows.map((m) => {
        const state = mandateState(m, now);
        return {
            id: m.id, bookId: m.bookId, signerUserId: m.signerUserId, signerName: names.get(m.signerUserId) ?? null, evidenceReference: m.evidenceReference,
            evidenceSha256: m.evidenceSha256, validFrom: dateAsDay(m.validFrom), validTo: m.validTo && dateAsDay(m.validTo), state,
            requestedByName: names.get(m.requestedByUserId) ?? null, activatedByName: names.get(m.activatedByUserId ?? '') ?? null,
            revocationCode: m.revocationCode as MandateRevocationCode | null, version: m.version,
            can: {
                activate: state === 'REQUESTED' && mayBenefits(ctx, 'approve') && ctx.userId !== m.requestedByUserId && ctx.userId !== m.signerUserId,
                revoke: state !== 'REVOKED' && mayBenefits(ctx, 'manage'),
            },
        };
    });
}

/** The employers whose documents and mandates somebody may read, by code. Whoever only approves chooses one too. */
export async function listBenefitEmployers(ctx: RequestContext): Promise<readonly { readonly id: string; readonly code: string; readonly name: string }[]> {
    await assertBenefits(ctx, 'view', ENTITY);
    const books = await readBenefits(ctx, (db) =>
        db.erpBook.findMany({ where: { tenantId: ctx.tenantId }, select: { id: true, code: true, entityLabel: true }, orderBy: [{ code: 'asc' }, { id: 'asc' }], take: 100 }),
    );
    return books.map(({ id, code, entityLabel }) => ({ id, code, name: entityLabel }));
}

export async function listNoiMandates(ctx: RequestContext, bookId: string, now: Date = new Date()): Promise<{ readonly rows: readonly NoiMandateView[]; readonly canRequest: boolean }> {
    await assertBenefits(ctx, 'view', ENTITY);
    return readBenefits(ctx, async (db) => {
        const book = await readPayrollBookInTx(db, ctx, bookId, false);
        const rows = await db.erpNoiMandate.findMany({
            where: { tenantId: ctx.tenantId, bookId: book.id }, select: mandateSelect, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: TAKE,
        });
        return { rows: await viewsInTx(db, ctx, rows, now), canRequest: book.open && mayBenefits(ctx, 'manage') };
    });
}

export async function requestNoiMandate(ctx: RequestContext, input: RequestMandateInput, now: Date = new Date()): Promise<NoiMandateView> {
    await assertBenefits(ctx, 'manage', ENTITY);
    const commandId = assertErpCommandId(input.commandId);
    const evidenceReference = requireReference(input.evidenceReference, 'evidenceReference');
    const evidenceSha256 = input.evidenceSha256.trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(evidenceSha256)) throw badRequest('A SHA-256 digest is 64 letters and digits.', invalidField('evidenceSha256'));
    const validFrom = requireDay(input.validFrom, 'validFrom');
    const validTo = input.validTo ? requireDay(input.validTo, 'validTo') : null;
    if (validTo !== null && validTo < validFrom) throw badRequest('A mandate ends on or after the day it begins.', invalidField('validTo'));
    const commandHash = benefitDigest('command', { bookId: input.bookId, signerUserId: input.signerUserId, evidenceReference, evidenceSha256, validFrom, validTo });
    return writeBenefits(ctx, async (db) => {
        await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `erp-noi-mandates:${ctx.tenantId}`);
        const before = await db.erpNoiMandate.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: mandateSelect });
        if (before) {
            if (before.commandHash !== commandHash) throw commandReused();
            return { ...(await viewsInTx(db, ctx, [before], now))[0], replayed: true };
        }
        const book = await readPayrollBookInTx(db, ctx, input.bookId, true);
        const signer = await db.tenantMembership.findFirst({ where: { tenantId: ctx.tenantId, userId: input.signerUserId, status: 'ACTIVE', role: { notIn: [...CONFINED_ROLES] } }, select: { id: true } });
        const notAMember = badRequest('Choose an active member of this workspace.', invalidField('signerUserId'));
        if (!signer) throw notAMember;
        // Whoever signs hands the filing off here, so it takes a seat.
        await assertSeatsInTx(db, ctx, 'ERP', [input.signerUserId], notAMember);
        const made = await db.erpNoiMandate.create({
            data: {
                tenantId: ctx.tenantId, bookId: book.id, signerUserId: input.signerUserId, evidenceReference, evidenceSha256, validFrom: dayAsDate(validFrom),
                validTo: validTo && dayAsDate(validTo), requestedByUserId: actorId(ctx), commandId, commandHash,
            },
            select: mandateSelect,
        });
        await logEvent(db, ctx, {
            action: 'ERP_NOI_MANDATE_REQUESTED', entityType: ENTITY, entityId: made.id,
            detailsJson: { category: 'custom', event: 'erp_noi_mandate_requested', bookId: book.id, targetUserId: input.signerUserId },
        });
        return (await viewsInTx(db, ctx, [made], now))[0];
    });
}

const mandateNotFound = () => notFound('Mandate not found.', { reason: 'ERP_HR_NOT_FOUND' });
/** The lock a filing takes too, so a revocation is never raced past. */
const lockMandateInTx = (db: PrismaTx, mandateId: string) =>
    db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `erp-noi-mandate:${mandateId}`);

async function mandateInTx(db: PrismaTx, ctx: RequestContext, mandateId: string): Promise<MandateRow> {
    const m = isErpRecordId(mandateId) ? await db.erpNoiMandate.findFirst({ where: { id: mandateId, tenantId: ctx.tenantId }, select: mandateSelect }) : null;
    if (!m) throw mandateNotFound();
    return m;
}

async function moveMandate(
    ctx: RequestContext, mandateId: string, expectedVersion: number, now: Date, action: string,
    inEffect: (m: MandateRow) => boolean, write: (m: MandateRow) => { data: Prisma.ErpNoiMandateUncheckedUpdateInput; codes?: Prisma.InputJsonObject },
): Promise<NoiMandateView> {
    return writeBenefits(ctx, async (db) => {
        await lockMandateInTx(db, mandateId);
        const m = await mandateInTx(db, ctx, mandateId);
        if (m.version === expectedVersion + 1 && inEffect(m)) return { ...(await viewsInTx(db, ctx, [m], now))[0], replayed: true };
        if (m.version !== expectedVersion) throw erpStaleVersion('mandate', (await viewsInTx(db, ctx, [m], now))[0]);
        const { data, codes } = write(m);
        const done = await db.erpNoiMandate.update({ where: { id: m.id, version: m.version }, data: { ...data, version: m.version + 1 }, select: mandateSelect });
        await logEvent(db, ctx, {
            action, entityType: ENTITY, entityId: m.id,
            detailsJson: { category: 'custom', event: action.toLowerCase(), bookId: m.bookId, targetUserId: m.signerUserId, ...codes },
        });
        return (await viewsInTx(db, ctx, [done], now))[0];
    });
}

export async function activateNoiMandate(ctx: RequestContext, mandateId: string, input: { readonly expectedVersion: number }, now: Date = new Date()): Promise<NoiMandateView> {
    await assertBenefits(ctx, 'approve', ENTITY, mandateId);
    const asked = await readBenefits(ctx, (db) => mandateInTx(db, ctx, mandateId));
    if (asked.requestedByUserId === ctx.userId || asked.signerUserId === ctx.userId) await refuseHr(ctx, ENTITY, mandateId, 'ERP_BENEFIT_SAME_PERSON');
    return moveMandate(ctx, mandateId, input.expectedVersion, now, 'ERP_NOI_MANDATE_ACTIVATED', (m) => m.activatedByUserId === ctx.userId && m.revokedAt === null, (m) => {
        if (m.activatedAt !== null || m.revokedAt !== null) throw new ConflictError('This mandate is not at that step.', { reason: 'ERP_BENEFIT_STEP' });
        return { data: { activatedByUserId: actorId(ctx), activatedAt: now } };
    });
}

export async function revokeNoiMandate(ctx: RequestContext, mandateId: string, input: { readonly expectedVersion: number; readonly code: MandateRevocationCode }, now: Date = new Date()): Promise<NoiMandateView> {
    await assertBenefits(ctx, 'manage', ENTITY, mandateId);
    const code = requireOneOf(input.code, MANDATE_REVOCATION_CODES, 'code');
    return moveMandate(ctx, mandateId, input.expectedVersion, now, 'ERP_NOI_MANDATE_REVOKED', (m) => m.revokedByUserId === ctx.userId && m.revocationCode === code, (m) => {
        if (m.revokedAt !== null) throw new ConflictError('This mandate is not at that step.', { reason: 'ERP_BENEFIT_STEP' });
        return { data: { revokedByUserId: actorId(ctx), revokedAt: now, revocationCode: code }, codes: { code } };
    });
}

/** The mandate somebody files under: in force today, for this employer, and theirs when a signer is named. */
export async function assertNoiMandateLiveInTx(
    db: PrismaTx, ctx: RequestContext, mandateId: string, need: { readonly bookId: string; readonly signerUserId?: string }, now: Date,
): Promise<{ readonly id: string; readonly bookId: string; readonly signerUserId: string }> {
    await lockMandateInTx(db, mandateId);
    const m = await mandateInTx(db, ctx, mandateId);
    if (m.bookId !== need.bookId) throw new ConflictError('This mandate is for another employer.', { reason: 'ERP_BENEFIT_MANDATE_BOOK' });
    const state = mandateState(m, now);
    if (state !== 'LIVE') throw new ConflictError('This mandate is not in force.', { reason: `ERP_BENEFIT_MANDATE_${state}` });
    if (need.signerUserId !== undefined && m.signerUserId !== need.signerUserId) {
        throw new ConflictError('This mandate names somebody else.', { reason: 'ERP_BENEFIT_MANDATE_NOT_YOURS' });
    }
    return { id: m.id, bookId: m.bookId, signerUserId: m.signerUserId };
}

/** Whether a mandate in force names the caller for this employer. */
export async function isNamedSignerInTx(db: PrismaTx, ctx: RequestContext, bookId: string, now: Date): Promise<boolean> {
    const mine = await db.erpNoiMandate.findMany({
        where: { tenantId: ctx.tenantId, bookId, signerUserId: actorId(ctx), activatedAt: { not: null }, revokedAt: null },
        select: { activatedAt: true, revokedAt: true, validFrom: true, validTo: true }, take: TAKE,
    });
    return mine.some((m) => mandateState(m, now) === 'LIVE');
}
