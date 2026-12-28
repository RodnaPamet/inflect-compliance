/**
 * Request schemas for the PM module's status reports (Islestone module 7.4b).
 * They bound the request; the usecases sanitise every text and check every rule
 * again, so a limit here is never the only one.
 */
import { z } from 'zod';

import { STATUS_REPORT_DRAFTED_SECTIONS, STATUS_REPORT_FREQUENCIES, STATUS_REPORT_NAME_MAX, STATUS_REPORT_SECTIONS, STATUS_REPORT_TEXT_MAX, STATUS_REPORTS_PAGE } from '@/lib/pm/status/report-types';

import { DateOnly } from './work-item.schemas';

const Id = z.string().min(1).max(64);
const Section = z.enum(STATUS_REPORT_SECTIONS);

/** A definition as its form sends it, whole: created and changed with the same fields. */
export const StatusReportDefinitionInputSchema = z
    .object({
        // Bounded twice its stored limit here: sanitising may shorten it.
        name: z.string().max(STATUS_REPORT_NAME_MAX * 2),
        frequency: z.enum(STATUS_REPORT_FREQUENCIES),
        sections: z.array(Section).min(1).max(STATUS_REPORT_SECTIONS.length),
        ownerUserId: Id.nullable(),
        // 7.4c. Left out, each stays as it is (off on a new definition), so a page opened
        // before this release that sends the form without them takes nothing away.
        recipientListId: Id.nullable().optional(),
        autoDraft: z.boolean().optional(),
    })
    .strict();
export type StatusReportDefinitionInput = z.infer<typeof StatusReportDefinitionInputSchema>;

export const ArchiveStatusReportDefinitionSchema = z.object({ archived: z.boolean() }).strict();

export const ListStatusReportsQuerySchema = z
    .object({
        cursor: z.string().max(200).optional(),
        limit: z.coerce.number().int().min(1).max(STATUS_REPORTS_PAGE).optional(),
    })
    .strict();

export const DraftStatusReportSchema = z.object({ definitionId: Id, from: DateOnly, to: DateOnly }).strict();
export type DraftStatusReportInput = z.infer<typeof DraftStatusReportSchema>;

const AnswerId = z.string().min(1).max(100);

/** Which answer a section's text comes from (7.4d); `null` says that the text is the person's own. */
const DraftedFrom = z.object({ answerId: AnswerId, of: z.number().int().min(1).max(STATUS_REPORT_DRAFTED_SECTIONS.length), changed: z.boolean(), figuresReadAt: z.iso.datetime() }).strict();

/** The texts that changed; a section left out keeps its own. */
export const StatusReportTextsSchema = z
    .object({
        sections: z
            .array(z.object({ key: Section, text: z.string().max(STATUS_REPORT_TEXT_MAX * 2).nullable(), drafted: DraftedFrom.nullable().optional() }).strict())
            .min(1)
            .max(STATUS_REPORT_SECTIONS.length),
    })
    .strict();
export type StatusReportTextsInput = z.infer<typeof StatusReportTextsSchema>;

/** The draft a person takes back (7.4d), in the query: a DELETE carries no body. */
export const TakeBackTextDraftSchema = z.object({ answer: AnswerId }).strict();
