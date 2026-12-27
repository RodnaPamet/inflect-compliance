/**
 * Every proposal KIND and every payload FIELD a reviewer can be shown has a
 * label, in both catalogues — and the field list is exactly the payload
 * schemas' keys, so a schema that gains a field fails here until somebody
 * names it, rather than rendering its stored name on the review queue.
 *
 * A stored payload is the PARSED output of its kind's schema
 * (`createAgentProposal` writes `schema.safeParse(...).data`), which is what
 * makes the schemas' keys the whole population.
 */
import { AgentProposalKind, WorkItemPriority } from '@prisma/client';

import {
    CreateControlSchema,
    ProposedFindingSchema,
    CreatePolicySchema,
    CreateRiskSchema,
    UpdateControlSchema,
    UpdateFindingSchema,
    UpdateRiskSchema,
} from '@/lib/schemas';
import { ExternalWriteProposalPayloadSchema } from '@/lib/agentic/external-write-proposal';
import { ProposedProcessMapSchema } from '@/lib/agentic/process-map-proposal';
import { ProposedEvidenceSchema } from '@/lib/agentic/code-execution/proposed-evidence';
import { moduleProposalActions } from '@/lib/modules/agent-proposals';
import {
    PROPOSAL_FIELD_NAMES,
    PROPOSAL_KINDS,
    PROPOSAL_PRIORITIES,
    isProposalDay,
    proposalFieldLabelKey,
    proposalFieldValueKey,
    proposalKindLabelKey,
    proposalKindNoun,
} from '@/lib/agentic/proposal-labels';

type PmMessages = { modules: { pm: { workItems: { priority: Record<string, string> } } } };
const en = require('../../messages/en.json') as Record<string, unknown>;
const bg = require('../../messages/bg.json') as Record<string, unknown>;

function lookup(messages: Record<string, unknown>, dotted: string): unknown {
    return `agents.${dotted}`
        .split('.')
        .reduce<unknown>(
            (node, part) => (node && typeof node === 'object' ? (node as Record<string, unknown>)[part] : undefined),
            messages,
        );
}

/** The object keys of a zod schema, through any refinement or pipe wrapping it. */
function keysOf(schema: unknown): string[] {
    let node = schema as Record<string, unknown> | undefined;
    for (let depth = 0; depth < 10 && node; depth++) {
        const shape = (node as { shape?: Record<string, unknown> }).shape;
        if (shape && typeof shape === 'object') return Object.keys(shape);
        const def = ((node as { _zod?: { def?: Record<string, unknown> } })._zod?.def ??
            (node as { def?: Record<string, unknown> }).def ??
            (node as { _def?: Record<string, unknown> })._def) as Record<string, unknown> | undefined;
        node = (def?.in ?? def?.schema ?? def?.innerType) as Record<string, unknown> | undefined;
    }
    throw new Error('not an object schema');
}

const PAYLOAD_SCHEMAS = {
    CreateRiskSchema,
    UpdateRiskSchema,
    CreateControlSchema,
    UpdateControlSchema,
    CreatePolicySchema,
    ProposedFindingSchema,
    UpdateFindingSchema,
    ExternalWriteProposalPayloadSchema,
    // Reached through `.superRefine`: `keysOf` walks the wrapper to the shape.
    ProposedProcessMapSchema,
    // Agent code execution, Step 5: a code run's file asked to become evidence.
    ProposedEvidenceSchema,
    // P11.3c3: what each module proposal action stores.
    ...Object.fromEntries(moduleProposalActions().map((a) => [`${a.module}_${a.action}`, a.storedSchema])),
};

