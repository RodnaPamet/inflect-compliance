/**
 * ERP's НАП filing register and authority lifecycle (Inflect Business P14.2b).
 *
 * Every verb takes `erp_accounting.filings_manage` and a person (never an API
 * key, an agent or a job); reading takes `erp_accounting.view`.
 *
 * An AUTHORITY is requested by one person, who receives a one-time
 * activation code shown once (only its SHA-256 is kept, for 24 hours), and is
 * activated by ANOTHER person presenting it (role separation: usecase and
 * CHECK). It stores a vault REFERENCE to the signing secret, never the
 * secret, and is valid for at most 365 days (CHECK). Revocation is final.
 * Expiry is read from `validTo` on НАП's own day, never swept, so an expired or revoked
 * authority blocks a handoff the moment it lapses.
 *
 * An OBLIGATION names the book, service, period, deadline and channel. The
 * channel is the signed portal handoff: direct submission is refused for
 * every service until U17 names one (`NAP_DIRECT_SUBMISSION_SERVICES`). A
 * handoff needs a live authority covering the service and the book's
 * taxpayer; recording the filing needs the portal's reference. A VAT or VIES
 * filing is handed off only with an approved package and closed only by
 * НАП's processing decision on it (P17). A corporate tax or SAF-T filing is
 * handed off and closed only by its attempt (P19, `filing/attempts.ts`), and
 * waved away only when that was approved; when a later approved decision says
 * the filing is owed, a person opens it again. Validity and "today" are days
 * in Sofia, where НАП's days are counted. Nothing here contacts НАП.
 *
 * @module usecases/erp/filings
 */
