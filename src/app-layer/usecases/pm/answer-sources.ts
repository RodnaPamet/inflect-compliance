/**
 * What an agent's answer rests on, as one reader may see it (Islestone module
 * 7.8a): the records its sources are in, whether each still says the line it was
 * quoted for, and what a posted comment that began as such a draft says of
 * itself.
 *
 * A source is a private matter of its project. An answer is read by whoever sees
 * the question, and approved by one of them, so a record is named to a reader
 * only by the module's own reads as they are for that reader now: an item or a
 * page they could open. Of any other they are told that there is one. Deleted
 * and hidden read alike, or the difference would be the news.
 */
import { saysLine, sourceKey } from '@/app-layer/domain/pm/answer';
import { mayReadPages } from '@/app-layer/policies/pm/page';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { mayReadWorkItems } from '@/app-layer/policies/pm/work-item';
import { KnowledgeTextRepository } from '@/app-layer/repositories/pm/KnowledgeTextRepository';
import { PageRepository } from '@/app-layer/repositories/pm/PageRepository';
import { PmProposalResultRepository } from '@/app-layer/repositories/pm/PmProposalResultRepository';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import type { RequestContext } from '@/app-layer/types';
import { readProposedByAgents } from '@/app-layer/usecases/module-agent-proposals';
import { readModuleAgentNames } from '@/app-layer/usecases/module-agents';
import type { PrismaTx } from '@/lib/db-context';
import type { AnswerProposal, AnswerRecord, AnswerSource, AnswerSourceModel, DraftedAnswer } from '@/lib/pm/answer/types';
import { searchableText } from '@/lib/pm/search/configuration';

import { pmKnowledge } from './knowledge-sources';
import { keyOf } from './work-item-shared';

type SourceRef = Pick<AnswerSource, 'sourceModel' | 'sourceId'>;

const idsOf = (sources: readonly SourceRef[], model: AnswerSourceModel) => [...new Set(sources.filter((s) => s.sourceModel === model).map((s) => s.sourceId))];

/** The records these sources are in, by source, of those the reader may open now: an archived project's too, which is read as before. */
export async function recordsSeen(db: PrismaTx, ctx: RequestContext, sources: readonly SourceRef[]): Promise<ReadonlyMap<string, AnswerRecord>> {
    const itemOf = new Map(idsOf(sources, 'WorkItem').map((id) => [sourceKey({ sourceModel: 'WorkItem', sourceId: id }), id]));
    const pageOf = new Map(idsOf(sources, 'Page').map((id) => [sourceKey({ sourceModel: 'Page', sourceId: id }), id]));
    // A comment is as visible as what it is on.
    for (const c of await KnowledgeTextRepository.commentRecords(db, ctx, [...idsOf(sources, 'WorkItemComment'), ...idsOf(sources, 'PageComment')])) {
        if (c.workItemId) itemOf.set(sourceKey({ sourceModel: 'WorkItemComment', sourceId: c.id }), c.workItemId);
        if (c.pageId) pageOf.set(sourceKey({ sourceModel: 'PageComment', sourceId: c.id }), c.pageId);
    }
    const v = await visibleProjects(ctx, db);
    const itemIds = mayReadWorkItems(ctx) ? [...new Set(itemOf.values())] : [];
    const pageIds = mayReadPages(ctx) ? [...new Set(pageOf.values())] : [];
    const items = new Map(itemIds.length > 0 ? (await WorkItemRepository.findVisibleByIds(db, ctx, v, itemIds)).map((i) => [i.id, i]) : []);
    const pages = new Map((await PageRepository.refsByIds(db, ctx, v, pageIds)).map((p) => [p.id, p]));

    return new Map(
        sources.flatMap((s): Array<[string, AnswerRecord]> => {
            const key = sourceKey(s);
            const item = items.get(itemOf.get(key) ?? '');
            if (item) return [[key, { type: 'WorkItem', id: item.id, key: keyOf(item), title: item.title }]];
            const page = pages.get(pageOf.get(key) ?? '');
            return page ? [[key, { type: 'Page', id: page.id, key: null, title: page.title }]] : [];
        }),
    );
}

