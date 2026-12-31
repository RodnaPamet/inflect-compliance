/**
 * Shared pieces of CRM's usecases (Inflect Business P03): the timeline writer,
 * the member check, the optimistic-version refusal, and how a
 * name, an address or a phone number is stored.
 */
import type { Prisma, CrmContactChannel, CrmTimelineKind } from '@prisma/client';
import type { PrismaTx } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { badRequest, ConflictError } from '@/lib/errors/types';
import { CONFINED_ROLES } from '@/lib/roles';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { hashForLookup } from '@/lib/security/encryption';
import { emailForLookup, phoneForLookup } from '@/lib/crm/normalize';
import { assertSeatsInTx } from '@/lib/server/module-seat-people';

/** Page size bounds for every CRM list. */
export const CRM_PAGE_DEFAULT = 50;
export const CRM_PAGE_MAX = 100;

export function pageSize(limit: number | undefined): number {
    if (!limit || !Number.isFinite(limit)) return CRM_PAGE_DEFAULT;
    return Math.min(Math.max(1, Math.floor(limit)), CRM_PAGE_MAX);
}

/** The longest note or message CRM keeps, in characters. */
export const CRM_TEXT_MAX = 10_000;

/** Free text as stored: sanitised as plain text, trimmed, bounded. Null for nothing. */
export function crmText(value: string | null | undefined): string | null {
    if (value === null || value === undefined) return null;
    const clean = sanitizePlainText(value).trim();
    if (!clean) return null;
    if (clean.length > CRM_TEXT_MAX) {
        throw badRequest('The text is too long.', { reason: 'CRM_TEXT_TOO_LONG', max: CRM_TEXT_MAX });
    }
    return clean;
}

/** Append one timeline fact. Ids only in `data`; `body` is a note's text. */
export async function appendTimeline(
    db: PrismaTx,
    ctx: RequestContext,
    entry: {
        kind: CrmTimelineKind;
        accountId?: string | null;
        personId?: string | null;
        leadId?: string | null;
        body?: string | null;
        data?: Prisma.InputJsonValue;
    },
): Promise<{ id: string }> {
    return db.crmTimelineEvent.create({
        data: {
            tenantId: ctx.tenantId,
            kind: entry.kind,
            accountId: entry.accountId ?? null,
            personId: entry.personId ?? null,
            leadId: entry.leadId ?? null,
            actorUserId: ctx.userId ?? null,
            body: entry.body ?? null,
            ...(entry.data !== undefined ? { dataJson: entry.data } : {}),
        },
        select: { id: true },
    });
}

/**
 * Refuse a person who is not an ACTIVE member of this workspace, whose role opens no
 * module (a guest of a project), or who has no seat in CRM where seats are counted.
 */
export async function assertActiveMember(db: PrismaTx, ctx: RequestContext, userId: string): Promise<void> {
    const member = await db.tenantMembership.findFirst({
        where: { tenantId: ctx.tenantId, userId, status: 'ACTIVE', role: { notIn: [...CONFINED_ROLES] } },
        select: { id: true },
    });
    const notAMember = badRequest('That person is not an active member of this workspace.', { reason: 'CRM_OWNER_NOT_MEMBER' });
    if (!member) throw notAMember;
    await assertSeatsInTx(db, ctx, 'CRM', [userId], notAMember);
}

/** The record moved since the caller read it. */
export function staleVersion(entity: string, current: number): ConflictError {
    return new ConflictError('This record was changed by someone else. Reload it and try again.', {
        reason: 'CRM_STALE_VERSION',
        entity,
        currentVersion: current,
    });
}

/**
 * The keyed lookup hash of an e-mail address or a phone number, in CRM's own
 * domain (`crm:email:` / `crm:phone:`), so a CRM hash never equals the hash
 * that signs a member in. Null when the value is not an address or a number.
 */
export function crmEmailHash(value: string | null | undefined): string | null {
    const v = emailForLookup(value);
    return v ? hashForLookup(`crm:email:${v}`) : null;
}

export function crmPhoneHash(value: string | null | undefined): string | null {
    const v = phoneForLookup(value);
    return v ? hashForLookup(`crm:phone:${v}`) : null;
}

/**
 * Serialise every fact about one contact point in this workspace, for the
 * rest of the transaction: a suppression, a lift, a consent withdrawal, a
 * stop given back from the sink's record, and campaign dispatch checking the
 * address again before it sends (P09.2a2). So a stop and a send to the same
 * address never overlap: whichever commits first, the other sees it.
 */
export async function lockCrmContactPointInTx(db: PrismaTx, tenantId: string, channel: CrmContactChannel, hash: string): Promise<void> {
    await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `crm-suppression:${tenantId}:${channel}:${hash}`);
}

/**
 * An e-mail address and its hash as stored, or both null. A value that is
 * given but is not an address is refused, never stored unhashed.
 */
export function crmEmail(value: string | null | undefined): { emailAddress: string | null; emailHash: string | null } {
    const raw = (value ?? '').trim();
    if (!raw) return { emailAddress: null, emailHash: null };
    const hash = crmEmailHash(raw);
    if (!hash) throw badRequest('That e-mail address is not valid.', { reason: 'CRM_EMAIL_INVALID' });
    return { emailAddress: raw.toLowerCase(), emailHash: hash };
}

export function crmPhone(value: string | null | undefined): { phoneNumber: string | null; phoneHash: string | null } {
    const raw = (value ?? '').trim();
    if (!raw) return { phoneNumber: null, phoneHash: null };
    const hash = crmPhoneHash(raw);
    if (!hash) throw badRequest('That phone number is not valid.', { reason: 'CRM_PHONE_INVALID' });
    return { phoneNumber: raw, phoneHash: hash };
}

/** The longest name CRM keeps, in characters. */
export const CRM_NAME_MAX = 300;

/** A name as stored: plain text, trimmed, bounded. Null for nothing. */
export function crmName(value: string | null | undefined): string | null {
    if (value === null || value === undefined) return null;
    const clean = sanitizePlainText(value).trim().replace(/\s+/g, ' ');
    if (!clean) return null;
    if (clean.length > CRM_NAME_MAX) {
        throw badRequest('The name is too long.', { reason: 'CRM_NAME_TOO_LONG', max: CRM_NAME_MAX });
    }
    return clean;
}

/** A unique-constraint violation from Prisma. */
export function isUniqueViolation(err: unknown): boolean {
    return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 'P2002';
}