import { createHash, randomBytes } from 'node:crypto';
import type { ErpFilingService, Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { dateAsDay, dayAsDate, isCalendarDay } from '@/lib/erp/books';
import { ERP_PACKET_SERVICES, isFilingPeriodFor, type ErpPacketService } from '@/lib/erp/filing/contract';
import {
    daysBetween,
    ERP_FILING_SERVICES,
    NAP_AUTHORITY_SERVICES,
    type NapAuthorityServiceCode,
    expiryRemindersDue,
    filingChannelAllowed,
    isVaultReference,
    looksLikeSecret,
    NAP_ACTIVATION_CODE_TTL_MS,
    NAP_AUTHORITY_MAX_DAYS,
    napAuthorityState,
    napToday,
    type ErpFilingServiceCode,
} from '@/lib/erp/nap-authority';
import { isNapCredentialKind, servicesCredentialCannotOpen, type NapCredentialKind } from '@/lib/erp/nap-credential';
import { assertErp, assertErpPerson, erpStaleVersion, isErpRecordId } from './policy';
import { scopeInForceInTx } from './filing/support';
import { assertApprovedPackageInTx, assertNotRequiredInTx, isPackagedService } from './tax-filings';
import { lockTaxBook } from './tax-support';
import { assertErpEffectsOpenInTx } from './cutover/authority';
import { assertHandOffNotLostInTx } from './cutover/lost-effects';

const TAXPAYER = /^[0-9]{9}([0-9]{4})?$/;
// Latin or Cyrillic letters: a portal reference may carry either.
const REF = /^[A-Za-z\u0400-\u04FF0-9 ._:/#№-]{1,120}$/u;

/** Closed codes a revocation carries. */
export const NAP_REVOCATION_CODES = ['MANDATE_ENDED', 'SECRET_COMPROMISED', 'WRONG_SCOPE', 'OTHER'] as const;
export type NapRevocationCode = (typeof NAP_REVOCATION_CODES)[number];

/** Outcomes a person records after checking an authority in the portal. */
export const NAP_CHECK_OUTCOMES = ['OK', 'MISMATCH', 'UNREACHABLE'] as const;

const authoritySelect = {
    id: true, taxpayerId: true, representativeRef: true, services: true, channel: true, credentialKind: true, secretRef: true,
    delegationEvidenceRef: true, validFrom: true, validTo: true, status: true, activationCodeExpiresAt: true,
    requestedByUserId: true, activatedByUserId: true, activatedAt: true, lastCheckedAt: true, lastCheckOutcome: true,
    revokedAt: true, revokedByUserId: true, revocationCode: true, version: true, createdAt: true,
} satisfies Prisma.ErpNapAuthoritySelect;

const filingSelect = {
    id: true, bookId: true, service: true, periodLabel: true, deadline: true, channel: true, status: true,
    authorityId: true, version: true, handedOffAt: true, handedOffByUserId: true, filingReference: true,
    filedOn: true, recordedByUserId: true, createdAt: true,
} satisfies Prisma.ErpFilingObligationSelect;

type AuthorityRow = Prisma.ErpNapAuthorityGetPayload<{ select: typeof authoritySelect }>;
type FilingRow = Prisma.ErpFilingObligationGetPayload<{ select: typeof filingSelect }>;

function authorityView(a: AuthorityRow, now: Date, viewerUserId?: string) {
    const validFrom = dateAsDay(a.validFrom);
    const validTo = dateAsDay(a.validTo);
    const today = napToday(now);
    const state = napAuthorityState({ status: a.status, validFrom, validTo }, today);
    return {
        ...a,
        validFrom,
        validTo,
        state,
        remindersDue: expiryRemindersDue({ status: a.status, validFrom, validTo }, today),
        canActivate: a.status === 'REQUESTED' && !!viewerUserId && viewerUserId !== a.requestedByUserId,
    };
}

function filingView(f: FilingRow) {
    return { ...f, deadline: dateAsDay(f.deadline), filedOn: f.filedOn ? dateAsDay(f.filedOn) : null };
}

function hashCode(code: string): string {
    return createHash('sha256').update(code, 'utf8').digest('hex');
}

function cleanRef(value: unknown, fieldName: string): string {
    const v = typeof value === 'string' ? sanitizePlainText(value).trim() : '';
    // A secret is named as one first, so the person learns why it was refused.
    if (looksLikeSecret(v)) throw badRequest('A secret is never stored here, only a reference to it.', { reason: 'ERP_SECRET_REFUSED', field: fieldName });
    if (!REF.test(v)) throw badRequest('A reference is 1 to 120 letters, digits or ._:/#№-.', { reason: 'ERP_FIELD_INVALID', field: fieldName });
    return v;
}

function cleanServices(value: unknown): ErpFilingService[] {
    if (!Array.isArray(value) || value.length < 1 || value.length > NAP_AUTHORITY_SERVICES.length) {
        throw badRequest('An authority covers 1 or more known services.', { reason: 'ERP_FIELD_INVALID', field: 'services' });
    }
    const set = new Set<string>();
    for (const s of value) {
        if (!(NAP_AUTHORITY_SERVICES as readonly string[]).includes(s)) throw badRequest('Unknown service.', { reason: 'ERP_FIELD_INVALID', field: 'services' });
        set.add(s);
    }
    return [...set].sort() as ErpFilingService[];
}

// ─── Authorities ──────────────────────────────────────────────────────────

export interface NapAuthorityRequestInput {
    taxpayerId: string;
    representativeRef: string;
    services: NapAuthorityServiceCode[];
    /** What the representative signs with. Which kind, never the code or the key. */
    credentialKind: NapCredentialKind;
    secretRef: string;
    delegationEvidenceRef: string;
    validFrom: string;
    validTo: string;
}

/**
 * Request an authority. Returns it with the one-time activation code, shown
 * this once and kept only as a hash.
 */
export async function requestNapAuthority(ctx: RequestContext, input: NapAuthorityRequestInput, now: Date = new Date()) {
    await assertErpPerson(ctx, 'filings_manage', 'ErpNapAuthority');
    const taxpayerId = typeof input.taxpayerId === 'string' ? input.taxpayerId.replace(/\s+/g, '') : '';
    if (!TAXPAYER.test(taxpayerId)) throw badRequest('A taxpayer id is 9 or 13 digits.', { reason: 'ERP_FIELD_INVALID', field: 'taxpayerId' });
    const representativeRef = cleanRef(input.representativeRef, 'representativeRef');
    const delegationEvidenceRef = cleanRef(input.delegationEvidenceRef, 'delegationEvidenceRef');
    if (typeof input.secretRef === 'string' && looksLikeSecret(input.secretRef)) {
        throw badRequest('A secret is never stored here, only a reference to it.', { reason: 'ERP_SECRET_REFUSED', field: 'secretRef' });
    }
    if (!isVaultReference(input.secretRef)) throw badRequest('The secret reference is vault://<store>/<path>.', { reason: 'ERP_FIELD_INVALID', field: 'secretRef' });
    const services = cleanServices(input.services);
    if (!isNapCredentialKind(input.credentialKind)) throw badRequest('Say what the representative signs with: KEP or PIK.', { reason: 'ERP_FIELD_INVALID', field: 'credentialKind' });
    const closed = servicesCredentialCannotOpen(input.credentialKind, services);
    if (closed.length > 0) {
        throw badRequest('The revenue agency takes these services with an electronic signature only.', { reason: 'ERP_NAP_CREDENTIAL_NOT_ACCEPTED', field: 'credentialKind', services: closed });
    }
    if (!isCalendarDay(input.validFrom) || !isCalendarDay(input.validTo)) throw badRequest('Validity dates are YYYY-MM-DD.', { reason: 'ERP_FIELD_INVALID', field: 'validTo' });
    const span = daysBetween(input.validFrom, input.validTo);
    if (span < 0) throw badRequest('An authority ends on or after it starts.', { reason: 'ERP_FIELD_INVALID', field: 'validTo' });
    if (span > NAP_AUTHORITY_MAX_DAYS) {
        throw badRequest('An authority is valid for at most 365 days.', { reason: 'ERP_NAP_AUTHORITY_TOO_LONG', maxDays: NAP_AUTHORITY_MAX_DAYS });
    }
    if (input.validTo < napToday(now)) throw badRequest('An authority cannot end in the past.', { reason: 'ERP_FIELD_INVALID', field: 'validTo' });

    const code = `nac_${randomBytes(24).toString('base64url')}`;
    return runInTenantContext(ctx, async (db) => {
        const authority = await db.erpNapAuthority.create({
            data: {
                tenantId: ctx.tenantId, taxpayerId, representativeRef, services, credentialKind: input.credentialKind, secretRef: input.secretRef,
                delegationEvidenceRef, validFrom: dayAsDate(input.validFrom), validTo: dayAsDate(input.validTo),
                activationCodeHash: hashCode(code), activationCodeExpiresAt: new Date(now.getTime() + NAP_ACTIVATION_CODE_TTL_MS),
                requestedByUserId: ctx.userId as string,
            },
            select: authoritySelect,
        });
        await logEvent(db, ctx, {
            action: 'ERP_NAP_AUTHORITY_REQUESTED', entityType: 'ErpNapAuthority', entityId: authority.id,
            detailsJson: { category: 'custom', event: 'erp_nap_authority_requested', services, credentialKind: input.credentialKind, validTo: input.validTo },
        });
        return { authority: authorityView(authority, now, ctx.userId), activationCode: code };
    });
}

/**
 * Activate a requested authority with its one-time code. Never by the person
 * who requested it; the code is spent by a conditional claim, so it works
 * once.
 */
export async function activateNapAuthority(
    ctx: RequestContext,
    authorityId: string,
    input: { activationCode: string; expectedVersion: number },
    now: Date = new Date(),
) {
    await assertErpPerson(ctx, 'filings_manage', 'ErpNapAuthority', authorityId);
    if (!isErpRecordId(authorityId)) throw notFound('Authority not found.');
    return runInTenantContext(ctx, async (db) => {
        const found = await db.erpNapAuthority.findFirst({ where: { id: authorityId, tenantId: ctx.tenantId }, select: authoritySelect });
        if (!found) throw notFound('Authority not found.');
        if (found.requestedByUserId === ctx.userId) {
            throw new ConflictError('An authority is activated by somebody other than who requested it.', { reason: 'ERP_NAP_AUTHORITY_SAME_PERSON' });
        }
        if (found.status !== 'REQUESTED') throw new ConflictError('This authority is not waiting for activation.', { reason: 'ERP_NAP_AUTHORITY_NOT_REQUESTED' });
        if (found.version !== input.expectedVersion) throw erpStaleVersion('authority', authorityView(found, now, ctx.userId));
        const code = typeof input.activationCode === 'string' ? input.activationCode : '';
        const claimed = await db.erpNapAuthority.updateMany({
            where: {
                id: authorityId, tenantId: ctx.tenantId, status: 'REQUESTED', version: input.expectedVersion,
                activationCodeHash: hashCode(code), activationCodeExpiresAt: { gt: now },
            },
            data: {
                status: 'ACTIVE', activationCodeHash: null, activationCodeExpiresAt: null,
                activatedByUserId: ctx.userId, activatedAt: now, version: { increment: 1 },
            },
        });
        if (claimed.count !== 1) {
            throw new ConflictError('The activation code is wrong, spent or expired.', { reason: 'ERP_NAP_ACTIVATION_CODE_INVALID' });
        }
        const active = await db.erpNapAuthority.findFirstOrThrow({ where: { id: authorityId, tenantId: ctx.tenantId }, select: authoritySelect });
        await logEvent(db, ctx, {
            action: 'ERP_NAP_AUTHORITY_ACTIVATED', entityType: 'ErpNapAuthority', entityId: active.id,
            detailsJson: { category: 'custom', event: 'erp_nap_authority_activated' },
        });
        return authorityView(active, now, ctx.userId);
    });
}

/** Revoke an authority for good. Every handoff under it stops at once. */
export async function revokeNapAuthority(
    ctx: RequestContext,
    authorityId: string,
    input: { revocationCode: NapRevocationCode; expectedVersion: number },
    now: Date = new Date(),
) {
    await assertErpPerson(ctx, 'filings_manage', 'ErpNapAuthority', authorityId);
    if (!isErpRecordId(authorityId)) throw notFound('Authority not found.');
    if (!NAP_REVOCATION_CODES.includes(input.revocationCode)) throw badRequest('A revocation names its code.', { reason: 'ERP_FIELD_INVALID', field: 'revocationCode' });
    return runInTenantContext(ctx, async (db) => {
        // The lock a handoff takes: a handoff in flight finishes first, and
        // none starts under this authority after the revocation commits.
        await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `erp-nap-authority:${authorityId}`);
        const found = await db.erpNapAuthority.findFirst({ where: { id: authorityId, tenantId: ctx.tenantId }, select: authoritySelect });
        if (!found) throw notFound('Authority not found.');
        if (found.status === 'REVOKED') return { ...authorityView(found, now, ctx.userId), replayed: true };
        if (found.version !== input.expectedVersion) throw erpStaleVersion('authority', authorityView(found, now, ctx.userId));
        const revoked = await db.erpNapAuthority.update({
            where: { id: found.id },
            data: {
                status: 'REVOKED', revokedAt: now, revokedByUserId: ctx.userId, revocationCode: input.revocationCode,
                activationCodeHash: null, activationCodeExpiresAt: null, version: found.version + 1,
            },
            select: authoritySelect,
        });
        await logEvent(db, ctx, {
            action: 'ERP_NAP_AUTHORITY_REVOKED', entityType: 'ErpNapAuthority', entityId: revoked.id,
            detailsJson: { category: 'custom', event: 'erp_nap_authority_revoked', revocationCode: input.revocationCode },
        });
        return { ...authorityView(revoked, now, ctx.userId), replayed: false };
    });
}

/** Record what a person saw when checking an authority in the portal. */
export async function recordNapAuthorityCheck(
    ctx: RequestContext,
    authorityId: string,
    input: { outcome: (typeof NAP_CHECK_OUTCOMES)[number] },
    now: Date = new Date(),
) {
    await assertErpPerson(ctx, 'filings_manage', 'ErpNapAuthority', authorityId);
    if (!isErpRecordId(authorityId)) throw notFound('Authority not found.');
    if (!NAP_CHECK_OUTCOMES.includes(input.outcome)) throw badRequest('Unknown check outcome.', { reason: 'ERP_FIELD_INVALID', field: 'outcome' });
    return runInTenantContext(ctx, async (db) => {
        const found = await db.erpNapAuthority.findFirst({ where: { id: authorityId, tenantId: ctx.tenantId }, select: { id: true } });
        if (!found) throw notFound('Authority not found.');
        // A check moves no version: background evidence never makes a page stale.
        const checked = await db.erpNapAuthority.update({
            where: { id: found.id }, data: { lastCheckedAt: now, lastCheckOutcome: input.outcome }, select: authoritySelect,
        });
        await logEvent(db, ctx, {
            action: 'ERP_NAP_AUTHORITY_CHECKED', entityType: 'ErpNapAuthority', entityId: checked.id,
            detailsJson: { category: 'custom', event: 'erp_nap_authority_checked', outcome: input.outcome },
        });
        return authorityView(checked, now, ctx.userId);
    });
}

/** The workspace's authorities with their state today. The secret reference is shown; there is no secret. */
export async function listNapAuthorities(ctx: RequestContext, now: Date = new Date()) {
    await assertErp(ctx, 'view', 'ErpNapAuthority');
    return runInTenantContext(ctx, async (db) => {
        const rows = await db.erpNapAuthority.findMany({
            where: { tenantId: ctx.tenantId }, orderBy: [{ validTo: 'desc' }, { id: 'asc' }], take: 200, select: authoritySelect,
        });
        return rows.map((r) => authorityView(r, now, ctx.userId));
    });
}

/**
 * The authority a handoff may go under, read in the caller's transaction:
 * ACTIVE today, covering the service and the taxpayer. Anything else
 * refuses by name.
 */
export async function assertNapAuthorityLiveInTx(
    db: PrismaTx,
    tenantId: string,
    authorityId: string,
    need: { service: ErpFilingService; taxpayerId: string },
    now: Date,
) {
    // Row lock: a revocation committing meanwhile is seen, never raced past.
    await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `erp-nap-authority:${authorityId}`);
    const a = await db.erpNapAuthority.findFirst({ where: { id: authorityId, tenantId }, select: authoritySelect });
    if (!a) throw notFound('Authority not found.');
    const state = napAuthorityState({ status: a.status, validFrom: dateAsDay(a.validFrom), validTo: dateAsDay(a.validTo) }, napToday(now));
    if (state !== 'ACTIVE') {
        throw new ConflictError('This authority cannot be used now.', { reason: `ERP_NAP_AUTHORITY_${state}` });
    }
    if (!a.services.includes(need.service)) throw new ConflictError('This authority does not cover the service.', { reason: 'ERP_NAP_AUTHORITY_SERVICE' });
    if (a.taxpayerId !== need.taxpayerId) throw new ConflictError('This authority is for another taxpayer.', { reason: 'ERP_NAP_AUTHORITY_TAXPAYER' });
    return a;
}

