/**
 * A Linear import's catalogue and mapping (Islestone module A40a; Islestone's
 * sub-phase 5.5c as its owner decisions 724, 727 and 738 describe it, never built
 * there). Client-safe and pure.
 *
 *   - The catalogue is what an import reads of the chosen Linear team before its
 *     issues: its workflow states with their type.
 *   - The mapping takes each state (by Linear's id) to a workflow state of the
 *     target team, and each relation type to Blocks, Relates or nothing. Linear has
 *     no issue types, and its five priorities are the module's own, so neither is
 *     mapped: an item takes the default type. Suggestions come from names and
 *     state types; nothing is applied until a person saves.
 *
 * Linear's words (issue, cycle, project) stay in this adapter's shapes and in
 * copy that names the source.
 */
import { z } from 'zod';

import { CsvDefaultsSchema, CsvTargetSchema, suggestStates } from './csv-mapping';
import { JIRA_LINK_TARGETS } from './jira-mapping';

const id = z.string().min(1).max(64);

/** Linear's relation types. */
export const LINEAR_LINK_TYPES = ['blocks', 'related', 'duplicate', 'similar'] as const;
export type LinearLinkType = (typeof LINEAR_LINK_TYPES)[number];

export interface LinearCatalogueStatus {
    id: string;
    name: string;
    /** `triage`, `backlog`, `unstarted`, `started`, `completed`, `canceled` or `duplicate`; a type Linear adds later reads as it is. */
    type: string;
}

/** The Linear team's catalogue, as the mapping reads it (bounded when read). */
export interface LinearCatalogue {
    team: { id: string; key: string; name: string };
    statuses: LinearCatalogueStatus[];
    /** The time zone the team's cycles are scheduled in: an instant's day is read there. */
    timeZone: string;
    /** The workspace's initiatives, which no import brings; null when the key may not read them. */
    initiatives: number | null;
}

const linkTarget = z.enum(JIRA_LINK_TARGETS);

export const LinearMappingSchema = z
    .object({
        version: z.literal(1),
        kind: z.literal('linear'),
        target: CsvTargetSchema,
        /** A Linear state id → a workflow state of the target team; an unmapped state takes the team's default state. */
        statuses: z.record(z.string().max(64), id).default({}),
        /** Nothing to map: Linear has no issue types, and its priorities are the module's. */
        types: z.record(z.string(), z.never()).default({}),
        priorities: z.record(z.string(), z.never()).default({}),
        defaultTypeId: id,
        /** What each relation type becomes: a duplicate Relates, since marking one here cancels the item; `similar` is a guess of Linear's own, so nothing. */
        links: z
            .object({ blocks: linkTarget.default('BLOCKS'), related: linkTarget.default('RELATES'), duplicate: linkTarget.default('RELATES'), similar: linkTarget.default('ignore') })
            .strict()
            .default({ blocks: 'BLOCKS', related: 'RELATES', duplicate: 'RELATES', similar: 'ignore' }),
        defaults: CsvDefaultsSchema.default({}),
    })
    .strict();
export type LinearMapping = z.infer<typeof LinearMappingSchema>;

/** Suggested statuses: the same name, else the first state of the category its type means. */
export function suggestLinearStatuses(statuses: readonly LinearCatalogueStatus[], states: ReadonlyArray<{ id: string; name: string; category: string }>): Record<string, string> {
    return suggestStates(statuses, states, (s) => {
        switch (s.type) {
            case 'completed':
                return ['DONE'];
            case 'canceled':
            case 'duplicate':
                return ['CANCELLED'];
            case 'started':
                return ['STARTED'];
            case 'unstarted':
                return ['UNSTARTED', 'BACKLOG'];
            default:
                return ['BACKLOG', 'UNSTARTED'];
        }
    });
}

/** Linear's priorities by their number (0 none, 1 urgent to 4 low), as the words the module's five are read from; null for none. */
export const LINEAR_PRIORITY_WORDS: Readonly<Record<number, string>> = { 1: 'urgent', 2: 'high', 3: 'medium', 4: 'low' };
