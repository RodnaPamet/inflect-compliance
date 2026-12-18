/**
 * A campaign's message (Inflect Business P09.2): its revisions, a preview
 * and the test sends a submission needs.
 *
 * A revision is the whole message in both languages (subject and text, the
 * merge fields of `crm-campaign-merge/1`, an optional published form and its
 * page, an optional review page), written once with the SHA-256 of its
 * content. A new revision becomes the campaign's current one; before the
 * audience is frozen and after, while the campaign waits for approval or is
 * approved, it moves the campaign back to READY with a REVISE decision and
 * withdraws any approval (trigger `crm_campaign_guard`). Once sending starts
 * the message never changes.
 *
 * A test send renders the current revision for the example person and hands
 * it to the simulated sink (`marketing-sink.ts`), addressed to the member who
 * asked; nothing reaches a mailbox. A submission needs one of each language
 * for the current revision.
 *
 * Every command names a command id: the same command again answers what it
 * did (`replayed`), anything else under the id is 409
 * `CRM_CAMPAIGN_COMMAND_REUSED`.
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { sanitizePlainText } from '@/lib/security/sanitize';
import {
    campaignPageUrlOf,
    checkCampaignTexts,
    CRM_CAMPAIGN_LANGUAGES,
    CRM_CAMPAIGN_MERGE_VERSION,
    renderCampaignMessage,
    sampleValuesFor,
    type CrmCampaignLanguage,
    type CrmCampaignMessage,
    type CrmCampaignTexts,
} from '@/lib/crm/campaign-template';
import { campaignStepTo, isCampaignPreSend } from '@/lib/crm/campaign-lifecycle';
import { assertCrmCampaignReader, assertCrmMarketer, isRecordId } from './policy';
import { staleVersion } from './records';
import { CRM_COMMAND_KEY } from './deals';
import {
    campaignNotFound,
    campaignViewOf,
    lockCampaignInTx,
    nextDecisionNumberInTx,
    readCampaignInTx,
    type CampaignRow,
    type CrmCampaignView,
} from './marketing-campaigns';
import { campaignHashOf, submitToMarketingSinkInTx, testSendDeliveryKey } from './marketing-sink';

// ─── Commands ───────────────────────────────────────────────────────────

/** Where a command id was recorded, by whom and with what. */
export interface RecordedCampaignCommand {
    kind: 'REVISION' | 'TEST_SEND' | 'DECISION';
    id: string;
    campaignId: string;
    userId: string | null;
    fingerprint: string | null;
}

/**
 * The command a command id already names in this workspace, in any of a
 * campaign's three command tables. One id names one command.
 */
export async function findCampaignCommandInTx(db: PrismaTx, ctx: RequestContext, commandId: string): Promise<RecordedCampaignCommand | null> {
    const revision = await db.crmCampaignRevision.findFirst({
        where: { tenantId: ctx.tenantId, commandId },
        select: { id: true, campaignId: true, authorUserId: true, commandFingerprint: true },
    });
    if (revision) {
        return { kind: 'REVISION', id: revision.id, campaignId: revision.campaignId, userId: revision.authorUserId, fingerprint: revision.commandFingerprint };
    }
    const testSend = await db.crmCampaignTestSend.findFirst({
        where: { tenantId: ctx.tenantId, commandId },
        select: { id: true, campaignId: true, requestedByUserId: true, commandFingerprint: true },
    });
    if (testSend) {
        return { kind: 'TEST_SEND', id: testSend.id, campaignId: testSend.campaignId, userId: testSend.requestedByUserId, fingerprint: testSend.commandFingerprint };
    }
    const decision = await db.crmCampaignDecision.findFirst({
        where: { tenantId: ctx.tenantId, commandId },
        select: { id: true, campaignId: true, decidedByUserId: true, commandFingerprint: true },
    });
    if (decision) {
        return { kind: 'DECISION', id: decision.id, campaignId: decision.campaignId, userId: decision.decidedByUserId, fingerprint: decision.commandFingerprint };
    }
    return null;
}