// ─── Obligations ──────────────────────────────────────────────────────────

export interface ErpFilingInput {
    bookId: string;
    service: ErpFilingServiceCode;
    periodLabel: string;
    deadline: string;
    channel?: 'PORTAL_HANDOFF' | 'NAP_DIRECT';
    authorityId?: string | null;
}

/** Add an obligation to the register. The same book, service and period replays. */
export async function createErpFiling(ctx: RequestContext, input: ErpFilingInput) {
    await assertErpPerson(ctx, 'filings_manage', 'ErpFilingObligation');
    if (!(ERP_FILING_SERVICES as readonly string[]).includes(input.service)) throw badRequest('Unknown service.', { reason: 'ERP_FIELD_INVALID', field: 'service' });
    if (!isFilingPeriodFor(input.service, input.periodLabel)) throw badRequest('The period is YYYY-MM, or YYYY for an annual return.', { reason: 'ERP_FIELD_INVALID', field: 'periodLabel' });
    if (!isCalendarDay(input.deadline)) throw badRequest('The deadline is YYYY-MM-DD.', { reason: 'ERP_FIELD_INVALID', field: 'deadline' });
    const channel = input.channel ?? 'PORTAL_HANDOFF';
    if (!filingChannelAllowed(input.service, channel)) {
        throw new ConflictError('Direct submission is not enabled for this service; use the portal handoff.', { reason: 'ERP_FILING_CHANNEL_NOT_VERIFIED' });
    }
    if (!isErpRecordId(input.bookId)) throw notFound('Book not found.');
    return runInTenantContext(ctx, async (db) => {
        const book = await db.erpBook.findFirst({ where: { id: input.bookId, tenantId: ctx.tenantId }, select: { id: true } });
        if (!book) throw notFound('Book not found.');
        if (input.authorityId) {
            const a = await db.erpNapAuthority.findFirst({ where: { id: input.authorityId, tenantId: ctx.tenantId }, select: { id: true } });
            if (!a) throw notFound('Authority not found.');
        }
        const { filing, replayed } = await findOrAddFilingInTx(db, ctx, {
            bookId: input.bookId, service: input.service, periodLabel: input.periodLabel, deadline: input.deadline, channel, authorityId: input.authorityId ?? null,
        });
        return { ...filingView(filing), replayed };
    });
}

