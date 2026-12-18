/**
 * Request shapes of CRM's marketing API (Inflect Business P09.1). Every body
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
export const CRM_CAMPAIGN_STATUS_VALUES = ['DRAFT', 'ARCHIVED'] as const;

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
