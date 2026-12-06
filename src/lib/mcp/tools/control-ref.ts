/**
 * `controlRef` on a `propose_finding` item (#6121, owner decision 2026-12-05):
 * a finding may name its control by code or name instead of `controlId`, and
 * when the name is ambiguous the USER picks the control (elicitation).
 *
 * ## What resolves it
 *
 * `search_controls`, through `runReadTool`. Resolving a name IS reading the
 * control register, so it takes the read tool's own gate: the agent must be
 * granted `search_controls`, its key must carry `controls:read`, and its
 * principal must hold `controls.view`. A caller that may not search controls
 * may still send `controlId`; it may not learn which controls exist by sending
 * names.
 *
 * ## When the user is asked
 *
 *   - exactly one control whose code or name equals the reference (any case):
 *     linked, nobody is asked;
 *   - several exact matches, or only partial matches: AMBIGUOUS;
 *   - no match at all: refused, nothing is proposed.
 *
 * An ambiguous reference is answered `input_required` with one pick-one form per
 * item when the client declared form elicitation; the re-sent call carries the
 * user's choice, which must be one of the controls the search returns THEN (the
 * list is read again, never trusted from the client). A client that cannot be
 * asked gets the candidates in an ordinary refusal, to resend with `controlId`.
 * Declining or cancelling proposes nothing.
 *
 * Elicitation never asks for an APPROVAL: what it settles is which control the
 * proposal names. A person still approves the proposal in the product.
 */
import { badRequest } from '@/lib/errors/types';

import type { McpInvocation } from '../authorize';
import type { McpElicitationContext, McpInputRequiredResult } from '../protocol';
import { runReadTool } from './registry';

/** The longest reference a caller may send; a code or a name, never a document. */
export const CONTROL_REF_MAX_LENGTH = 200;
/** How many candidates one search offers the user. */
export const CONTROL_REF_CANDIDATES = 10;

interface Candidate {
    id: string;
    label: string;
}

/** The `inputRequests` key for item `index` (zero-based). */
export function controlRefRequestKey(index: number): string {
    return `controlRef-${index}`;
}

async function candidatesFor(inv: McpInvocation, ref: string): Promise<Candidate[]> {
    const result = await runReadTool(inv, 'search_controls', { query: ref, limit: CONTROL_REF_CANDIDATES });
    const text = result.content[0]?.text;
    const parsed = text ? (JSON.parse(text) as { controls?: Array<{ id: string; title: string }> }) : {};
    return (parsed.controls ?? []).map((c) => ({ id: c.id, label: c.title }));
}

/** Exact: the label (`CODE — name`, or the name) equals the reference, or its code or name does. */
function isExact(label: string, ref: string): boolean {
    const l = label.toLowerCase();
    const r = ref.toLowerCase();
    return l === r || l.startsWith(`${r} — `) || l.endsWith(` — ${r}`);
}

function elicitation(index: number, ref: string, pool: readonly Candidate[]) {
    return {
        method: 'elicitation/create' as const,
        params: {
            mode: 'form',
            message:
                `Finding ${index + 1} names its control as ${JSON.stringify(ref)}, which matches ` +
                `${pool.length === 1 ? 'one control only partly' : `${pool.length} controls`}. ` +
                'Which control is it? Choosing one only names the control; the finding is still ' +
                'a proposal for a person to approve.',
            requestedSchema: {
                type: 'object',
                properties: {
                    controlId: {
                        type: 'string',
                        title: 'Control',
                        oneOf: pool.map((c) => ({ const: c.id, title: c.label })),
                    },
                },
                required: ['controlId'],
            },
        },
    };
}

/** The user's answer to one form: the chosen id, or a refusal naming what happened. */
function chosenIdOf(response: unknown, index: number): string {
    const r = response as { action?: unknown; content?: { controlId?: unknown } } | null;
    if (r?.action === 'decline' || r?.action === 'cancel') {
        throw badRequest(
            `The user did not choose a control for finding ${index + 1}, so nothing was proposed.`,
        );
    }
    if (r?.action !== 'accept' || typeof r.content?.controlId !== 'string') {
        throw badRequest(`The answer for finding ${index + 1}'s control is not a choice.`);
    }
    return r.content.controlId;
}

/**
 * Replace every item's `controlRef` with the `controlId` it names, or return
 * the questions to ask first. Items without a `controlRef` pass untouched.
 * Throws `badRequest` for a malformed reference, one sent beside `controlId`,
 * one nothing matches, a choice outside the candidates, a declined choice, and
 * an ambiguous reference from a client that cannot be asked.
 */
export async function resolveFindingControlRefs(
    inv: McpInvocation,
    items: ReadonlyArray<Record<string, unknown>>,
    elicit: McpElicitationContext | undefined,
): Promise<
    | { kind: 'resolved'; items: Array<Record<string, unknown>> }
    | { kind: 'input_required'; result: McpInputRequiredResult }
> {
    const resolved: Array<Record<string, unknown>> = [];
    const questions: McpInputRequiredResult['inputRequests'] = {};

    for (const [index, item] of items.entries()) {
        if (!('controlRef' in item)) {
            resolved.push(item);
            continue;
        }
        const { controlRef: raw, ...rest } = item;
        if (rest.controlId !== undefined && rest.controlId !== null) {
            throw badRequest(`Finding ${index + 1} sends both controlRef and controlId; send one.`);
        }
        if (
            typeof raw !== 'string' ||
            raw.trim() === '' ||
            raw.length > CONTROL_REF_MAX_LENGTH ||
            /[\u0000-\u001F\u007F]/.test(raw)
        ) {
            throw badRequest(
                `Finding ${index + 1}'s controlRef must be a control's code or name, ` +
                    `one line of at most ${CONTROL_REF_MAX_LENGTH} characters.`,
            );
        }
        const ref = raw.trim();
        const candidates = await candidatesFor(inv, ref);
        const exact = candidates.filter((c) => isExact(c.label, ref));
        if (exact.length === 1) {
            resolved.push({ ...rest, controlId: exact[0].id });
            continue;
        }
        const pool = exact.length > 1 ? exact : candidates;
        if (pool.length === 0) {
            throw badRequest(
                `No control matches finding ${index + 1}'s controlRef ${JSON.stringify(ref)}, so nothing was proposed.`,
            );
        }

        const key = controlRefRequestKey(index);
        const response = elicit?.responses[key];
        if (response !== undefined) {
            const chosen = chosenIdOf(response, index);
            if (!pool.some((c) => c.id === chosen)) {
                throw badRequest(
                    `The control chosen for finding ${index + 1} is not one of those that match ${JSON.stringify(ref)}.`,
                );
            }
            resolved.push({ ...rest, controlId: chosen });
            continue;
        }
        if (!elicit?.supported) {
            throw badRequest(
                `Finding ${index + 1}'s controlRef ${JSON.stringify(ref)} matches several controls: ` +
                    pool.map((c) => `${c.label} (controlId ${c.id})`).join('; ') +
                    '. Send the item again with the controlId of the right one; nothing was proposed.',
            );
        }
        questions[key] = elicitation(index, ref, pool);
        resolved.push(item);
    }

    if (Object.keys(questions).length > 0) {
        return { kind: 'input_required', result: { resultType: 'input_required', inputRequests: questions } };
    }
    return { kind: 'resolved', items: resolved };
}