/** One filing per book, service and period, added once however many ask at the same time. */
async function findOrAddFilingInTx(
    db: PrismaTx,
    ctx: RequestContext,
    input: { bookId: string; service: ErpFilingService; periodLabel: string; deadline: string; channel: 'PORTAL_HANDOFF' | 'NAP_DIRECT'; authorityId: string | null },
): Promise<{ filing: FilingRow; replayed: boolean }> {
    await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `erp-filing:${input.bookId}:${input.service}:${input.periodLabel}`);
    const existing = await db.erpFilingObligation.findFirst({
        where: { tenantId: ctx.tenantId, bookId: input.bookId, service: input.service, periodLabel: input.periodLabel }, select: filingSelect,
    });
    if (existing) return { filing: existing, replayed: true };
    const filing = await db.erpFilingObligation.create({
        data: {
            tenantId: ctx.tenantId, bookId: input.bookId, service: input.service, periodLabel: input.periodLabel,
            deadline: dayAsDate(input.deadline), channel: input.channel, authorityId: input.authorityId, createdByUserId: ctx.userId,
        },
        select: filingSelect,
    });
    await logEvent(db, ctx, {
        action: 'ERP_FILING_ADDED', entityType: 'ErpFilingObligation', entityId: filing.id,
        detailsJson: { category: 'custom', event: 'erp_filing_added', service: input.service, periodLabel: input.periodLabel, channel: input.channel },
    });
    return { filing, replayed: false };
}

