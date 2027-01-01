/**
 * An answer an agent drafts to a question, with what it rests on, as one
 * proposal (Islestone module 7.8a; its roadmap 7.8): read when it is proposed,
 * shown to each reviewer as far as they may see, asked again when it is
 * approved, and posted as the approver's comment. The queue, its guards and its
 * review are Platform's, as for every proposal (`./agent-proposals.ts` says how
 * the three steps divide).
 *
 *   - **No source, no draft.** One to eight records, each with the line it is
 *     quoted for. Every source is one the proposer may read now and whose text
 *     says that line now: a model's word for what it read is not taken. Whatever
 *     is wrong is named at once, so one more call mends it.
 *   - **Items and comments for an agent, pages besides for a person asking the
 *     assistant**, as `pm_find_related` answers them: what a tool may not find
 *     for a caller, it may not quote for them either.
 *   - **What an agent wrote is no source**, until a person marked it as the
 *     answer: an answer that rests on another draft rests on nothing.
 *   - **A person decides twice.** Approving posts a comment and does no more;
 *     that it is the answer is marked by a person, as for any comment
 *     (`./work-item-answer.ts`).
 */
import { distinctSources, quotedLine, saysLine, sourceKey } from '@/app-layer/domain/pm/answer';
import { isClosedCategory } from '@/app-layer/domain/pm/workflow-state';
import { mayReadPagesByTool } from '@/app-layer/policies/pm/page';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { assertCanReadWorkItems, mayReadWorkItems } from '@/app-layer/policies/pm/work-item';
import { KnowledgeTextRepository } from '@/app-layer/repositories/pm/KnowledgeTextRepository';
import { PmProposalResultRepository } from '@/app-layer/repositories/pm/PmProposalResultRepository';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { badRequest, ConflictError } from '@/lib/errors/types';
import { notReadIn } from '@/lib/modules/not-read';
import { ANSWER_LIMITS, type AnswerProposal, type AnswerRequestItem, type AnswerShownTo, type AnswerSource, type AnswerSourceModel } from '@/lib/pm/answer/types';
import { runInPmReadContext } from '@/lib/pm/db-context';
import { sanitizePlainText } from '@/lib/security/sanitize';

import { assertCommentStillStands, makeProposedComment } from './agent-proposals';
import { daysOfSources, recordsSeen, sourcesThatStand, sourceTexts, standsIn } from './answer-sources';
import { resolveApiWorkItemId } from './api-v1';
import { answerShownInTx } from './field-set';
import { pmKnowledge } from './knowledge-sources';
import { keyOf, loadWritableItem } from './work-item-shared';

/** 400: the answer cannot be proposed as sent; `details.faults` lists each fault. */
export const PM_ANSWER_INVALID = 'PM_ANSWER_INVALID' as const;
/** 400: the work item takes no answer now; `details.why` says which of the three it is. */
export const PM_NOT_AN_OPEN_QUESTION = 'PM_NOT_AN_OPEN_QUESTION' as const;
/** 409: a source is gone or no longer says what the answer quotes from it. */
export const PM_ANSWER_SOURCE_CHANGED = 'PM_ANSWER_SOURCE_CHANGED' as const;

type SourceModelRead = (typeof pmKnowledge.sources)[number];

/** What is wrong with one source, or null. */
type SourceFault = (source: AnswerSource) => string | null;

/** A question nobody has answered: only such an item has an answer to draft. */
async function assertOpenQuestion(db: PrismaTx, ctx: RequestContext, item: Awaited<ReturnType<typeof loadWritableItem>>): Promise<void> {
    if (!(await answerShownInTx(db, ctx, item))) {
        throw badRequest('This work item is not a question: its type has no answer. Propose a comment instead.', { reason: PM_NOT_AN_OPEN_QUESTION, why: 'TYPE' });
    }
    if (item.answerCommentId) {
        throw badRequest('This question already has an answer, which a person marked. Propose a comment if something is missing from it.', { reason: PM_NOT_AN_OPEN_QUESTION, why: 'ANSWERED' });
    }
    if (isClosedCategory(item.stateCategory)) {
        throw badRequest('This question is closed. Propose a comment if something is missing from it.', { reason: PM_NOT_AN_OPEN_QUESTION, why: 'CLOSED' });
    }
}

