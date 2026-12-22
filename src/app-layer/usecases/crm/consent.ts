/**
 * CRM consent, the team's side (Inflect Business P03.1b): record that a
 * contact point withdrew, and read whether it may be sent to for a purpose.
 *
 * A seller, an import or a merge can only WITHDRAW (database CHECK
 * `CrmConsentEvent_grant_evidence`); a grant comes only from the prospect's
 * own form submission. The facts are per contact point (its keyed hash, never
 * the address) and purpose, and a withdrawal outranks every grant, earlier or
 * later (`consentEligibility`): a form sent in after a withdrawal is recorded
 * and does not make the address sendable again.
 */
import type { CrmContactChannel } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest } from '@/lib/errors/types';
import { CRM_PURPOSE_KEY } from '@/lib/crm/intake-definition';
import {
    consentEligibility,
    CRM_CONSENT_WITHDRAWAL_CODES,
    CRM_EVERY_PURPOSE,
    type ConsentEligibility,
    type ConsentFact,
    type CrmConsentWithdrawalCode,
} from '@/lib/crm/consent';
import { assertCrm } from './policy';
import { crmEmailHash, crmPhoneHash, lockCrmContactPointInTx } from './records';
import { appendOptOutPushInTx } from './marketing-optout-push';

export interface CrmContactPoint {
    channel: CrmContactChannel;
    /** The address or the number, as typed. Hashed here, never stored. */
    value: string;
}

/** The keyed hash of a contact point, refused when it is not an address or a number. */
export function contactHashOf(contact: CrmContactPoint): string {
    const hash = contact.channel === 'EMAIL' ? crmEmailHash(contact.value) : crmPhoneHash(contact.value);
    if (!hash) {
        throw badRequest(
            contact.channel === 'EMAIL' ? 'That e-mail address is not valid.' : 'That phone number is not valid.',
            { reason: contact.channel === 'EMAIL' ? 'CRM_EMAIL_INVALID' : 'CRM_PHONE_INVALID' },
        );
    }
    return hash;
}

function purposeOf(value: string, allowEvery: boolean): string {
    if (allowEvery && value === CRM_EVERY_PURPOSE) return value;
    if (!CRM_PURPOSE_KEY.test(value)) throw badRequest('That is not a purpose code.', { reason: 'CRM_PURPOSE_KEY' });
    return value;
}

/**
 * The fact that decides a contact point's eligibility for `purposeKey`, of
 * those that apply (a grant for the purpose, or a withdrawal from it or from
 * every purpose). The database orders exactly as `consentEligibility` does
 * (WITHDRAWN before GRANTED by the enum's order, then instant, then id), so
 * one row decides, and no length of history can push a withdrawal out of the
 * read.
 */
export async function readDecidingConsentFacts(
    db: PrismaTx,
    tenantId: string,
    channel: CrmContactChannel,
    contactHash: string,
    purposeKey: string,
): Promise<ConsentFact[]> {
    return db.crmConsentEvent.findMany({
        where: {
            tenantId,
            channel,
            contactHash,
            OR: [{ purposeKey }, { kind: 'WITHDRAWN', purposeKey: CRM_EVERY_PURPOSE }],
        },
        orderBy: [{ kind: 'desc' }, { occurredAt: 'desc' }, { id: 'desc' }],
        take: 1,
        select: { id: true, purposeKey: true, kind: true, occurredAt: true, withdrawalCode: true },
    });
}

/**
 * Record a withdrawal for a contact point, from one purpose or from every
 * purpose (`*`). Any member who can see CRM may record it: honouring an
 * opt-out is never a privilege.
 */
export async function recordCrmConsentWithdrawal(
    ctx: RequestContext,
    input: CrmContactPoint & { purposeKey: string; code: CrmConsentWithdrawalCode },
): Promise<{ id: string }> {
    await assertCrm(ctx, 'view', 'CrmConsentEvent');
    if (!(CRM_CONSENT_WITHDRAWAL_CODES as readonly string[]).includes(input.code)) {
        throw badRequest('That is not a withdrawal code.', { reason: 'CRM_CONSENT_WITHDRAWAL_CODE' });
    }
    const purposeKey = purposeOf(input.purposeKey, true);
    const contactHash = contactHashOf(input);
    return runInTenantContext(ctx, async (db) => {
        // Never beside a campaign send to the same address: one waits for the other.
        await lockCrmContactPointInTx(db, ctx.tenantId, input.channel, contactHash);
        const row = await db.crmConsentEvent.create({
            data: {
                tenantId: ctx.tenantId,
                channel: input.channel,
                contactHash,
                purposeKey,
                kind: 'WITHDRAWN',
                source: 'MANUAL',
                recordedByUserId: ctx.userId,
                withdrawalCode: input.code,
            },
            select: { id: true },
        });
        await logEvent(db, ctx, {
            action: 'CRM_CONSENT_WITHDRAWN',
            entityType: 'CrmConsentEvent',
            entityId: row.id,
            details: 'Consent withdrawal recorded',
            detailsJson: {
                category: 'custom',
                event: 'crm_consent_withdrawn',
                channel: input.channel,
                purposeKey,
                code: input.code,
            },
        });
        await appendOptOutPushInTx(db, ctx, { entityType: 'CrmConsentEvent', entityId: row.id, channel: input.channel });
        return row;
    });
}

/** Whether a contact point may be sent to for a purpose, and why. */
export async function readCrmConsentEligibility(
    ctx: RequestContext,
    input: CrmContactPoint & { purposeKey: string },
): Promise<ConsentEligibility> {
    await assertCrm(ctx, 'view', 'CrmConsentEvent');
    const purposeKey = purposeOf(input.purposeKey, false);
    const contactHash = contactHashOf(input);
    const history = await runInTenantContext(ctx, (db) =>
        readDecidingConsentFacts(db, ctx.tenantId, input.channel, contactHash, purposeKey),
    );
    return consentEligibility(history, purposeKey);
}