/**
 * The register's filing an attempt belongs to, added when nobody had yet.
 * Null when there is none and nobody has said when it is due. The caller
 * holds the book's lock and has asked who may do this.
 */
export async function ensureErpFilingInTx(
    db: PrismaTx, ctx: RequestContext, input: { bookId: string; service: ErpPacketService; periodLabel: string; deadline: string | null },
) {
    if (input.deadline === null) {
        return db.erpFilingObligation.findFirst({
            where: { tenantId: ctx.tenantId, bookId: input.bookId, service: input.service, periodLabel: input.periodLabel }, select: filingSelect,
        });
    }
    return (await findOrAddFilingInTx(db, ctx, { ...input, deadline: input.deadline, channel: 'PORTAL_HANDOFF', authorityId: null })).filing;
}

/** Whether a service is filed by attempts of an approved packet (P19). */
function isPacketService(service: string): service is ErpPacketService {
    return (ERP_PACKET_SERVICES as readonly string[]).includes(service);
}

/** The register, by deadline. */
export async function listErpFilings(ctx: RequestContext, query: { bookId?: string; status?: FilingRow['status'] } = {}) {
    await assertErp(ctx, 'view', 'ErpFilingObligation');
    return runInTenantContext(ctx, async (db) => {
        const rows = await db.erpFilingObligation.findMany({
            where: { tenantId: ctx.tenantId, ...(query.bookId ? { bookId: query.bookId } : {}), ...(query.status ? { status: query.status } : {}) },
            orderBy: [{ deadline: 'asc' }, { id: 'asc' }],
            take: 200,
            select: filingSelect,
        });
        return rows.map(filingView);
    });
}

