/**
 * The simulated marketing sink (Inflect Business P09.2). Under U06's
 * fallback CRM has no mail provider: every campaign message, a test send
 * included, is handed to this sink, which keeps what it accepted (a delivery
 * key, the address's keyed hash or the member a test went to, and a hash of
 * the rendered message) and sends nothing to anybody. Never a body, a
 * subject or an address.
 *
 * A delivery key is accepted once per workspace: handing the sink the same
 * key again answers the first acceptance and keeps nothing new, which is
 * what makes a retried or restored dispatch (P09.2a2) unable to send twice.
 */
import { createHash } from 'node:crypto';
import type { PrismaTx } from '@/lib/db-context';
import { internal } from '@/lib/errors/types';
import { canonicalJson } from '@/lib/canonical-json';
import type { CrmCampaignLanguage } from '@/lib/crm/campaign-template';

/** The SHA-256 of a value's canonical JSON, hex. */
export function campaignHashOf(value: unknown): string {
    return createHash('sha256').update(canonicalJson(value), 'utf8').digest('hex');
}

/** A test send's delivery key: one per workspace, revision, language and command. */
export function testSendDeliveryKey(tenantId: string, revisionId: string, language: CrmCampaignLanguage, commandId: string): string {
    return campaignHashOf({ key: 'crm-campaign-test-send/1', tenantId, revisionId, language, commandId });
}

export interface CrmSinkSubmission {
    deliveryKey: string;
    campaignId: string;
    revisionId: string;
    purposeKey: string;
    language: CrmCampaignLanguage;
    /** Exactly one: the recipient's address hash, or the member a test send goes to. */
    contactHash: string | null;
    testUserId: string | null;
    renderedHash: string;
}

export interface CrmSinkReceipt {
    sinkMessageId: string;
    /** False when the sink had already accepted this delivery key. */
    accepted: boolean;
    acceptedAt: Date;
}

/**
 * Hand one message to the sink, in the caller's transaction. The same
 * delivery key again keeps nothing new and answers the first acceptance.
 */
export async function submitToMarketingSinkInTx(db: PrismaTx, tenantId: string, message: CrmSinkSubmission): Promise<CrmSinkReceipt> {
    const created = await db.crmMarketingSinkMessage.createMany({
        data: [
            {
                tenantId,
                deliveryKey: message.deliveryKey,
                campaignId: message.campaignId,
                revisionId: message.revisionId,
                purposeKey: message.purposeKey,
                language: message.language,
                contactHash: message.contactHash,
                testUserId: message.testUserId,
                renderedHash: message.renderedHash,
            },
        ],
        skipDuplicates: true,
    });
    const existing = await db.crmMarketingSinkMessage.findFirst({
        where: { tenantId, deliveryKey: message.deliveryKey },
        select: { id: true, acceptedAt: true },
    });
    if (!existing) throw internal('The sink neither accepted nor holds this delivery key.');
    return { sinkMessageId: existing.id, accepted: created.count === 1, acceptedAt: existing.acceptedAt };
}
