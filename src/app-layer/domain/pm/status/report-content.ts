/**
 * What a status report holds (Islestone module 7.4b): the figures it copies from
 * a project's status, the texts people write beside them, and the text its hash
 * is taken over. Pure apart from the hash.
 *
 * - **The figures pass a schema on the way in and out.** A field it does not
 *   name is dropped, so nothing 7.4a adds later reaches a report until somebody
 *   writes it here; it names no person and no figure of one (Islestone's
 *   decision 330).
 * - **Now and then.** The lists are of the period. Open and blocked items, and
 *   the two risks read off them, are of the day of reading, so a report on a
 *   period that ended more than `STATUS_REPORT_NOW_DAYS` days before does not
 *   take them ({@link isAboutNow}): it says it does not know.
 * - **An item of a project its reader does not see is counted, not named** (8.4b,
 *   {@link withItemsUnnamed}). Which items those are, the use case asks.
 * - **The texts** are kept by section, as an object each. A section, or a field
 *   of one, that this release does not know is kept as it is when a text is
 *   saved, so a newer release beside this one loses nothing (7.4d marks a
 *   section the model drafted).
 */
import { z } from 'zod';

import { sha256Hex } from '@/app-layer/domain/pm/checklist-version';
import { toEpochDay } from '@/app-layer/domain/pm/schedule/calendar';
import {
    STATUS_REPORT_NOW_DAYS,
    STATUS_REPORT_SECTIONS,
    type StatusReportFacts,
    type StatusReportSectionData,
    type StatusReportSectionKey,
} from '@/lib/pm/status/report-types';
import { STATUS_ADDED_HOW, STATUS_LEFT_HOW, type ProjectStatusFacts, type StatusList } from '@/lib/pm/status/types';

// ─── The figures ──────────────────────────────────────────────────────────

const Count = z.number().int().min(0);
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const itemFields = { workItemId: z.string(), key: z.string(), title: z.string() };
const Item = z.object(itemFields);
const listFields = <T extends z.ZodType>(item: T) => ({ total: Count, items: z.array(item), more: Count });
const listOf = <T extends z.ZodType>(item: T) => z.object(listFields(item));

const FactsSchema = z.object({
    project: z.object({ key: z.string(), name: z.string() }),
    period: z.object({ from: Day, to: Day, asOf: Day, timeZone: z.string() }),
    figures: z.object({ openNow: Count.nullable(), done: Count, added: Count, left: Count, slipped: Count.nullable(), blocked: Count.nullable() }).optional(),
    done: listOf(z.object({ ...itemFields, on: Day })).optional(),
    added: z.object({ ...listFields(z.object({ ...itemFields, how: z.enum(STATUS_ADDED_HOW), on: Day })), byHow: z.record(z.enum(STATUS_ADDED_HOW), Count) }).optional(),
    left: z.object({ ...listFields(z.object({ ...itemFields, how: z.enum(['MOVED', 'CANCELLED']), on: Day })), byHow: z.record(z.enum(STATUS_LEFT_HOW), Count) }).optional(),
    slipped: z
        .object({
            ...listFields(z.object({ ...itemFields, from: Day, to: Day, workingDays: Count })),
            record: z.discriminatedUnion('covers', [z.object({ covers: z.literal('WHOLE') }), z.object({ covers: z.literal('PART'), since: Day }), z.object({ covers: z.literal('NONE') })]),
            undated: listOf(z.object({ ...itemFields, from: Day })),
            earlier: Count,
        })
        .optional(),
    blocked: listOf(z.object({ ...itemFields, dueDate: Day.nullable(), blockers: z.array(Item), moreBlockers: Count, hiddenBlockers: Count }))
        .nullable()
        .optional(),
    risks: z
        .object({
            scopeGrowth: z.object({ raised: z.boolean(), added: Count, done: Count, left: Count }),
            longStarted: z
                .object({
                    raised: z.boolean(),
                    limit: z.number().nullable(),
                    history: z.object({ from: Day, to: Day, measured: Count, needed: Count }),
                    items: listOf(z.object({ ...itemFields, startedOn: Day, age: z.number() })),
                })
                .nullable(),
            criticalBlockers: z
                .object({
                    raised: z.boolean(),
                    schedule: z.enum(['KNOWN', 'NO_DATES', 'TOO_LARGE', 'CYCLE']),
                    items: listOf(z.object({ ...itemFields, lateDays: z.number(), holdsUp: z.array(Item), moreHeldUp: Count })),
                })
                .nullable(),
        })
        .optional(),
}) satisfies z.ZodType<StatusReportFacts>;