async function readFiling(db: PrismaTx, ctx: RequestContext, filingId: string) {
    if (!isErpRecordId(filingId)) throw notFound('Filing not found.');
    const f = await db.erpFilingObligation.findFirst({ where: { id: filingId, tenantId: ctx.tenantId }, select: { ...filingSelect, book: { select: { taxpayerId: true } } } });
    if (!f) throw notFound('Filing not found.');
    return f;
}

/**
 * The filing as it stands under the book's lock, which every step of a tax
 * package takes too: a withdrawal, an approval and a handoff decide in turn.
 */
async function lockFiling(db: PrismaTx, ctx: RequestContext, filingId: string) {
    await lockTaxBook(db, (await readFiling(db, ctx, filingId)).bookId);
    return readFiling(db, ctx, filingId);
}

/**
 * Hand a filing off through the signed portal under a live authority. The
 * package itself is prepared and signed outside Inflect; this records that
 * it was handed off, by whom and under which authority. `recordsLostEffectId`
 * records a filing made before a restore and settled outside ERP: without it
 * that filing is not handed off again.
 */
export async function handOffErpFiling(
    ctx: RequestContext,
    filingId: string,
    input: { authorityId: string; expectedVersion: number; recordsLostEffectId?: string },
    now: Date = new Date(),
) {
    await assertErpPerson(ctx, 'filings_manage', 'ErpFilingObligation', filingId);
    return runInTenantContext(ctx, async (db) => {
        const f = await lockFiling(db, ctx, filingId);
        if (f.status === 'HANDED_OFF' && f.authorityId === input.authorityId && f.version === input.expectedVersion + 1) {
            const { book: _book, ...rest } = f;
            return { ...filingView(rest), replayed: true };
        }
        if (f.status !== 'OPEN') throw new ConflictError('This filing is not open.', { reason: 'ERP_FILING_NOT_OPEN' });
        if (f.version !== input.expectedVersion) {
            const { book: _book, ...rest } = f;
            throw erpStaleVersion('filing', filingView(rest));
        }
        if (isPacketService(f.service)) {
            throw new ConflictError('This filing is handed off from its approved packet. Prepare an attempt there.', { reason: 'ERP_FILING_NEEDS_ATTEMPT' });
        }
        if (!filingChannelAllowed(f.service as ErpFilingServiceCode, f.channel)) {
            throw new ConflictError('Direct submission is not enabled for this service; use the portal handoff.', { reason: 'ERP_FILING_CHANNEL_NOT_VERIFIED' });
        }
        await assertNapAuthorityLiveInTx(db, ctx.tenantId, input.authorityId, { service: f.service, taxpayerId: f.book.taxpayerId }, now);
        if (isPackagedService(f.service)) await assertApprovedPackageInTx(db, ctx.tenantId, f.bookId, f.service, f.periodLabel);
        // Social insurance is filed by whoever runs the payroll, which moves to ERP on its own day.
        await assertErpEffectsOpenInTx(db, ctx, { bookId: f.bookId, domain: f.service === 'SOCIAL_INSURANCE_DECLARATION' ? 'PAYROLL' : 'FILINGS', act: 'SEND' });
        await assertHandOffNotLostInTx(db, ctx, { bookId: f.bookId, kind: 'FILING', sourceReference: f.id, recordId: f.id, recordsLostEffectId: input.recordsLostEffectId });
        const done = await db.erpFilingObligation.update({
            where: { id: f.id },
            data: { status: 'HANDED_OFF', authorityId: input.authorityId, handedOffAt: now, handedOffByUserId: ctx.userId, version: f.version + 1 },
            select: filingSelect,
        });
        await logEvent(db, ctx, {
            action: 'ERP_FILING_HANDED_OFF', entityType: 'ErpFilingObligation', entityId: done.id,
            detailsJson: { category: 'custom', event: 'erp_filing_handed_off', authorityId: input.authorityId, service: done.service },
        });
        return { ...filingView(done), replayed: false };
    });
}