/** Whether a recorded command is this one again: the same kind, campaign, person and input. */
export function isSameCampaignCommand(
    recorded: RecordedCampaignCommand,
    kind: RecordedCampaignCommand['kind'],
    campaignId: string,
    ctx: RequestContext,
    fingerprint: string,
): boolean {
    return recorded.kind === kind && recorded.campaignId === campaignId && recorded.userId === ctx.userId && recorded.fingerprint === fingerprint;
}

export function campaignCommandReused(): ConflictError {
    return new ConflictError('That command id was used for another command.', { reason: 'CRM_CAMPAIGN_COMMAND_REUSED' });
}

/** A command id from the body, checked. */
export function campaignCommandIdOf(value: unknown): string {
    if (typeof value !== 'string' || !CRM_COMMAND_KEY.test(value)) {
        throw badRequest('A command key is 8 to 200 letters, digits or . _ : -', { reason: 'CRM_COMMAND_ID_INVALID', field: 'commandId' });
    }
    return value;
}

// ─── Revisions ──────────────────────────────────────────────────────────

export interface CrmCampaignRevisionView {
    id: string;
    revisionNumber: number;
    mergeVersion: string;
    subjectBg: string;
    subjectEn: string;
    bodyBg: string;
    bodyEn: string;
    formId: string | null;
    formTitle: string | null;
    formPageUrl: string | null;
    reviewPageUrl: string | null;
    contentHash: string;
    authorUserId: string;
    createdAt: string;
}

export const revisionSelect = {
    id: true,
    campaignId: true,
    revisionNumber: true,
    mergeVersion: true,
    revisionSubjectBg: true,
    revisionSubjectEn: true,
    revisionBodyBg: true,
    revisionBodyEn: true,
    formId: true,
    formPageUrl: true,
    reviewPageUrl: true,
    contentHash: true,
    authorUserId: true,
    createdAt: true,
    form: { select: { title: true } },
} as const;

type RevisionRow = {
    id: string;
    campaignId: string;
    revisionNumber: number;
    mergeVersion: string;
    revisionSubjectBg: string;
    revisionSubjectEn: string;
    revisionBodyBg: string;
    revisionBodyEn: string;
    formId: string | null;
    formPageUrl: string | null;
    reviewPageUrl: string | null;
    contentHash: string;
    authorUserId: string;
    createdAt: Date;
    form: { title: string } | null;
};

export function revisionViewOf(row: RevisionRow): CrmCampaignRevisionView {
    return {
        id: row.id,
        revisionNumber: row.revisionNumber,
        mergeVersion: row.mergeVersion,
        subjectBg: row.revisionSubjectBg,
        subjectEn: row.revisionSubjectEn,
        bodyBg: row.revisionBodyBg,
        bodyEn: row.revisionBodyEn,
        formId: row.formId,
        formTitle: row.form?.title ?? null,
        formPageUrl: row.formPageUrl,
        reviewPageUrl: row.reviewPageUrl,
        contentHash: row.contentHash,
        authorUserId: row.authorUserId,
        createdAt: row.createdAt.toISOString(),
    };
}

/** A revision's four texts, as the template renders them. */
export function textsOf(row: Pick<RevisionRow, 'revisionSubjectBg' | 'revisionSubjectEn' | 'revisionBodyBg' | 'revisionBodyEn'>): CrmCampaignTexts {
    return { subjectBg: row.revisionSubjectBg, subjectEn: row.revisionSubjectEn, bodyBg: row.revisionBodyBg, bodyEn: row.revisionBodyEn };
}

export async function readRevisionInTx(db: PrismaTx, ctx: RequestContext, revisionId: string): Promise<RevisionRow | null> {
    return db.crmCampaignRevision.findFirst({ where: { tenantId: ctx.tenantId, id: revisionId }, select: revisionSelect });
}

