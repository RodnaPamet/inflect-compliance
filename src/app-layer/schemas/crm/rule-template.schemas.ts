/**
 * Request shapes of CRM's rule templates (Inflect Business P11.3b): the
 * organization's writes and each workspace's apply and rollback. Every body is
 * strict: a member the route does not take is a 400, never ignored, so a body
 * cannot name a workspace, a rule, a pipeline, a person or a template's
 * history. The usecases check every value's bounds and say which is out of
 * range.
 */
import { z } from 'zod';

const booleanParam = z.enum(['true', 'false']).transform((v) => v === 'true');
const commandId = z.string().max(400);
const recordId = z.string().min(1).max(64);

/** A template's configuration: the rule's name and numbers, and the follow-up's title. Nothing else. */
const templateValues = z
    .object({
        label: z.string().max(400),
        idleDays: z.number().int(),
        cooldownDays: z.number().int(),
        dailyLimit: z.number().int(),
        taskTitle: z.string().max(1000),
        taskDueInDays: z.number().int(),
    })
    .strict();

export const CrmRuleTemplateListQuery = z
    .object({
        includeRetired: booleanParam.optional(),
    })
    .strict();

/** Write a template and its first version. */
export const CrmRuleTemplateCreateBody = z
    .object({
        name: z.string().max(400),
        values: templateValues,
        commandId,
    })
    .strict();

/** Write a template's next version, naming the version read. */
export const CrmRuleTemplateVersionBody = z
    .object({
        values: templateValues,
        expectedVersion: z.number().int().min(1),
        commandId,
    })
    .strict();

/** Retire a template, or restore it. */
export const CrmRuleTemplateStatusBody = z
    .object({
        status: z.enum(['ACTIVE', 'RETIRED']),
    })
    .strict();

/** Which version an apply preview reads (the newest when absent). */
export const CrmRuleTemplateApplyPreviewQuery = z
    .object({
        version: z
            .string()
            .regex(/^[1-9][0-9]{0,2}$/)
            .transform((v) => Number(v))
            .optional(),
    })
    .strict();

/** Apply a version here, naming the latest act read (null for none). */
export const CrmRuleTemplateApplyBody = z
    .object({
        version: z.number().int().min(1),
        expectedApplicationId: recordId.nullable(),
        commandId,
    })
    .strict();

/** Roll back the latest act here, naming it. */
export const CrmRuleTemplateRollbackBody = z
    .object({
        expectedApplicationId: recordId,
        commandId,
    })
    .strict();
