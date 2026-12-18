/**
 * Request shapes of CRM's marketing API (Inflect Business P09.1, P09.2). Every body
 * is strict: a member the route does not take is a 400, never ignored, so a
 * body cannot name a workspace, a status, a contact basis, who added a person
 * or when. What each value means is the usecases' to decide.
 */
import { z } from 'zod';

const id = z.string().min(1).max(64);
const version = z.number().int().min(1);
const label = z.string().max(400);
const language = z.string().max(8);

/** Spelled out so a request never depends on which build of the client runs; a unit test holds them to the enums. */
export const CRM_MARKETING_RECORD_STATUS_VALUES = ['ACTIVE', 'ARCHIVED'] as const;
export const CRM_SUBSCRIPTION_STATUS_VALUES = ['ACTIVE', 'REMOVED'] as const;
export const CRM_CAMPAIGN_STATUS_VALUES = [
    'DRAFT',
    'READY',
    'PENDING_APPROVAL',
    'APPROVED',
    'SENDING',
    'PAUSED',
    'SENT',
    'CANCELLED',
    'ARCHIVED',
] as const;
export const CRM_CAMPAIGN_PERSON_DECISION_VALUES = ['SUBMIT', 'WITHDRAW', 'APPROVE', 'RETURN', 'START', 'PAUSE', 'RESUME', 'CANCEL', 'ARCHIVE'] as const;
export const CRM_CAMPAIGN_LANGUAGE_VALUES = ['bg', 'en'] as const;

const listQuery = {
    limit: z.coerce.number().int().min(1).max(100).optional(),
    cursor: id.optional(),
};

export const CrmMarketingListListQuery = z
    .object({ status: z.enum(CRM_MARKETING_RECORD_STATUS_VALUES).optional(), ...listQuery })
    .strip();

export const CrmMarketingListCreateBody = z
    .object({
        label,
        purposeKey: z.string().max(64),
        channel: z.enum(['EMAIL', 'PHONE']).optional(),
        defaultLanguage: language,
    })
    .strict();

export const CrmMarketingListUpdateBody = z
    .object({
        expectedVersion: version,
        label: label.optional(),
        defaultLanguage: language.optional(),
        archive: z.literal(true).optional(),
    })
    .strict();

export const CrmListSubscriptionListQuery = z
    .object({ status: z.enum(CRM_SUBSCRIPTION_STATUS_VALUES).optional(), ...listQuery })
    .strip();

export const CrmListSubscriptionAddBody = z
    .object({
        personIds: z.array(id).min(1).max(100),
        language: language.optional(),
    })
    .strict();

export const CrmListConsentedAddBody = z.object({ language: language.optional() }).strict();

export const CrmMarketingAudienceQuery = z
    .object({ segmentId: id.optional(), cursor: z.string().max(8).optional() })
    .strip();

export const CrmCampaignAudienceQuery = z.object({ cursor: z.string().max(8).optional() }).strip();

/** A segment's rules: read strictly by the usecase, which says which is wrong. */
const rules = z.record(z.string(), z.unknown());

export const CrmSegmentListQuery = z.object({ status: z.enum(CRM_MARKETING_RECORD_STATUS_VALUES).optional() }).strip();

export const CrmSegmentCreateBody = z.object({ label, rules }).strict();

export const CrmSegmentUpdateBody = z
    .object({
        expectedVersion: version,
        label: label.optional(),
        rules: rules.optional(),
        archive: z.literal(true).optional(),
    })
    .strict();

export const CrmSuppressionListQuery = z
    .object({ current: z.enum(['true', 'false']).optional(), ...listQuery })
    .strip();

const address = z.string().max(320);

/** Record a stop on an address; the code is from the manual list. */
export const CrmSuppressionRecordBody = z
    .object({
        channel: z.enum(['EMAIL', 'PHONE']).optional(),
        address,
        code: z.string().max(40),
    })
    .strict();

/** Ask whether an address is suppressed, in the body so the address stays out of a URL. */
export const CrmSuppressionCheckBody = z
    .object({ channel: z.enum(['EMAIL', 'PHONE']).optional(), address })
    .strict();

export const CrmSuppressionLiftBody = z.object({ code: z.string().max(40) }).strict();

export const CrmCampaignListQuery = z
    .object({ status: z.enum(CRM_CAMPAIGN_STATUS_VALUES).optional(), listId: id.optional(), ...listQuery })
    .strip();

export const CrmCampaignCreateBody = z
    .object({ label, listId: id, segmentId: id.nullable().optional() })
    .strict();

export const CrmCampaignUpdateBody = z
    .object({
        expectedVersion: version,
        label: label.optional(),
        /** Absent: as it is. `null`: the whole list. */
        segmentId: id.nullable().optional(),
        archive: z.literal(true).optional(),
    })
    .strict();

/** A command id, in the body or the `Idempotency-Key` header. */
const commandId = z.string().max(200);

/** A campaign's message: both languages, an optional published form and its page, an optional review page. */
export const CrmCampaignRevisionBody = z
    .object({
        expectedVersion: version,
        commandId: commandId.optional(),
        subjectBg: z.string().max(1000),
        subjectEn: z.string().max(1000),
        bodyBg: z.string().max(40_000),
        bodyEn: z.string().max(40_000),
        formId: id.nullable().optional(),
        formPageUrl: z.string().max(1000).nullable().optional(),
        reviewPageUrl: z.string().max(1000).nullable().optional(),
    })
    .strict();

export const CrmCampaignPreviewQuery = z
    .object({ language: z.enum(CRM_CAMPAIGN_LANGUAGE_VALUES), revisionId: id.optional() })
    .strip();

/** A test send of the current revision in one language; `revisionId` is the revision read, when given. */
export const CrmCampaignTestSendBody = z
    .object({ language: z.enum(CRM_CAMPAIGN_LANGUAGE_VALUES), commandId: commandId.optional(), revisionId: id.optional() })
    .strict();

export const CrmCampaignFreezeBody = z.object({ expectedVersion: version, commandId: commandId.optional() }).strict();

export const CrmCampaignDecisionBody = z
    .object({
        kind: z.enum(CRM_CAMPAIGN_PERSON_DECISION_VALUES),
        expectedVersion: version,
        commandId: commandId.optional(),
        code: z.string().max(40).nullable().optional(),
    })
    .strict();

/** A sales manager releases the workspace's campaign hold, naming the version read. */
export const CrmMarketingHoldReleaseBody = z.object({ expectedVersion: version }).strict();

export const CrmCampaignRecipientsQuery = z.object({ cursor: z.string().max(8).optional() }).strip();