describe('proposal labels', () => {
    it('the kind list is the AgentProposalKind enum', () => {
        expect([...PROPOSAL_KINDS].sort()).toEqual(Object.values(AgentProposalKind).sort());
    });

    it('the field list is exactly the payload schemas’ keys', () => {
        const schemaKeys = new Set(Object.values(PAYLOAD_SCHEMAS).flatMap(keysOf));
        // The population is real: every schema contributed.
        for (const [name, schema] of Object.entries(PAYLOAD_SCHEMAS)) {
            expect({ name, keys: keysOf(schema).length > 0 }).toEqual({ name, keys: true });
        }
        const listed = new Set<string>(PROPOSAL_FIELD_NAMES);
        expect({ unnamed: [...schemaKeys].filter((k) => !listed.has(k)).sort() }).toEqual({ unnamed: [] });
        expect({ stale: [...listed].filter((k) => !schemaKeys.has(k)).sort() }).toEqual({ stale: [] });
        expect(listed.size).toBe(PROPOSAL_FIELD_NAMES.length);
    });

    it.each([
        ['en', en],
        ['bg', bg],
    ] as const)('every label resolves to a non-empty string in %s', (_locale, messages) => {
        const missing: string[] = [];
        for (const kind of PROPOSAL_KINDS) {
            const key = proposalKindLabelKey(kind)!;
            const v = lookup(messages, key);
            if (typeof v !== 'string' || v.trim() === '') missing.push(key);
        }
        for (const field of PROPOSAL_FIELD_NAMES) {
            const key = proposalFieldLabelKey(field)!;
            const v = lookup(messages, key);
            if (typeof v !== 'string' || v.trim() === '') missing.push(key);
        }
        // Each module proposal action is named by its own label (P11.3c3).
        for (const a of moduleProposalActions()) {
            const key = proposalKindLabelKey('MODULE', { sourceModule: a.module, moduleAction: a.action })!;
            expect(key).toBe(`proposals.moduleAction.${a.module}_${a.action}`);
            const v = lookup(messages, key);
            if (typeof v !== 'string' || v.trim() === '') missing.push(key);
        }
        expect(missing).toEqual([]);
        // A priority is the word the work item's own page shows, and none is left out.
        const words = (messages as unknown as PmMessages).modules.pm.workItems.priority;
        expect(Object.values(WorkItemPriority).filter((p) => p !== 'NONE').sort()).toEqual([...PROPOSAL_PRIORITIES].sort());
        expect(PROPOSAL_PRIORITIES.map((p) => lookup(messages, proposalFieldValueKey('priority', p)!))).toEqual(PROPOSAL_PRIORITIES.map((p) => words[p]));
    });

    it('a day is one in a field that holds days alone, and written as one', () => {
        expect(isProposalDay('dueDate', '2027-01-20')).toBe(true);
        expect(isProposalDay('startDate', '2027-01-20')).toBe(true);
        expect(isProposalDay('title', '2027-01-20')).toBe(false);
        expect(isProposalDay('dueDate', '2027-01-20T09:00:00.000Z')).toBe(false);
        expect(isProposalDay('dueDate', null)).toBe(false);
    });

    it('a name not on the list has no key, so it is shown as stored', () => {
        expect(proposalKindLabelKey('SOMETHING_NEW')).toBeNull();
        expect(proposalFieldLabelKey('legacyColumn')).toBeNull();
        // A prototype key is not a field name.
        expect(proposalFieldLabelKey('constructor')).toBeNull();
        expect(proposalFieldValueKey('priority', 'SOMEDAY')).toBeNull();
        expect(proposalFieldValueKey('priority', null)).toBeNull();
        expect(proposalFieldValueKey('title', 'HIGH')).toBeNull();
    });
});

describe('proposalKindNoun', () => {
    it('names every kind in words, never as its stored code', () => {
        for (const kind of PROPOSAL_KINDS) {
            const noun = proposalKindNoun(kind);
            expect({ kind, noun: /^[a-z ]+$/.test(noun) }).toEqual({ kind, noun: true });
        }
        expect(proposalKindNoun('PROCESS_MAP')).toBe('process map');
        expect(proposalKindNoun('EXTERNAL_WRITE')).toBe('external write');
    });

    it('an unknown kind, or a prototype key, reads as "item"', () => {
        expect(proposalKindNoun('SOMETHING_NEW')).toBe('item');
        expect(proposalKindNoun('constructor')).toBe('item');
    });
});