/** A comment of any length: the index leaves out one of a few words, and "2600 mm" is what a question about a width is answered from. */
const COMMENTS = new Map<string, typeof KnowledgeTextRepository.itemComments | typeof KnowledgeTextRepository.pageComments>([
    ['WorkItemComment', KnowledgeTextRepository.itemComments],
    ['PageComment', KnowledgeTextRepository.pageComments],
]);

/**
 * What each source's record says now, by source, whoever may see it: the text an
 * agent is given of it by any tool that reads it, without the people called in it.
 * A deleted record is absent.
 */
export async function sourceTexts(db: PrismaTx, ctx: RequestContext, sources: readonly SourceRef[]): Promise<ReadonlyMap<string, string>> {
    const read = await Promise.all(
        pmKnowledge.sources.map(async (source) => {
            const model = source.name as AnswerSourceModel;
            const ids = idsOf(sources, model);
            const comments = COMMENTS.get(model);
            const texts = comments
                ? (await comments(db, ctx, ids)).map(({ id, body }) => [id, searchableText(body)] as const)
                : [...(await source.read(db, ctx, ids))].map(([id, { text }]) => [id, text] as const);
            return texts.map(([sourceId, text]) => [sourceKey({ sourceModel: model, sourceId }), text] as const);
        }),
    );
    return new Map(read.flat());
}

/** The days these sources and what they are on say of themselves, by source: an agent is given them with the text. */
export async function daysOfSources(db: PrismaTx, ctx: RequestContext, sources: readonly SourceRef[]): Promise<ReadonlyMap<string, string[]>> {
    const comments = [...idsOf(sources, 'WorkItemComment'), ...idsOf(sources, 'PageComment')];
    const days = await KnowledgeTextRepository.daysOf(db, ctx, { items: idsOf(sources, 'WorkItem'), pages: idsOf(sources, 'Page'), comments });
    return new Map(sources.map((s) => [sourceKey(s), (days.get(s.sourceId) ?? []).map((d) => d.toISOString())]));
}

/** Whether a source still says its line, by {@link sourceTexts}. */
export const standsIn = (texts: ReadonlyMap<string, string>, s: AnswerSource): boolean => saysLine(texts.get(sourceKey(s)) ?? '', s.line);

/** Which of these sources still say their line, whoever may see them: a check, whose answer is a yes or a no and never a text. */
export async function sourcesThatStand(db: PrismaTx, ctx: RequestContext, sources: readonly AnswerSource[]): Promise<ReadonlySet<AnswerSource>> {
    const texts = await sourceTexts(db, ctx, sources);
    return new Set(sources.filter((s) => standsIn(texts, s)));
}

/** What each of these comments that a person posted from an agent's drafted answer says of itself to this reader, by the comment's id; any other is absent. */
export async function draftedAnswersOf(db: PrismaTx, ctx: RequestContext, commentIds: readonly string[]): Promise<Map<string, DraftedAnswer>> {
    const made = await PmProposalResultRepository.proposalsOfComments(db, ctx, commentIds);
    const answers = await readProposedByAgents(db, ctx, { module: 'PM', action: 'answer' }, made.map((m) => m.proposalId));
    if (answers.size === 0) return new Map();
    const sourcesOf = (proposalId: string) => (answers.get(proposalId)!.stored as AnswerProposal).sources;
    const drafted = made.filter((m) => answers.has(m.proposalId));
    const records = await recordsSeen(db, ctx, drafted.flatMap((m) => sourcesOf(m.proposalId)));
    const names = await readModuleAgentNames(db, ctx, [...answers.values()].flatMap((a) => a.agentId ?? []));
    return new Map(
        drafted.map(({ commentId, proposalId }): [string, DraftedAnswer] => {
            const keys = [...new Set(sourcesOf(proposalId).map(sourceKey))];
            // Two lines of one record, and two comments on it, are one place to look.
            const seen = new Map(keys.flatMap((key) => records.get(key) ?? []).map((record) => [record.id, record]));
            const agent = names.get(answers.get(proposalId)!.agentId ?? '') ?? null;
            return [commentId, { agent, records: [...seen.values()], unseen: keys.filter((key) => !records.has(key)).length }];
        }),
    );
}