/** Whether the day the figures were read is near enough the period's end for what is open now to be the period's. */
export function isAboutNow(period: { to: string; asOf: string }): boolean {
    return toEpochDay(period.asOf) - toEpochDay(period.to) <= STATUS_REPORT_NOW_DAYS;
}

/** The part of a project's status a report with these sections holds. */
export function reportFactsOf(facts: ProjectStatusFacts, sections: readonly StatusReportSectionKey[]): StatusReportFacts {
    const has = new Set(sections);
    const now = isAboutNow(facts.period);
    const { longStarted, criticalBlockers, scopeGrowth } = facts.signals;
    return FactsSchema.parse({
        project: facts.project,
        period: facts.period,
        ...(has.has('FIGURES')
            ? {
                  figures: {
                      openNow: now ? facts.openNow : null,
                      done: facts.done.total,
                      added: facts.added.total,
                      left: facts.left.total,
                      slipped: facts.slipped.record.covers === 'NONE' ? null : facts.slipped.total,
                      blocked: now ? facts.blocked.total : null,
                  },
              }
            : {}),
        ...(has.has('DONE') ? { done: facts.done } : {}),
        ...(has.has('ADDED') ? { added: facts.added } : {}),
        ...(has.has('LEFT') ? { left: facts.left } : {}),
        ...(has.has('SLIPPED') ? { slipped: facts.slipped } : {}),
        ...(has.has('BLOCKED') ? { blocked: now ? facts.blocked : null } : {}),
        ...(has.has('RISKS') ? { risks: { scopeGrowth, longStarted: now ? longStarted : null, criticalBlockers: now ? criticalBlockers : null } } : {}),
    });
}

/** A stored report's figures. */
export function parseReportFacts(json: string): StatusReportFacts {
    return FactsSchema.parse(JSON.parse(json));
}

type Named = StatusList<{ workItemId: string }> | null | undefined;

/** Every list of a report's items, those inside another among them. */
function listsOf({ done, added, left, slipped, blocked, risks }: StatusReportFacts): Named[] {
    return [done, added, left, slipped, slipped?.undated, blocked, risks?.longStarted?.items, risks?.criticalBlockers?.items];
}

/** The items a report names, those that block one or wait for one included. */
export function itemsNamedIn(facts: StatusReportFacts): string[] {
    const beside = [...(facts.blocked?.items ?? []).flatMap((i) => i.blockers), ...(facts.risks?.criticalBlockers?.items.items ?? []).flatMap((i) => i.holdsUp)];
    return [...new Set([...listsOf(facts).flatMap((list) => list?.items ?? []), ...beside].map((i) => i.workItemId))];
}