/** A revision's content hash: what an approval binds. */
export function revisionContentHash(content: {
    texts: CrmCampaignTexts;
    formId: string | null;
    formPageUrl: string | null;
    reviewPageUrl: string | null;
}): string {
    return campaignHashOf({
        mergeVersion: CRM_CAMPAIGN_MERGE_VERSION,
        subjectBg: content.texts.subjectBg,
        subjectEn: content.texts.subjectEn,
        bodyBg: content.texts.bodyBg,
        bodyEn: content.texts.bodyEn,
        formId: content.formId,
        formPageUrl: content.formPageUrl,
        reviewPageUrl: content.reviewPageUrl,
    });
}

export interface ReviseCrmCampaignInput {
    expectedVersion: number;
    commandId: string;
    subjectBg: string;
    subjectEn: string;
    bodyBg: string;
    bodyEn: string;
    formId?: string | null;
    formPageUrl?: string | null;
    reviewPageUrl?: string | null;
}

export interface CrmCampaignRevisionResult {
    campaign: CrmCampaignView;
    revision: CrmCampaignRevisionView;
    /** True when the message was already the current revision's: nothing was written. */
    unchanged: boolean;
    replayed: boolean;
}

function pageUrlOf(value: string | null | undefined, field: string): string | null {
    if (value === undefined || value === null || value.trim() === '') return null;
    const url = campaignPageUrlOf(value);
    if (url === null) {
        throw badRequest('Give a full https address of at most 500 characters.', { reason: 'CRM_CAMPAIGN_PAGE_URL', field });
    }
    return url;
}

/**
 * A marketer writes the campaign's message: a new revision, which becomes
 * current. A message equal to the current revision's writes nothing.
 */
