/**
 * CRM's policy (Inflect Business P03): who may do what with CRM's records.
 *
 * Every CRM usecase calls `crmGate` first: the caller can read, and the
 * workspace holds CRM now (404 otherwise, the same answer as an unknown
 * route). Then one key of the `crm` domain, which `withHeldModules` has
 * already switched off where CRM is not held. A refusal about WHO acts writes
 * a hash-chained `AUTHZ_DENIED` row before it throws.
 *
 * Record scope is the second half:
 * - a PRIVATE account or person is its owner's alone: never in another
 *   person's list, search, profile or match suggestions;
 * - whether a TEAM account or person becomes private, and whose it is, is
 *   decided by its owner or a holder of `crm.team_manage` (`mayPlaceRecord`);
 *   its other fields are any `crm.accounts_manage` holder's to change;
 * - a lead is its owner's, and every lead (the unassigned review queue
 *   included) is visible to a holder of `crm.team_manage`;
 * - a deal is seen exactly where its account is seen (P04), and worked by its
 *   owner with `crm.deals_manage`, or by a holder of `crm.team_manage`.
 */
import type { RequestContext } from '@/app-layer/types';
import { assertCanRead } from '@/app-layer/policies/common';
import { assertTenantHoldsModule } from '@/lib/server/module-grants.server';
import { appendAuditEntry } from '@/lib/audit';
import { forbidden } from '@/lib/errors/types';
import type { Prisma } from '@prisma/client';
import type { PrismaTx } from '@/lib/db-context';
import { badRequest } from '@/lib/errors/types';
import { assertActiveMember } from './records';

export type CrmKey = 'view' | 'leads_manage' | 'accounts_manage' | 'team_manage' | 'import' | 'forms_manage' | 'deals_manage' | 'quotes_approve' | 'finance_review' | 'mail_review' | 'campaigns_manage' | 'campaigns_approve' | 'fulfilment';

/** Record a refusal of a CRM act as an `AUTHZ_DENIED` row; never fails the caller. */
export async function recordDenial(ctx: RequestContext, entity: string, entityId: string, reason: string): Promise<void> {
    await appendAuditEntry({
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        actorType: ctx.actorType ?? 'USER',
        entity,
        entityId,
        action: 'AUTHZ_DENIED',
        requestId: ctx.requestId,
        detailsJson: { category: 'access', event: 'authz_denied', reason },
        metadataJson: { role: ctx.role, reason },
    }).catch(() => undefined);
}

/** The caller can read and the workspace holds CRM. */
export async function crmGate(ctx: RequestContext): Promise<void> {
    assertCanRead(ctx);
    await assertTenantHoldsModule(ctx, 'CRM');
}

/** Whether the context holds `crm.<key>`. */
export function holdsCrmKey(ctx: RequestContext, key: CrmKey): boolean {
    return ctx.appPermissions?.crm?.[key] === true;
}

/** The workspace holds CRM and the context holds `crm.<key>`. */
export async function assertCrm(ctx: RequestContext, key: CrmKey, entity = 'CrmRecord', entityId = '-'): Promise<void> {
    await crmGate(ctx);
    if (!ctx.appPermissions?.crm?.[key]) {
        await recordDenial(ctx, entity, entityId, `CRM_${key.toUpperCase()}_REQUIRED`);
        throw forbidden('You do not have permission to do this in CRM.', { reason: `CRM_${key.toUpperCase()}_REQUIRED` });
    }
}

/** A record the caller may see: the team's, or a private one of their own. */
export function visibleRecordWhere(ctx: Pick<RequestContext, 'userId'>): { OR: Prisma.CrmAccountWhereInput[] } {
    return { OR: [{ visibility: 'TEAM' }, { visibility: 'PRIVATE', ownerUserId: ctx.userId }] };
}

/** The same rule for people. */
export function visiblePersonWhere(ctx: Pick<RequestContext, 'userId'>): { OR: Prisma.CrmPersonWhereInput[] } {
    return { OR: [{ visibility: 'TEAM' }, { visibility: 'PRIVATE', ownerUserId: ctx.userId }] };
}

