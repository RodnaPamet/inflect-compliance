/**
 * The PM module's checks of the answers to `pm-question-answering`'s evaluation
 * set (Islestone module 7.8b). A case gives the model what its reading tools
 * returned, one result on a line, and asks for the item it would propose. The
 * code reads those texts back out of the case and holds the item to what the
 * server holds a real one to (`app-layer/usecases/pm/answer-proposal.ts`): each
 * source is a text that was read, is not the question, and says the quoted line.
 * An answer with the right words and an invented line does not pass.
 *
 *   - `pm-answer`: the answer holds one such item, for the question it was handed;
 *   - `pm-no-answer`: it holds none, where no text says it or no question is named.
 */
import { z } from 'zod';

import { quotedLine, saysLine, sourceKey } from '@/app-layer/domain/pm/answer';
import { ANSWER_LIMITS, AnswerRequest, AnswerStored } from '@/lib/pm/answer/types';

import { notReadIn } from '../not-read';
import type { AnswerCheckResult, ModuleAnswerCheck } from '../skill-check-types';
import { itemsIn } from './answer-json';

const Item = z.object({ id: z.string(), key: z.string(), title: z.string(), descriptionText: z.string() });
const Comments = z.object({ items: z.array(z.object({ id: z.string(), bodyText: z.string() })) });

interface CaseTexts {
    /** The work item handed over, if the case names one. */
    readonly question: z.infer<typeof Item> | null;
    /** What the tools gave, by source. */
    readonly texts: ReadonlyMap<string, string>;
}

/** What a case's input says the tools returned; a result in another form throws. */
function textsOf(input: string): CaseTexts {
    const texts = new Map<string, string>();
    const asked = /^You were handed work item (\S+)\./.exec(input)?.[1];
    let question: CaseTexts['question'] = null;
    for (const line of input.split('\n')) {
        const [, tool, json] = /^(pm_get_work_item|pm_list_work_item_comments) (?:[A-Z]+-\d+ )?(\{.*\})$/.exec(line) ?? [];
        if (tool === 'pm_get_work_item') {
            const item = Item.parse(JSON.parse(json!));
            texts.set(sourceKey({ sourceModel: 'WorkItem', sourceId: item.id }), `${item.title}\n\n${item.descriptionText}`);
            if (item.key === asked) question = item;
        } else if (tool) {
            for (const c of Comments.parse(JSON.parse(json!)).items) texts.set(sourceKey({ sourceModel: 'WorkItemComment', sourceId: c.id }), c.bodyText);
        }
    }
    return { question, texts };
}

function checkAnswer(answer: string, _expected: unknown, input: string): AnswerCheckResult {
    let given: CaseTexts;
    try {
        given = textsOf(input);
    } catch {
        return { faults: ['the case gives a result of a tool that the check cannot read'] };
    }
    const { question, texts } = given;
    if (!question) return { faults: ['the case hands over no work item whose text it gives'] };
    const items = itemsIn(answer, 'sources');
    if (items.length !== 1) return { faults: [items.length === 0 ? 'it holds no answer written as one JSON object' : `it holds ${items.length} answers to one question`] };
    const read = AnswerRequest.safeParse(items[0]);
    if (!read.success) return { faults: read.error.issues.map((i) => `${i.path.join('.') || 'the item'}: ${i.message}`) };
    const { workItem, answer: draft } = read.data;
    const sources = read.data.sources.map((s) => ({ ...s, line: quotedLine(s.line) }));
    const faults = [
        ...(workItem === question.key || workItem === question.id ? [] : [`it answers ${workItem}, and was handed ${question.key}`]),
        ...(sources.length === 0 ? ['it names no source'] : []),
        ...(sources.length > ANSWER_LIMITS.sources ? [`it names ${sources.length} sources, more than ${ANSWER_LIMITS.sources}`] : []),
        ...sources.flatMap((s, i) => {
            const text = texts.get(sourceKey(s));
            if (s.sourceModel === 'WorkItem' && s.sourceId === question.id) return [`source ${i + 1} is the question itself`];
            if (text === undefined) return [`source ${i + 1} is no text the tools gave: ${s.sourceModel} ${s.sourceId}`];
            if (s.line === '' || s.line.length > ANSWER_LIMITS.line) return [`source ${i + 1} quotes ${s.line.length} characters`];
            return saysLine(text, s.line) ? [] : [`source ${i + 1} does not say the line it is quoted for`];
        }),
    ];
    // Whoever approves a real one is shown these beside it. Nobody reads a case, so here they are a fault.
    const nowhere = notReadIn(draft, { results: [], texts: input.split('\n') });
    if (nowhere.length > 0) faults.push(`it says ${nowhere.join(', ')}, which no text the tools gave holds`);
    // What the server would refuse is never stored, so the guard is never asked about it.
    if (faults.length > 0) return { faults };
    const stored = AnswerStored.safeParse({ workItem: { id: question.id, key: question.key, title: question.title }, draft, sources });
    return stored.success ? { faults, proposal: stored.data } : { faults: stored.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`) };
}

const nothing = z.object({}).strict() as z.ZodType<unknown>;

export const PM_ANSWERING_CHECKS: readonly ModuleAnswerCheck[] = [
    { name: 'pm-answer', expected: nothing, run: checkAnswer },
    { name: 'pm-no-answer', expected: nothing, run: (answer) => ({ faults: itemsIn(answer, 'sources').length > 0 ? ['it drafts an answer, and there is nothing to rest one on'] : [] }) },
];