export async function reviseCrmCampaign(
    ctx: RequestContext,
    campaignId: string,
    input: ReviseCrmCampaignInput,
): Promise<CrmCampaignRevisionResult> {
    await assertCrmMarketer(ctx, 'CrmCampaign', isRecordId(campaignId) ? campaignId : '-');
    const commandId = campaignCommandIdOf(input.commandId);
    const texts: CrmCampaignTexts = {
        subjectBg: sanitizePlainText(input.subjectBg ?? '').trim(),
        subjectEn: sanitizePlainText(input.subjectEn ?? '').trim(),
        bodyBg: sanitizePlainText(input.bodyBg ?? '').trim(),
        bodyEn: sanitizePlainText(input.bodyEn ?? '').trim(),
    };
    const formId = input.formId ? input.formId : null;
    const formPageUrl = pageUrlOf(input.formPageUrl, 'formPageUrl');
    const reviewPageUrl = pageUrlOf(input.reviewPageUrl, 'reviewPageUrl');
    if ((formId === null) !== (formPageUrl === null)) {
        throw badRequest('A linked form needs the address of the page it is on, and that address needs its form.', {
            reason: 'CRM_CAMPAIGN_FORM_PAGE',
            field: formId === null ? 'formId' : 'formPageUrl',
        });
    }
    const problems = checkCampaignTexts(texts, { hasForm: formId !== null, hasReview: reviewPageUrl !== null });
    if (problems.length > 0) {
        throw badRequest('The message has problems to fix.', { reason: 'CRM_CAMPAIGN_TEMPLATE_INVALID', problems });
    }
    const contentHash = revisionContentHash({ texts, formId, formPageUrl, reviewPageUrl });
    const fingerprint = campaignHashOf({ scope: 'crm-campaign-revise/1', campaignId, userId: ctx.userId, contentHash });

    return runInTenantContext(ctx, async (db) => {
        const before = await lockCampaignInTx(db, ctx, campaignId);
        const recorded = await findCampaignCommandInTx(db, ctx, commandId);
        if (recorded) {
            if (!isSameCampaignCommand(recorded, 'REVISION', before.id, ctx, fingerprint)) throw campaignCommandReused();
            const revision = (await readRevisionInTx(db, ctx, recorded.id))!;
            return { campaign: campaignViewOf(before), revision: revisionViewOf(revision), unchanged: false, replayed: true };
        }
        if (before.status === 'ARCHIVED') {
            throw new ConflictError('An archived campaign cannot be changed.', { reason: 'CRM_CAMPAIGN_ARCHIVED' });
        }
        if (!isCampaignPreSend(before.status)) {
            throw new ConflictError('A campaign’s message is not changed once sending has started.', { reason: 'CRM_CAMPAIGN_CONTENT_LOCKED' });
        }
        if (before.version !== input.expectedVersion) throw staleVersion('CrmCampaign', before.version);
        const current = before.currentRevisionId ? await readRevisionInTx(db, ctx, before.currentRevisionId) : null;
        if (current && current.contentHash === contentHash) {
            return { campaign: campaignViewOf(before), revision: revisionViewOf(current), unchanged: true, replayed: false };
        }
        if (formId !== null) {
            const form = isRecordId(formId)
                ? await db.crmIntakeForm.findFirst({ where: { tenantId: ctx.tenantId, id: formId }, select: { status: true } })
                : null;
            if (!form) throw badRequest('Choose one of the workspace’s forms.', { reason: 'CRM_CAMPAIGN_FORM', field: 'formId' });
            if (form.status !== 'PUBLISHED') {
                throw new ConflictError('A campaign links only a published form.', { reason: 'CRM_CAMPAIGN_FORM_NOT_PUBLISHED' });
            }
        }
        const last = await db.crmCampaignRevision.findFirst({
            where: { tenantId: ctx.tenantId, campaignId: before.id },
            orderBy: { revisionNumber: 'desc' },
            select: { revisionNumber: true },
        });
        const created = await db.crmCampaignRevision.create({
            data: {
                tenantId: ctx.tenantId,
                campaignId: before.id,
                revisionNumber: (last?.revisionNumber ?? 0) + 1,
                mergeVersion: CRM_CAMPAIGN_MERGE_VERSION,
                revisionSubjectBg: texts.subjectBg,
                revisionSubjectEn: texts.subjectEn,
                revisionBodyBg: texts.bodyBg,
                revisionBodyEn: texts.bodyEn,
                formId,
                formPageUrl,
                reviewPageUrl,
                contentHash,
                authorUserId: ctx.userId as string,
                commandId,
                commandFingerprint: fingerprint,
            },
            select: revisionSelect,
        });
        // Waiting for approval or approved: the new message goes back to READY.
        const reviseTo = campaignStepTo('REVISE', before.status);
        if (reviseTo !== null) {
            await db.crmCampaignDecision.create({
                data: {
                    tenantId: ctx.tenantId,
                    campaignId: before.id,
                    decisionNumber: await nextDecisionNumberInTx(db, ctx, before.id),
                    kind: 'REVISE',
                    fromStatus: before.status,
                    toStatus: reviseTo,
                    revisionId: created.id,
                    contentHash,
                    audienceHash: before.audienceHash,
                    decidedByUserId: ctx.userId as string,
                    commandId,
                    commandFingerprint: fingerprint,
                },
                select: { id: true },
            });
        }
        const moved = await db.crmCampaign.updateMany({
            where: { id: before.id, tenantId: ctx.tenantId, version: before.version },
            data: {
                currentRevisionId: created.id,
                approvedRevisionId: null,
                ...(reviseTo !== null ? { status: reviseTo } : {}),
                version: { increment: 1 },
            },
        });
        if (moved.count !== 1) throw staleVersion('CrmCampaign', before.version);
        const after = (await readCampaignInTx(db, ctx, before.id))!;
        await logEvent(db, ctx, {
            action: 'CRM_CAMPAIGN_REVISED',
            entityType: 'CrmCampaign',
            entityId: after.id,
            details: 'Campaign message revised',
            detailsJson: {
                category: 'custom',
                event: 'crm_campaign_revised',
                revisionId: created.id,
                revisionNumber: created.revisionNumber,
                contentHash,
                fromStatus: before.status,
                toStatus: after.status,
                approvalWithdrawn: before.approvedRevisionId !== null,
            },
        });
        return { campaign: campaignViewOf(after), revision: revisionViewOf(created), unchanged: false, replayed: false };
    });
}