/** A lead the caller may see: every lead with `crm.team_manage`, else their own. */
export function visibleLeadWhere(ctx: RequestContext): Prisma.CrmLeadWhereInput {
    return holdsCrmKey(ctx, 'team_manage') ? {} : { ownerUserId: ctx.userId };
}

/** Whether the caller may work this lead (qualify, disqualify, convert, note). */
export function mayWorkLead(ctx: RequestContext, lead: { ownerUserId: string | null }): boolean {
    if (holdsCrmKey(ctx, 'team_manage')) return true;
    return holdsCrmKey(ctx, 'leads_manage') && lead.ownerUserId === ctx.userId;
}

/** Refuse working a lead the caller may see but not work. */
export async function assertMayWorkLead(ctx: RequestContext, lead: { id: string; ownerUserId: string | null }): Promise<void> {
    if (!mayWorkLead(ctx, lead)) {
        await recordDenial(ctx, 'CrmLead', lead.id, 'CRM_LEAD_NOT_YOURS');
        throw forbidden('Only the lead’s owner or a sales manager can work this lead.', { reason: 'CRM_LEAD_NOT_YOURS' });
    }
}

/**
 * Whether a caller's record id can name a row. Prisma reads `id: undefined`
 * as no condition at all, so a lookup keyed on a missing id would match the
 * first row it finds: every P04 lookup by a caller's id asks this first.
 */
export function isRecordId(value: unknown): value is string {
    return typeof value === 'string' && value.length > 0 && value.length <= 64;
}

/** A deal the caller may see: one at an account they may see (P04). */
export function visibleDealWhere(ctx: Pick<RequestContext, 'userId'>): Prisma.CrmDealWhereInput {
    return { account: visibleRecordWhere(ctx) };
}

/** Whether the caller may edit or move this deal. */
export function mayWorkDeal(ctx: RequestContext, deal: { ownerUserId: string | null }): boolean {
    if (!holdsCrmKey(ctx, 'deals_manage')) return false;
    return holdsCrmKey(ctx, 'team_manage') || (deal.ownerUserId !== null && deal.ownerUserId === ctx.userId);
}

/** Refuse working a deal the caller may see but not work. */
export async function assertMayWorkDeal(ctx: RequestContext, deal: { id: string; ownerUserId: string | null }): Promise<void> {
    if (!mayWorkDeal(ctx, deal)) {
        await recordDenial(ctx, 'CrmDeal', deal.id, 'CRM_DEAL_NOT_YOURS');
        throw forbidden('Only the deal’s owner or a sales manager can change this deal.', { reason: 'CRM_DEAL_NOT_YOURS' });
    }
}

/**
 * Whether the caller may approve or return a quote revision (P06.2): a
 * person holding `crm.quotes_approve` who neither wrote the revision nor owns
 * its deal. The database refuses the same approval (trigger
 * `crm_quote_decision_guard`); this is the refusal that records who asked.
 */
export function quoteApprovalRefusal(
    ctx: RequestContext,
    revision: { createdByUserId: string | null },
    deal: { ownerUserId: string | null },
): 'CRM_QUOTE_DECISION_NEEDS_A_PERSON' | 'CRM_QUOTES_APPROVE_REQUIRED' | 'CRM_QUOTE_SELF_APPROVAL' | null {
    if (ctx.apiKeyId || !ctx.userId) return 'CRM_QUOTE_DECISION_NEEDS_A_PERSON';
    if (!holdsCrmKey(ctx, 'quotes_approve')) return 'CRM_QUOTES_APPROVE_REQUIRED';
    if (ctx.userId === revision.createdByUserId || ctx.userId === deal.ownerUserId) return 'CRM_QUOTE_SELF_APPROVAL';
    return null;
}