/** Of these comments, those an agent drafted and no person has marked as the answer of what they are on. */
async function unmarkedDrafts(db: PrismaTx, ctx: RequestContext, commentIds: readonly string[]): Promise<ReadonlySet<string>> {
    const drafted = (await PmProposalResultRepository.proposalsOfComments(db, ctx, commentIds)).map((c) => c.commentId);
    if (drafted.length === 0) return new Set();
    const on = await KnowledgeTextRepository.commentRecords(db, ctx, drafted);
    const items = await WorkItemRepository.findVisibleByIds(db, ctx, await visibleProjects(ctx, db), [...new Set(on.flatMap((c) => c.workItemId ?? []))]);
    const marked = new Set(items.flatMap((i) => i.answerCommentId ?? []));
    return new Set(drafted.filter((id) => !marked.has(id)));
}

/**
 * What the database says against each source, asked once for all of them. An
 * unknown id and one the proposer may not see are told in the same words, and no
 * fault repeats a word of a record.
 */
async function sourceFaults(db: PrismaTx, ctx: RequestContext, sources: readonly AnswerSource[], opts: { questionId: string; pages: boolean }): Promise<SourceFault> {
    const open = (source: SourceModelRead) => source.mayRead(ctx) && (opts.pages || !isPageSource(source.name));
    const cited = await Promise.all(
        pmKnowledge.sources.filter(open).map(async (source) => {
            const sourceModel = source.name as AnswerSourceModel;
            const ids = [...new Set(sources.filter((s) => s.sourceModel === sourceModel).map((s) => s.sourceId))];
            return [...(await source.cite(db, ctx, ids)).keys()].map((sourceId) => ({ sourceModel, sourceId }));
        }),
    );
    const texts = await sourceTexts(db, ctx, cited.flat());
    const drafts = await unmarkedDrafts(db, ctx, sources.flatMap((s) => (s.sourceModel === 'WorkItemComment' ? [s.sourceId] : [])));
    return (s) => {
        if (s.line === '') return 'quotes no line. Copy the one line of the passage that the answer rests on.';
        if (s.line.length > ANSWER_LIMITS.line) return `quotes ${s.line.length} characters. Copy one line, at most ${ANSWER_LIMITS.line}.`;
        if (!opts.pages && isPageSource(s.sourceModel)) return 'is a page, which you may not quote here. Rest the answer on work items and their comments.';
        if (s.sourceModel === 'WorkItem' && s.sourceId === opts.questionId) return 'is the question itself.';
        const text = texts.get(sourceKey(s));
        if (text === undefined) return 'was not found. Send WorkItem with the id of a work item or WorkItemComment with the id of a comment, as the tool you read it with gave it.';
        if (drafts.has(s.sourceId)) return 'is a comment an agent wrote, which no person has marked as an answer. Rest the answer on what that comment rests on.';
        if (!saysLine(text, s.line)) return 'does not say the line you quote. Copy the line exactly as it stands, without leaving anything out; where it calls an agent by an @name, copy what stands before or after the name.';
        return null;
    };
}

const isPageSource = (model: string) => model === 'Page' || model === 'PageComment';
const isComment = (model: string) => model === 'WorkItemComment' || model === 'PageComment';

/** A drafted answer as it is stored, or everything that is wrong with it. */
export async function readAnswerProposal(ctx: RequestContext, item: AnswerRequestItem, by: { readonly askedInAssistant?: true } = {}): Promise<AnswerProposal> {
    await assertCanReadWorkItems(ctx);
    const id = await resolveApiWorkItemId(ctx, item.workItem);
    const draft = sanitizePlainText(item.answer).trim();
    const sent = item.sources.map((s) => ({ ...s, line: quotedLine(s.line) }));
    const sources = distinctSources(sent);
    return runInPmReadContext(ctx, async (db) => {
        const question = await loadWritableItem(db, ctx, await visibleProjects(ctx, db), id);
        await assertOpenQuestion(db, ctx, question);
        const faultOf = await sourceFaults(db, ctx, sources, { questionId: question.id, pages: mayReadPagesByTool(ctx, by) });
        const faults = [
            ...(draft === '' ? ['The answer has no text.'] : []),
            ...(draft.length > ANSWER_LIMITS.text ? [`The answer has ${draft.length} characters; at most ${ANSWER_LIMITS.text} are taken.`] : []),
            ...(sources.length === 0 ? ['The answer names no source. If you found none, propose nothing and say so, with where you looked.'] : []),
            ...(sources.length > ANSWER_LIMITS.sources ? [`The answer names ${sources.length} sources; keep the ${ANSWER_LIMITS.sources} it rests on most.`] : []),
            // Numbered as they were sent: one sent twice is one source, and goes by its first number.
            ...sources.flatMap((s) => {
                const fault = faultOf(s);
                return fault ? [`Source ${sent.findIndex((x) => sourceKey(x) === sourceKey(s) && x.line === s.line) + 1} ${fault}`] : [];
            }),
        ];
        if (faults.length > 0) throw badRequest(`This answer cannot be proposed yet. ${faults.join(' ')}`, { reason: PM_ANSWER_INVALID, faults });
        return { workItem: { id: question.id, key: keyOf(question), title: question.title }, draft, sources };
    });
}