// ─── Preview and test sends ─────────────────────────────────────────────

function languageOf(value: unknown): CrmCampaignLanguage {
    if (typeof value !== 'string' || !(CRM_CAMPAIGN_LANGUAGES as readonly string[]).includes(value)) {
        throw badRequest('Choose Bulgarian or English.', { reason: 'CRM_FIELD_INVALID', field: 'language' });
    }
    return value as CrmCampaignLanguage;
}

/** The revision a campaign's current message is, or 409 when it has none yet. */
async function currentRevisionOf(db: PrismaTx, ctx: RequestContext, campaign: CampaignRow): Promise<RevisionRow> {
    const revision = campaign.currentRevisionId ? await readRevisionInTx(db, ctx, campaign.currentRevisionId) : null;
    if (!revision) throw new ConflictError('Write the campaign’s message first.', { reason: 'CRM_CAMPAIGN_NO_MESSAGE' });
    return revision;
}

/** A revision rendered for the example person, in one language: never a real person. */
export function sampleMessageOf(revision: RevisionRow, language: CrmCampaignLanguage): CrmCampaignMessage {
    return renderCampaignMessage(textsOf(revision), language, sampleValuesFor(language, revision));
}

/**
 * A preview of a campaign's message for the example person, in one
 * language: its current revision, or an earlier one by id. A marketer or an
 * approver reads it.
 */
export async function previewCrmCampaign(
    ctx: RequestContext,
    campaignId: string,
    query: { language: string; revisionId?: string },
): Promise<{ revisionId: string; revisionNumber: number; language: CrmCampaignLanguage; message: CrmCampaignMessage }> {
    await assertCrmCampaignReader(ctx, isRecordId(campaignId) ? campaignId : '-');
    const language = languageOf(query.language);
    return runInTenantContext(ctx, async (db) => {
        const campaign = await readCampaignInTx(db, ctx, campaignId);
        if (!campaign) throw campaignNotFound();
        let revision: RevisionRow;
        if (query.revisionId !== undefined) {
            const found = isRecordId(query.revisionId) ? await readRevisionInTx(db, ctx, query.revisionId) : null;
            if (!found || found.campaignId !== campaign.id) {
                throw notFound('Revision not found.', { reason: 'CRM_CAMPAIGN_REVISION_NOT_FOUND' });
            }
            revision = found;
        } else {
            revision = await currentRevisionOf(db, ctx, campaign);
        }
        return { revisionId: revision.id, revisionNumber: revision.revisionNumber, language, message: sampleMessageOf(revision, language) };
    });
}

export interface CrmCampaignTestSendView {
    id: string;
    revisionId: string;
    language: string;
    requestedByUserId: string;
    sinkMessageId: string;
    renderedHash: string;
    sentAt: string;
}

export interface CrmCampaignTestSendResult {
    campaign: CrmCampaignView;
    testSend: CrmCampaignTestSendView;
    /** What the sink was handed: the message for the example person. */
    message: CrmCampaignMessage;
    replayed: boolean;
}

const testSendSelect = {
    id: true,
    revisionId: true,
    language: true,
    requestedByUserId: true,
    sinkMessageId: true,
    renderedHash: true,
    sentAt: true,
} as const;

export function testSendViewOf(row: {
    id: string;
    revisionId: string;
    language: string;
    requestedByUserId: string;
    sinkMessageId: string;
    renderedHash: string;
    sentAt: Date;
}): CrmCampaignTestSendView {
    return { ...row, sentAt: row.sentAt.toISOString() };
}