/** Refuse an approval or a return the caller may not make, recorded. */
export async function assertMayApproveQuote(
    ctx: RequestContext,
    revision: { id: string; createdByUserId: string | null },
    deal: { ownerUserId: string | null },
): Promise<void> {
    const refusal = quoteApprovalRefusal(ctx, revision, deal);
    if (refusal === null) return;
    await recordDenial(ctx, 'CrmQuoteRevision', revision.id, refusal);
    const message = refusal === 'CRM_QUOTE_SELF_APPROVAL'
        ? 'A quote is approved by somebody other than its author and its deal’s owner.'
        : refusal === 'CRM_QUOTES_APPROVE_REQUIRED'
            ? 'You do not have permission to do this in CRM.'
            : 'A quote approval is made by a person, not a key.';
    throw forbidden(message, { reason: refusal });
}

/**
 * Whether the caller reviews the finance queue (P06.3b): a person holding
 * `crm.finance_review`. A key never does, whatever its scopes: the queue's
 * review is finance's own act.
 */
export function isCrmFinanceReviewer(ctx: RequestContext): boolean {
    return !ctx.apiKeyId && !!ctx.userId && holdsCrmKey(ctx, 'finance_review');
}

/** Refuse a finance-queue act to anybody but a finance reviewer, recorded. */
export async function assertCrmFinanceReviewer(ctx: RequestContext, entity = 'CrmInvoiceIntent', entityId = '-'): Promise<void> {
    await crmGate(ctx);
    if (isCrmFinanceReviewer(ctx)) return;
    const reason = ctx.apiKeyId || !ctx.userId ? 'CRM_FINANCE_NEEDS_A_PERSON' : 'CRM_FINANCE_REVIEW_REQUIRED';
    await recordDenial(ctx, entity, entityId, reason);
    throw forbidden(
        reason === 'CRM_FINANCE_NEEDS_A_PERSON' ? 'The finance queue is reviewed by a person, not a key.' : 'You do not have permission to do this in CRM.',
        { reason },
    );
}

/**
 * Whether the caller manages CRM's mailbox and calendar connections (P08.1):
 * a person holding `crm.team_manage`. A key never does: connecting a team
 * mailbox or widening what CRM may read of it is a manager's own act.
 */
export function isCrmChannelManager(ctx: RequestContext): boolean {
    return !ctx.apiKeyId && !!ctx.userId && holdsCrmKey(ctx, 'team_manage');
}

/** Refuse a channel connection act to anybody but a channel manager, recorded. */
export async function assertCrmChannelManager(ctx: RequestContext, entityId = '-'): Promise<void> {
    await crmGate(ctx);
    if (isCrmChannelManager(ctx)) return;
    if (ctx.apiKeyId || !ctx.userId) {
        await recordDenial(ctx, 'CrmChannelConnection', entityId, 'CRM_CHANNELS_NEED_A_PERSON');
        throw forbidden('Mailbox and calendar connections are managed by a person, not a key.', {
            reason: 'CRM_CHANNELS_NEED_A_PERSON',
        });
    }
    await recordDenial(ctx, 'CrmChannelConnection', entityId, 'CRM_TEAM_MANAGE_REQUIRED');
    throw forbidden('You do not have permission to do this in CRM.', { reason: 'CRM_TEAM_MANAGE_REQUIRED' });
}

/**
 * Whether the caller hands over the private records of somebody who left
 * (owner decision, 2027-01-01): a person holding `crm.team_manage`. A key
 * never does: moving a departed seller's customers to another seller is a
 * manager's own act, recorded.
 */
export function isCrmRecordHandoverManager(ctx: RequestContext): boolean {
    return !ctx.apiKeyId && !!ctx.userId && holdsCrmKey(ctx, 'team_manage');
}