/** A report with these items counted where it named them (8.4b): no total changes. */
export function withItemsUnnamed(facts: StatusReportFacts, unnamed: ReadonlySet<string>): StatusReportFacts {
    if (unnamed.size === 0) return facts;
    const kept = <T extends { workItemId: string }>(items: readonly T[]) => items.filter((i) => !unnamed.has(i.workItemId));
    const list = <L extends StatusList<{ workItemId: string }>>(l: L): L => {
        const items = kept(l.items);
        return { ...l, items, more: l.more + l.items.length - items.length };
    };
    const { done, added, left, slipped, blocked, risks } = facts;
    return {
        ...facts,
        ...(done ? { done: list(done) } : {}),
        ...(added ? { added: list(added) } : {}),
        ...(left ? { left: list(left) } : {}),
        ...(slipped ? { slipped: { ...list(slipped), undated: list(slipped.undated) } } : {}),
        ...(blocked
            ? {
                  blocked: list({
                      ...blocked,
                      items: blocked.items.map((i) => {
                          const blockers = kept(i.blockers);
                          return { ...i, blockers, hiddenBlockers: i.hiddenBlockers + i.blockers.length - blockers.length };
                      }),
                  }),
              }
            : {}),
        ...(risks
            ? {
                  risks: {
                      ...risks,
                      longStarted: risks.longStarted && { ...risks.longStarted, items: list(risks.longStarted.items) },
                      criticalBlockers: risks.criticalBlockers && {
                          ...risks.criticalBlockers,
                          items: list({
                              ...risks.criticalBlockers.items,
                              items: risks.criticalBlockers.items.items.map((i) => {
                                  const holdsUp = kept(i.holdsUp);
                                  return { ...i, holdsUp, moreHeldUp: i.moreHeldUp + i.holdsUp.length - holdsUp.length };
                              }),
                          }),
                      },
                  },
              }
            : {}),
    };
}

// ─── The texts ────────────────────────────────────────────────────────────

const ContentSchema = z.looseObject({ v: z.literal(1), sections: z.array(z.looseObject({ key: z.string(), text: z.string().nullable() })) });
type StoredContent = z.infer<typeof ContentSchema>;

const isSection = (key: string): key is StatusReportSectionKey => (STATUS_REPORT_SECTIONS as readonly string[]).includes(key);

/** The known keys among `keys`, once each, in the order a report shows them. */
export function orderedSections(keys: readonly string[]): StatusReportSectionKey[] {
    return STATUS_REPORT_SECTIONS.filter((s) => keys.includes(s));
}

/** A new report's texts: its sections, nothing written yet. */
export function emptyContent(sections: readonly StatusReportSectionKey[]): string {
    return JSON.stringify({ v: 1, sections: orderedSections(sections).map((key) => ({ key, text: null })) } satisfies StoredContent);
}

/** A stored report's sections and what people wrote in each. */
export function sectionsOf(contentJson: string): StatusReportSectionData[] {
    return ContentSchema.parse(JSON.parse(contentJson)).sections.flatMap(({ key, text }) => (isSection(key) ? [{ key, text }] : []));
}

/** The stored texts with `texts` written over them, or null when one names a section the report does not have. */
export function withTexts(contentJson: string, texts: ReadonlyMap<StatusReportSectionKey, string | null>): string | null {
    const content = ContentSchema.parse(JSON.parse(contentJson));
    const known = new Set(content.sections.map((s) => s.key));
    if ([...texts.keys()].some((key) => !known.has(key))) return null;
    return JSON.stringify({ ...content, sections: content.sections.map((s) => (isSection(s.key) && texts.has(s.key) ? { ...s, text: texts.get(s.key)! } : s)) });
}

// ─── The hash ─────────────────────────────────────────────────────────────

const REPORT_HASH_DOMAIN = 'pm-status-report/1';

/**
 * SHA-256 of a report as filed, over an array in a fixed order with its domain
 * in front, as a checklist record's. The texts and the figures enter as the very
 * strings that are stored, so a release that knows fewer fields takes the same hash.
 */
export function reportHash(r: { id: string; name: string; from: string; to: string; revision: number; factsReadAt: string; contentJson: string; factsJson: string; filedByUserId: string; filedAt: string }): string {
    return sha256Hex(JSON.stringify([REPORT_HASH_DOMAIN, r.id, r.name, r.from, r.to, r.revision, r.factsReadAt, r.contentJson, r.factsJson, r.filedByUserId, r.filedAt]));
}