const OUTCOME_FROM = { FILED: 'HANDED_OFF', NOT_REQUIRED: 'OPEN', OPEN: 'NOT_REQUIRED' } as const;
const OUTCOME_ACTION = { FILED: 'ERP_FILING_FILED', NOT_REQUIRED: 'ERP_FILING_NOT_REQUIRED', OPEN: 'ERP_FILING_REOPENED' } as const;

/**
 * A corporate tax or SAF-T filing leaves "owed" and comes back to it only on
 * the scope decision in force: a person who found out later that the company
 * does owe the filing is not held to the earlier answer.
 */
async function assertScopeSaysInTx(db: PrismaTx, ctx: RequestContext, f: { bookId: string; service: ErpPacketService; periodLabel: string }, outcome: 'NOT_REQUIRED' | 'OPEN') {
    const decision = (await scopeInForceInTx(db, ctx, f.bookId, f.service, f.periodLabel))?.scopeDecision;
    if (outcome === 'NOT_REQUIRED' && decision !== 'OUT_OF_SCOPE') {
        throw new ConflictError('It was not approved that this filing is not owed. Decide that first.', { reason: 'ERP_FILING_SCOPE_NOT_APPROVED' });
    }
    if (outcome === 'OPEN' && decision !== 'IN_SCOPE') {
        throw new ConflictError('It was not approved that this filing is owed. Decide that first.', { reason: 'ERP_FILING_SCOPE_NOT_APPROVED' });
    }
}