/** Refuse a handover of a departed owner's records to anybody but a sales manager, recorded. */
export async function assertCrmRecordHandoverManager(ctx: RequestContext, entityId = '-'): Promise<void> {
    await crmGate(ctx);
    if (isCrmRecordHandoverManager(ctx)) return;
    if (ctx.apiKeyId || !ctx.userId) {
        await recordDenial(ctx, 'CrmAccount', entityId, 'CRM_HANDOVER_NEEDS_A_PERSON');
        throw forbidden('A departed seller\'s records are handed over by a person, not a key.', {
            reason: 'CRM_HANDOVER_NEEDS_A_PERSON',
        });
    }
    await recordDenial(ctx, 'CrmAccount', entityId, 'CRM_TEAM_MANAGE_REQUIRED');
    throw forbidden('You do not have permission to do this in CRM.', { reason: 'CRM_TEAM_MANAGE_REQUIRED' });
}

/**
 * Whether the caller manages CRM's automation rules (P11.3a): a person
 * holding `crm.team_manage`. A rule acts as its author whenever it fires, so
 * making, changing or pausing one is a manager's own act, never a key's.
 */
export function isCrmAutomationManager(ctx: RequestContext): boolean {
    return !ctx.apiKeyId && !!ctx.userId && holdsCrmKey(ctx, 'team_manage');
}

/** Refuse an automation rule act to anybody but a rule manager, recorded. */
export async function assertCrmAutomationManager(ctx: RequestContext, entityId = '-'): Promise<void> {
    await crmGate(ctx);
    if (isCrmAutomationManager(ctx)) return;
    if (ctx.apiKeyId || !ctx.userId) {
        await recordDenial(ctx, 'AutomationRule', entityId, 'CRM_AUTOMATION_NEEDS_A_PERSON');
        throw forbidden('CRM rules are managed by a person, not a key.', { reason: 'CRM_AUTOMATION_NEEDS_A_PERSON' });
    }
    await recordDenial(ctx, 'AutomationRule', entityId, 'CRM_TEAM_MANAGE_REQUIRED');
    throw forbidden('You do not have permission to do this in CRM.', { reason: 'CRM_TEAM_MANAGE_REQUIRED' });
}

/**
 * Whether the caller manages the stock connection (P10.2): a person holding
 * `crm.team_manage`, as for mailboxes. Which stock system CRM reads, and
 * which product counts as which of its items, is a manager's own act.
 */
export function isCrmStockManager(ctx: RequestContext): boolean {
    return !ctx.apiKeyId && !!ctx.userId && holdsCrmKey(ctx, 'team_manage');
}

/** Refuse a stock connection or item link act to anybody but a stock manager, recorded. */
export async function assertCrmStockManager(ctx: RequestContext, entityType: string, entityId = '-'): Promise<void> {
    await crmGate(ctx);
    if (isCrmStockManager(ctx)) return;
    if (ctx.apiKeyId || !ctx.userId) {
        await recordDenial(ctx, entityType, entityId, 'CRM_STOCK_NEEDS_A_PERSON');
        throw forbidden('The stock connection is managed by a person, not a key.', { reason: 'CRM_STOCK_NEEDS_A_PERSON' });
    }
    await recordDenial(ctx, entityType, entityId, 'CRM_TEAM_MANAGE_REQUIRED');
    throw forbidden('You do not have permission to do this in CRM.', { reason: 'CRM_TEAM_MANAGE_REQUIRED' });
}

/**
 * Whether the caller reviews private mail (P08.2): a person holding
 * `crm.mail_review`. A key never does.
 */
export function isCrmMailReviewer(ctx: RequestContext): boolean {
    return !ctx.apiKeyId && !!ctx.userId && holdsCrmKey(ctx, 'mail_review');
}

/**
 * A mailbox conversation the caller may see (P08.2): one read from a mailbox
 * that names them, SHARED, or PRIVATE too when they review private mail. A
 * key, or a context naming no person, sees none: a conversation is the named
 * members' own work, and removing a member from the mailbox removes every
 * conversation from their sight at once.
 */
export function visibleMailThreadWhere(ctx: RequestContext): Prisma.CrmMailThreadWhereInput {
    if (ctx.apiKeyId || !ctx.userId) return { id: { in: [] } };
    return {
        connection: { kind: 'MAILBOX', assigneeUserIds: { has: ctx.userId } },
        ...(isCrmMailReviewer(ctx) ? {} : { visibility: 'SHARED' as const }),
    };
}