/**
 * These answers as one reader is shown them. What stands against approving one is
 * said whether or not the reader sees the source; what the source is, and what
 * it says, is sent only to a reader who may open it.
 *
 * A key, a date or a figure of the draft that stands in none of the texts the
 * reader can open is named (`nowhere`, gate H7): they would post it as their own,
 * and have no line to look it up in. It refuses nothing, because a right answer
 * also works things out and says what the agent read elsewhere. The whole text of
 * a source counts and not its line alone, and so do the key, the title and the
 * days of its record, which the agent was given with it.
 */
export async function answersShown(db: PrismaTx, ctx: RequestContext, answers: readonly AnswerProposal[]): Promise<AnswerShownTo[]> {
    const sources = answers.flatMap((a) => a.sources);
    const ids = [...new Set(answers.map((a) => a.workItem.id))];
    const asked = ids.map((sourceId) => ({ sourceModel: 'WorkItem' as const, sourceId }));
    const records = await recordsSeen(db, ctx, [...asked, ...sources]);
    const texts = await sourceTexts(db, ctx, [...asked, ...sources]);
    const days = await daysOfSources(db, ctx, [...asked, ...sources].filter((s) => records.has(sourceKey(s))));
    const questions = mayReadWorkItems(ctx) ? await WorkItemRepository.findVisibleByIds(db, ctx, await visibleProjects(ctx, db), ids) : [];
    const standingOf = (id: string): AnswerShownTo['question'] => {
        const question = questions.find((q) => q.id === id);
        if (!question) return 'UNSEEN';
        return question.answerCommentId ? 'ANSWERED' : isClosedCategory(question.stateCategory) ? 'CLOSED' : 'OPEN';
    };
    const nowhereOf = ({ workItem, draft, sources: of }: AnswerProposal): string[] => {
        const open = [{ sourceModel: 'WorkItem' as const, sourceId: workItem.id }, ...of].map(sourceKey).filter((key) => records.has(key));
        return notReadIn(draft, {
            results: [],
            texts: open.flatMap((key) => [texts.get(key) ?? '', records.get(key)!.title, records.get(key)!.key ?? '']),
            moments: open.flatMap((key) => days.get(key) ?? []),
        });
    };
    return answers.map((answer) => ({
        workItem: answer.workItem,
        draft: answer.draft,
        nowhere: nowhereOf(answer),
        question: standingOf(answer.workItem.id),
        sources: answer.sources.map((s) => {
            const record = records.get(sourceKey(s));
            return {
                seen: record ? { record, comment: s.sourceModel === 'WorkItemComment' || s.sourceModel === 'PageComment', line: s.line } : null,
                stands: standsIn(texts, s),
            };
        }),
    }));
}

/**
 * Refuse, as the approver, an answer that can no longer be posted as it was read:
 *
 *   - its question is deleted, out of their sight or in an archived project,
 *     where nobody could comment;
 *   - a source is gone, or no longer says its line. The answer rested on it, and
 *     nobody has looked since. That is so for a source the approver cannot see
 *     too, and they are told no more than its number: the one who could have
 *     noticed is not the one deciding.
 *
 * A question closed or answered meanwhile is shown and not refused: a comment on
 * it is as useful as anybody's, and which it is, the approver judges. So is a
 * source they cannot see: a colleague of that project may be asked.
 */
export async function assertAnswerStillStands(ctx: RequestContext, p: AnswerProposal): Promise<void> {
    await assertCommentStillStands(ctx, { workItem: p.workItem, comment: p.draft });
    const standing = await runInPmReadContext(ctx, (db) => sourcesThatStand(db, ctx, p.sources));
    const changed = p.sources.flatMap((s, i) => (standing.has(s) ? [] : [i + 1]));
    if (changed.length > 0) {
        throw new ConflictError(`What this answer rests on changed since it was proposed (source ${changed.join(', ')}). Reject it and ask again.`, { reason: PM_ANSWER_SOURCE_CHANGED, sources: changed });
    }
}

/** Post the answer as the approver's comment, once. Its sources stand beside the comment, to each reader as far as they may see (`draftedAnswersOf`), and are no part of its text. */
export const makeProposedAnswer = (ctx: RequestContext, p: AnswerProposal, proposalId: string): Promise<string> =>
    makeProposedComment(ctx, { workItem: p.workItem, comment: p.draft }, { proposalId });