/** One number stands for one submission in the whole workspace, whichever register holds it. */
async function assertReferenceFreeInTx(db: PrismaTx, ctx: RequestContext, filingId: string, filingReference: string) {
    // The lock a VAT receipt and an attempt's receipt take, so one number is never given to two at once.
    await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `erp-tax-incoming:${ctx.tenantId}:${filingReference}`);
    const held = { where: { tenantId: ctx.tenantId, incomingNumber: filingReference }, select: { id: true } };
    const used = (await db.erpFilingObligation.findFirst({ where: { tenantId: ctx.tenantId, filingReference, id: { not: filingId } }, select: { id: true } }))
        ?? (await db.erpTaxPackage.findFirst(held))
        ?? (await db.erpFilingAttempt.findFirst(held));
    if (used) throw new ConflictError('Another filing has this incoming number.', { reason: 'ERP_TAX_INCOMING_NUMBER_USED' });
}

/** Record the portal's receipt for a handed-off filing, mark an open one not required, or open one again that is owed after all. */
export async function recordErpFilingOutcome(
    ctx: RequestContext,
    filingId: string,
    input: { outcome: 'FILED' | 'NOT_REQUIRED' | 'OPEN'; filingReference?: string; filedOn?: string; expectedVersion: number },
) {
    await assertErpPerson(ctx, 'filings_manage', 'ErpFilingObligation', filingId);
    if (input.outcome === 'FILED' && (!input.filedOn || !isCalendarDay(input.filedOn))) throw badRequest('The filing day is YYYY-MM-DD.', { reason: 'ERP_FIELD_INVALID', field: 'filedOn' });
    const filingReference = input.outcome === 'FILED' ? cleanRef(input.filingReference, 'filingReference') : null;
    return runInTenantContext(ctx, async (db) => {
        const f = await lockFiling(db, ctx, filingId);
        const { book: _book, ...rest } = f;
        if (f.status === input.outcome && f.version === input.expectedVersion + 1) return { ...filingView(rest), replayed: true };
        if (isPacketService(f.service) && input.outcome === 'FILED') {
            throw new ConflictError('An incoming number does not close this filing. Record НАП\'s decision on the attempt.', { reason: 'ERP_FILING_NEEDS_PROCESSING_DECISION' });
        }
        // A VAT or VIES filing is not required only while nothing in the books says it is, so it is never opened again.
        if (f.status !== OUTCOME_FROM[input.outcome] || (input.outcome === 'OPEN' && !isPacketService(f.service))) throw new ConflictError('This filing cannot move to that state.', { reason: 'ERP_FILING_STATE' });
        if (f.version !== input.expectedVersion) throw erpStaleVersion('filing', filingView(rest));
        if (isPackagedService(f.service)) {
            // НАП's processing decision closes it, recorded on the package (P17).
            if (input.outcome === 'FILED') {
                throw new ConflictError('An incoming number does not close this filing. Record НАП\'s decision on the package.', { reason: 'ERP_FILING_NEEDS_PROCESSING_DECISION' });
            }
            await assertNotRequiredInTx(db, ctx, f.bookId, f.service, f.periodLabel);
        }
        if (isPacketService(f.service) && input.outcome !== 'FILED') {
            await assertScopeSaysInTx(db, ctx, { bookId: f.bookId, service: f.service, periodLabel: f.periodLabel }, input.outcome);
        }
        if (filingReference) await assertReferenceFreeInTx(db, ctx, f.id, filingReference);
        const done = await db.erpFilingObligation.update({
            where: { id: f.id },
            data: {
                status: input.outcome, version: f.version + 1, recordedByUserId: ctx.userId,
                ...(input.outcome === 'FILED' ? { filingReference, filedOn: dayAsDate(input.filedOn as string) } : {}),
            },
            select: filingSelect,
        });
        await logEvent(db, ctx, {
            action: OUTCOME_ACTION[input.outcome],
            entityType: 'ErpFilingObligation', entityId: done.id,
            detailsJson: { category: 'custom', event: OUTCOME_ACTION[input.outcome].toLowerCase(), service: done.service, periodLabel: done.periodLabel },
        });
        return { ...filingView(done), replayed: false };
    });
}