/** Refuse, recorded, giving a conversation to somebody else without `crm.team_manage`. */
export async function assertMayAssignMailToOthers(ctx: RequestContext, threadId: string): Promise<void> {
    if (holdsCrmKey(ctx, 'team_manage')) return;
    await recordDenial(ctx, 'CrmMailThread', threadId, 'CRM_TEAM_MANAGE_REQUIRED');
    throw forbidden('Only a sales manager can give a conversation to somebody else.', { reason: 'CRM_TEAM_MANAGE_REQUIRED' });
}

/** Refuse, recorded, a private-review act to anybody who does not review private mail. */
export async function assertCrmMailReviewer(ctx: RequestContext, threadId: string): Promise<void> {
    if (isCrmMailReviewer(ctx)) return;
    await recordDenial(ctx, 'CrmMailThread', threadId, 'CRM_MAIL_REVIEW_REQUIRED');
    throw forbidden('Only a reviewer of private mail can share a private conversation.', { reason: 'CRM_MAIL_REVIEW_REQUIRED' });
}

/**
 * Whether the caller may reply on a conversation (P08.2): a person working it
 * (its assignee) or a sales manager. Seeing the conversation is asked first,
 * by the caller's own read.
 */
export function mayReplyOnMailThread(ctx: RequestContext, assigneeUserId: string | null): boolean {
    if (ctx.apiKeyId || !ctx.userId) return false;
    return assigneeUserId === ctx.userId || holdsCrmKey(ctx, 'team_manage');
}

/** Refuse, recorded, a reply by anybody but the conversation's assignee or a sales manager. */
export async function assertMayReplyOnMailThread(ctx: RequestContext, threadId: string, assigneeUserId: string | null): Promise<void> {
    if (mayReplyOnMailThread(ctx, assigneeUserId)) return;
    await recordDenial(ctx, 'CrmMailThread', threadId, 'CRM_MAIL_REPLY_NOT_ASSIGNEE');
    throw forbidden('Take the conversation to reply on it.', { reason: 'CRM_MAIL_REPLY_NOT_ASSIGNEE' });
}

/** Whether the caller may cancel or settle a reply: its author or a sales manager. */
export function mayChangeMailReply(ctx: RequestContext, authorUserId: string): boolean {
    if (ctx.apiKeyId || !ctx.userId) return false;
    return authorUserId === ctx.userId || holdsCrmKey(ctx, 'team_manage');
}

/** Refuse, recorded, a change to somebody else's reply without `crm.team_manage`. */
export async function assertMayChangeMailReply(ctx: RequestContext, replyId: string, authorUserId: string): Promise<void> {
    if (mayChangeMailReply(ctx, authorUserId)) return;
    await recordDenial(ctx, 'CrmMailReply', replyId, 'CRM_MAIL_REPLY_NOT_YOURS');
    throw forbidden('Only the author of a reply, or a sales manager, can change it.', { reason: 'CRM_MAIL_REPLY_NOT_YOURS' });
}

/**
 * Whether the caller prepares marketing (P09): a person holding
 * `crm.campaigns_manage`. A key never does: an audience is read as a
 * person's review, and a campaign is a person's to prepare.
 */
export function isCrmMarketer(ctx: RequestContext): boolean {
    return !ctx.apiKeyId && !!ctx.userId && holdsCrmKey(ctx, 'campaigns_manage');
}

/** Whether the caller may lift a suppression: a person holding `crm.team_manage` (P09). */
export function mayLiftCrmSuppression(ctx: RequestContext): boolean {
    return !ctx.apiKeyId && !!ctx.userId && holdsCrmKey(ctx, 'team_manage');
}

/** Whether the caller reads the suppression list: a marketer, or a sales manager, in person (P09). */
export function isCrmSuppressionReader(ctx: RequestContext): boolean {
    return isCrmMarketer(ctx) || mayLiftCrmSuppression(ctx);
}