/**
 * A marketer test-sends the campaign's current revision in one language: it
 * is rendered for the example person and handed to the simulated sink,
 * addressed to the marketer. Nothing reaches a mailbox.
 */
export async function sendCrmCampaignTest(
    ctx: RequestContext,
    campaignId: string,
    input: { language: string; commandId: string; revisionId?: string },
): Promise<CrmCampaignTestSendResult> {
    await assertCrmMarketer(ctx, 'CrmCampaign', isRecordId(campaignId) ? campaignId : '-');
    const commandId = campaignCommandIdOf(input.commandId);
    const language = languageOf(input.language);
    const expectedRevisionId = input.revisionId ?? null;
    const fingerprint = campaignHashOf({ scope: 'crm-campaign-test-send/1', campaignId, userId: ctx.userId, language, expectedRevisionId });
    return runInTenantContext(ctx, async (db) => {
        const campaign = await lockCampaignInTx(db, ctx, campaignId);
        const recorded = await findCampaignCommandInTx(db, ctx, commandId);
        if (recorded) {
            if (!isSameCampaignCommand(recorded, 'TEST_SEND', campaign.id, ctx, fingerprint)) throw campaignCommandReused();
            const sent = (await db.crmCampaignTestSend.findFirst({ where: { tenantId: ctx.tenantId, id: recorded.id }, select: testSendSelect }))!;
            const sentRevision = (await readRevisionInTx(db, ctx, sent.revisionId))!;
            return { campaign: campaignViewOf(campaign), testSend: testSendViewOf(sent), message: sampleMessageOf(sentRevision, language), replayed: true };
        }
        const revision = await currentRevisionOf(db, ctx, campaign);
        if (expectedRevisionId !== null && expectedRevisionId !== revision.id) {
            throw new ConflictError('The campaign’s message changed. Read it again.', { reason: 'CRM_CAMPAIGN_REVISION_CHANGED' });
        }
        if (campaign.status === 'ARCHIVED') {
            throw new ConflictError('An archived campaign cannot be changed.', { reason: 'CRM_CAMPAIGN_ARCHIVED' });
        }
        if (!isCampaignPreSend(campaign.status)) {
            throw new ConflictError('A test send is made before sending starts.', { reason: 'CRM_CAMPAIGN_CONTENT_LOCKED' });
        }
        const message = sampleMessageOf(revision, language);
        const renderedHash = campaignHashOf({ subject: message.subject, body: message.body });
        const receipt = await submitToMarketingSinkInTx(db, ctx.tenantId, {
            deliveryKey: testSendDeliveryKey(ctx.tenantId, revision.id, language, commandId),
            campaignId: campaign.id,
            revisionId: revision.id,
            purposeKey: campaign.purposeKey,
            language,
            contactHash: null,
            testUserId: ctx.userId as string,
            renderedHash,
        });
        const created = await db.crmCampaignTestSend.create({
            data: {
                tenantId: ctx.tenantId,
                campaignId: campaign.id,
                revisionId: revision.id,
                language,
                requestedByUserId: ctx.userId as string,
                sinkMessageId: receipt.sinkMessageId,
                renderedHash,
                commandId,
                commandFingerprint: fingerprint,
            },
            select: testSendSelect,
        });
        await logEvent(db, ctx, {
            action: 'CRM_CAMPAIGN_TEST_SENT',
            entityType: 'CrmCampaign',
            entityId: campaign.id,
            details: 'Campaign test-sent to the simulated sink',
            detailsJson: { category: 'custom', event: 'crm_campaign_test_sent', revisionId: revision.id, language, sinkMessageId: receipt.sinkMessageId },
        });
        return { campaign: campaignViewOf(campaign), testSend: testSendViewOf(created), message, replayed: false };
    });
}