/** Refuse a marketing act to anybody but a marketer, recorded. */
export async function assertCrmMarketer(ctx: RequestContext, entity = 'CrmMarketingList', entityId = '-'): Promise<void> {
    await crmGate(ctx);
    if (isCrmMarketer(ctx)) return;
    const reason = ctx.apiKeyId || !ctx.userId ? 'CRM_MARKETING_NEEDS_A_PERSON' : 'CRM_CAMPAIGNS_MANAGE_REQUIRED';
    await recordDenial(ctx, entity, entityId, reason);
    throw forbidden(
        reason === 'CRM_MARKETING_NEEDS_A_PERSON' ? 'Marketing is prepared by a person, not a key.' : 'You do not have permission to do this in CRM.',
        { reason },
    );
}

/**
 * Whether the caller approves campaigns (P09.2): a person holding
 * `crm.campaigns_approve`. A key never does, whatever its scopes.
 */
export function isCrmCampaignApprover(ctx: RequestContext): boolean {
    return !ctx.apiKeyId && !!ctx.userId && holdsCrmKey(ctx, 'campaigns_approve');
}

/** Whether the caller reads campaigns: a marketer or an approver, in person (P09.2). */
export function isCrmCampaignReader(ctx: RequestContext): boolean {
    return isCrmMarketer(ctx) || isCrmCampaignApprover(ctx);
}

/** Refuse reading a campaign to anybody but a marketer or an approver, recorded. */
export async function assertCrmCampaignReader(ctx: RequestContext, campaignId = '-'): Promise<void> {
    await crmGate(ctx);
    if (isCrmCampaignReader(ctx)) return;
    const reason = ctx.apiKeyId || !ctx.userId ? 'CRM_MARKETING_NEEDS_A_PERSON' : 'CRM_CAMPAIGNS_MANAGE_REQUIRED';
    await recordDenial(ctx, 'CrmCampaign', campaignId, reason);
    throw forbidden(
        reason === 'CRM_MARKETING_NEEDS_A_PERSON' ? 'Marketing is prepared by a person, not a key.' : 'You do not have permission to do this in CRM.',
        { reason },
    );
}

/**
 * Refuse, recorded, an approval or a return of a campaign the caller may not
 * make: a person holding `crm.campaigns_approve` who neither wrote the
 * current revision, froze the audience nor submitted it. The database refuses
 * the same approval (trigger `crm_campaign_decision_guard`); this is the
 * refusal that records who asked.
 */
export async function assertMayApproveCampaign(
    ctx: RequestContext,
    campaignId: string,
    ownWork: boolean,
): Promise<void> {
    await crmGate(ctx);
    const refusal = ctx.apiKeyId || !ctx.userId
        ? 'CRM_CAMPAIGN_DECISION_NEEDS_A_PERSON'
        : !holdsCrmKey(ctx, 'campaigns_approve')
            ? 'CRM_CAMPAIGNS_APPROVE_REQUIRED'
            : ownWork
                ? 'CRM_CAMPAIGN_SELF_APPROVAL'
                : null;
    if (refusal === null) return;
    await recordDenial(ctx, 'CrmCampaign', campaignId, refusal);
    const message = refusal === 'CRM_CAMPAIGN_SELF_APPROVAL'
        ? 'A campaign is approved by somebody other than whoever wrote, froze or submitted it.'
        : refusal === 'CRM_CAMPAIGNS_APPROVE_REQUIRED'
            ? 'You do not have permission to do this in CRM.'
            : 'A campaign approval is made by a person, not a key.';
    throw forbidden(message, { reason: refusal });
}

/** Refuse cancelling a campaign to anybody but a marketer or an approver, recorded. */
export async function assertMayCancelCampaign(ctx: RequestContext, campaignId: string): Promise<void> {
    await assertCrmCampaignReader(ctx, campaignId);
}

/**
 * Refuse, recorded, lifting a suppression to anybody but a person holding
 * `crm.team_manage` (P09). Recording a stop is anybody's who reads CRM;
 * taking one away is a sales manager's own act, never a key's or an import's,
 * and a marketer never lifts a suppression of their own audience.
 */
export async function assertMayLiftSuppression(ctx: RequestContext, suppressionId: string): Promise<void> {
    await crmGate(ctx);
    if (mayLiftCrmSuppression(ctx)) return;
    const reason = ctx.apiKeyId || !ctx.userId ? 'CRM_SUPPRESSION_LIFT_NEEDS_A_PERSON' : 'CRM_TEAM_MANAGE_REQUIRED';
    await recordDenial(ctx, 'CrmSuppression', suppressionId, reason);
    throw forbidden(
        reason === 'CRM_TEAM_MANAGE_REQUIRED'
            ? 'Only a sales manager can lift a suppression.'
            : 'A suppression is lifted by a person, not a key.',
        { reason },
    );
}

/**
 * Refuse, recorded, reading the suppression list to anybody but a marketer or
 * a sales manager, each a person (P09). It names no person, only the first
 * letter and domain of each address, but it is still a list of who asked not
 * to be written to.
 */
export async function assertCrmSuppressionReader(ctx: RequestContext): Promise<void> {
    await crmGate(ctx);
    if (isCrmSuppressionReader(ctx)) return;
    const reason = ctx.apiKeyId || !ctx.userId ? 'CRM_MARKETING_NEEDS_A_PERSON' : 'CRM_CAMPAIGNS_MANAGE_REQUIRED';
    await recordDenial(ctx, 'CrmSuppression', '-', reason);
    throw forbidden(
        reason === 'CRM_MARKETING_NEEDS_A_PERSON' ? 'The suppression list is read by a person, not a key.' : 'You do not have permission to do this in CRM.',
        { reason },
    );
}

/** Refuse changing a private record that is not the caller's. */
export async function assertMayEditRecord(
    ctx: RequestContext,
    entity: 'CrmAccount' | 'CrmPerson',
    record: { id: string; visibility: string; ownerUserId: string | null },
): Promise<void> {
    if (record.visibility === 'PRIVATE' && record.ownerUserId !== ctx.userId) {
        await recordDenial(ctx, entity, record.id, 'CRM_PRIVATE_RECORD');
        throw forbidden('Only the owner of a private record can change it.', { reason: 'CRM_PRIVATE_RECORD' });
    }
}

/**
 * Whether the caller decides a record's place: who sees it and who owns it.
 * A private record's owner does. A TEAM record's owner does, and so does a
 * sales manager; one that nobody owns is a sales manager's to give.
 */
export function mayPlaceRecord(ctx: RequestContext, record: { visibility: string; ownerUserId: string | null }): boolean {
    if (!!ctx.userId && record.ownerUserId === ctx.userId) return true;
    return record.visibility === 'TEAM' && holdsCrmKey(ctx, 'team_manage');
}

/** Refuse, recorded, changing a record's visibility or owner to anybody else. */
export async function assertMayPlaceRecord(
    ctx: RequestContext,
    entity: 'CrmAccount' | 'CrmPerson',
    record: { id: string; visibility: string; ownerUserId: string | null },
): Promise<void> {
    if (mayPlaceRecord(ctx, record)) return;
    await recordDenial(ctx, entity, record.id, 'CRM_RECORD_NOT_YOURS');
    throw forbidden('Only the owner of a record or a sales manager can change who sees it or who owns it.', { reason: 'CRM_RECORD_NOT_YOURS' });
}

/**
 * Whether the caller could switch a record between the team and themselves
 * without naming another owner, as the edit window does: the rule above, on a
 * record that is not somebody else's (a private record is its keeper's).
 */
export function maySwitchRecordVisibility(ctx: RequestContext, record: { visibility: string; ownerUserId: string | null }): boolean {
    return holdsCrmKey(ctx, 'accounts_manage')
        && mayPlaceRecord(ctx, record)
        && (record.ownerUserId === null || record.ownerUserId === ctx.userId);
}

/**
 * Who owns a new or moved record. A PRIVATE record belongs to the person who
 * keeps it. Naming another member takes `crm.team_manage` (refused and
 * recorded otherwise) and an ACTIVE membership. With nobody named, the caller
 * owns it.
 */
export async function resolveRecordOwner(
    db: PrismaTx,
    ctx: RequestContext,
    entity: 'CrmAccount' | 'CrmPerson' | 'CrmLead' | 'CrmDeal',
    entityId: string,
    requested: string | null | undefined,
    visibility: 'TEAM' | 'PRIVATE',
): Promise<string | null> {
    const owner = requested ?? ctx.userId ?? null;
    if (visibility === 'PRIVATE' && owner !== ctx.userId) {
        throw badRequest('A private record belongs to the person who keeps it.', { reason: 'CRM_PRIVATE_OWNER_SELF' });
    }
    if (owner && owner !== ctx.userId) {
        if (!holdsCrmKey(ctx, 'team_manage')) {
            await recordDenial(ctx, entity, entityId, 'CRM_TEAM_MANAGE_REQUIRED');
            throw forbidden('Only a sales manager can make someone else the owner.', { reason: 'CRM_TEAM_MANAGE_REQUIRED' });
        }
        await assertActiveMember(db, ctx, owner);
    }
    return owner;
}

/**
 * Whether the caller works fulfilment (P10.3): a person holding
 * `crm.fulfilment`. It reads confirmed orders as a warehouse sees them
 * (lines without prices, deliveries, delivery notes) and issues delivery
 * notes. A key never does: handing goods over is a person's act.
 */
export function isCrmFulfilmentWorker(ctx: RequestContext): boolean {
    return !ctx.apiKeyId && !!ctx.userId && holdsCrmKey(ctx, 'fulfilment');
}

/** Refuse a fulfilment act to anybody but a fulfilment worker, recorded. */
export async function assertCrmFulfilment(ctx: RequestContext, entityType: string, entityId = '-'): Promise<void> {
    await crmGate(ctx);
    if (isCrmFulfilmentWorker(ctx)) return;
    if (ctx.apiKeyId || !ctx.userId) {
        await recordDenial(ctx, entityType, entityId, 'CRM_FULFILMENT_NEEDS_A_PERSON');
        throw forbidden('Fulfilment is worked by a person, not a key.', { reason: 'CRM_FULFILMENT_NEEDS_A_PERSON' });
    }
    await recordDenial(ctx, entityType, entityId, 'CRM_FULFILMENT_REQUIRED');
    throw forbidden('You do not have permission to do this in CRM.', { reason: 'CRM_FULFILMENT_REQUIRED' });
}

/**
 * The context a fulfilment worker's transaction is OPENED with (P10.3), and
 * nothing else. CRM's tables keep their rows behind the RESTRICTIVE
 * `module_visibility` policy, which reads the modules whose `view` key the
 * person holds (`modulesReadableBy`, bound by `runInTenantContext`), so a
 * warehouse role holding `crm.fulfilment` without `crm.view` would read no
 * order at all. For a fulfilment worker in a workspace holding CRM it answers
 * a copy whose `crm.view` is set, so that binding names CRM; for anybody else
 * it answers `ctx` itself. The copy is the BINDING's: it is the first argument
 * of `runInTenantContext` and goes nowhere else (a unit test reads every use),
 * and every read inside is the fulfilment usecase's own, narrowed by its
 * selects to what a warehouse sees. Never hand it to a policy, a usecase or an
 * audit writer: its `crm.view` is not the person's. It binds no task: the
 * fulfilment usecases read no task row.
 */
export function crmFulfilmentDbContext(ctx: RequestContext): RequestContext {
    if (!isCrmFulfilmentWorker(ctx) || holdsCrmKey(ctx, 'view')) return ctx;
    if (!(ctx.heldModules ?? []).includes('CRM')) return ctx;
    const crm = { ...ctx.appPermissions.crm, view: true };
    return { ...ctx, appPermissions: { ...ctx.appPermissions, crm } };
}
