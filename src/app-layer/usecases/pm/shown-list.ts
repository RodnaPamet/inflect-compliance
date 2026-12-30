/**
 * A list of work items somebody asked the assistant for, as the filters the
 * list has already (roadmap 7.3).
 *
 *   - `showList` is the tool's: the names a model passed on, looked up among
 *     what this person's filter bar offers (`readListRequest`), and the list as
 *     an address. Where a name is not clear there is no list, and the answer
 *     says what it could be.
 *   - `describeShownList` is the card's below the answer: the same address read
 *     back, as the reader may see it at that moment. The assistant sends the
 *     browser the address and never a name.
 *
 * Nothing is filtered or counted here a second time. The choices are the page's
 * own reads (`work-item-views.ts`), a view's values become the list's query as
 * the page makes them (`listQueryOf`), and the rows and their number are the
 * list's (`listWorkItems`, `countWorkItems`). So every rule about what a person
 * sees is where it was.
 */
import { cycleLabel } from '@/app-layer/domain/pm/cycle';
import { projectPageOf, readListRequest, type AskedList, type ListGround, type Unclear, type WhyUnclear } from '@/app-layer/domain/pm/list-request';
import { assertCanReadWorkItems } from '@/app-layer/policies/pm/work-item';
import { mayReadSavedViews, savedViewAffordances } from '@/app-layer/policies/pm/saved-view';
import { WorkItemQuerySchema } from '@/app-layer/schemas/pm/work-item.schemas';
import type { RequestContext } from '@/app-layer/types';
import { badRequest, notFound } from '@/lib/errors/types';
import { workspaceTranslator } from '@/lib/i18n/workspace-text';
import { fieldIdOfFilterKey, fieldIdOfOrder } from '@/lib/pm/work-items/custom-fields';
import { listAddress, readListAddress, type ListView } from '@/lib/pm/work-items/list-address';
import { isFixedWord, listFilters, listQueryOf, type ListChoice } from '@/lib/pm/work-items/list-choices';
import { listSentence, type ListTeller, type ShownBy, type ShownFilter, type ShownList } from '@/lib/pm/work-items/list-words';
import type { ViewProject, WorkItemViewConfig } from '@/lib/pm/work-items/types';

import { listDelegatesInUse } from './delegate-lists';
import { countWorkItems, listWorkItems, type ListWorkItemsQuery } from './work-item';
import { getPmWorkItemViewConfig, listPmMembers } from './work-item-views';

/** The work items an answer names of a list. */
export const SHOWN_ITEMS = 5;
/** What was asked for and no filter says: as many parts, and as much of each, as an answer repeats. */
export const LEFT_OUT_MAX = 8;
export const LEFT_OUT_CHARS = 120;
const NAME_MAX = 50;
const TITLE_MAX = 120;

const cut = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** What the page that opens a list reads, and the roster and the agents only where a filter names one. */
async function groundOf(ctx: RequestContext, projectKey: string | undefined, reads: { people: boolean; agents: boolean }): Promise<ListGround> {
    const config = await getPmWorkItemViewConfig(ctx, projectKey === undefined ? {} : { projectKeyPrefix: projectKey });
    return {
        config,
        members: reads.people ? await listPmMembers(ctx) : [],
        delegates: reads.agents ? await listDelegatesInUse(ctx) : [],
        me: ctx.userId,
    };
}

/** The list's query, as the page the address opens makes it. */
function queryOf(view: ListView, config: WorkItemViewConfig, project: ViewProject | null): Omit<ListWorkItemsQuery, 'limit' | 'cursor' | 'order' | 'dir'> {
    const typeOf = new Map(config.customFields.map((f) => [f.id, f.type]));
    const { filters, customFields } = listQueryOf(view.filters, (id) => typeOf.get(id));
    return { ...WorkItemQuerySchema.parse({ ...filters, ...(view.q ? { q: view.q } : {}), ...(project ? { projectId: project.id } : {}) }), customFields };
}

/** An address with the names of what it filters by. A field the page does not have is left out, as the page leaves it out. */
function named(view: ListView, { config, members, delegates }: ListGround, project: ViewProject | null): Omit<ShownList, 'count' | 'maySave'> {
    const offered = new Map(listFilters(config, members, delegates, project ? { projectId: project.id, teamId: project.teamId } : {}).map((f) => [f.key, f]));
    const fieldName = (id: string | null) => config.customFields.find((f) => f.id === id && !f.archived)?.name;
    const by = (value: string | undefined): ShownBy | null => {
        const id = fieldIdOfOrder(value);
        const field = fieldName(id);
        return value === undefined || (id !== null && field === undefined) ? null : { by: value, ...(field === undefined ? {} : { field }) };
    };
    const filters = Object.entries(view.filters).flatMap(([key, values]): ShownFilter[] => {
        const filter = offered.get(key);
        if (!filter && fieldIdOfFilterKey(key) !== null) return [];
        const choice = (value: string): ListChoice => filter?.options.find((o) => o.value === value) ?? { value, ...(isFixedWord(key, value) ? {} : { gone: true as const }) };
        return [{ key, ...(filter?.field ? { field: filter.field } : {}), values: values.map(choice) }];
    });
    return { filters, q: view.q ?? null, sort: by(view.sort), lanes: view.lanes === 'none' ? null : by(view.lanes), layout: view.layout ?? null };
}

const PEOPLE_KEYS = ['assigneeId', 'waitingOnId', 'reviewerId'];

/** The list an address names, in the reader's own terms: what it is filtered by, how much it holds, and whether they may save it. */
export async function describeShownList(ctx: RequestContext, address: string): Promise<ShownList> {
    await assertCanReadWorkItems(ctx);
    const view = readListAddress(address);
    if (!view) throw badRequest('This is not the address of a list of work items.', { reason: 'LIST_ADDRESS_INVALID' });
    const keys = Object.keys(view.filters);
    const ground = await groundOf(ctx, view.projectKey, { people: keys.some((k) => PEOPLE_KEYS.includes(k) || fieldIdOfFilterKey(k) !== null), agents: keys.includes('delegate') });
    const project = view.projectKey === undefined ? null : (ground.config.projects.find((p) => p.keyPrefix === view.projectKey) ?? null);
    if (view.projectKey !== undefined && !project) throw notFound('Project not found');
    const { savePersonal, saveShared } = savedViewAffordances(ctx);
    return { ...named(view, ground, project), count: await countWorkItems(ctx, queryOf(view, ground.config, project)), maySave: mayReadSavedViews(ctx) && (savePersonal || saveShared) };
}

/** Why a name is not clear, for the model to say or to ask about. */
const WHY: Readonly<Record<WhyUnclear, string>> = {
    UNKNOWN: 'Nothing with this name that the person can see. couldBe holds the nearest names there are.',
    SEVERAL: 'More than one has this name.',
    ONE_PROJECT: 'Only the page of one project can be filtered, sorted or grouped by this. Name that project too.',
    NO_FILTER: 'There is nothing of this kind to filter by.',
    PRESENCE_ONLY: 'This field is only filtered by any or none, for whether it has a value.',
    ONE_VALUE: 'This field is filtered by one value at a time.',
    NOT_BY_THIS: 'The list is not sorted or grouped by this field.',
};
/** The names asked about at once. */
const UNCLEAR_MAX = 5;

async function teller(): Promise<ListTeller> {
    return { list: await workspaceTranslator('en', 'modules.pm.workItems'), says: await workspaceTranslator('en', 'modules.pm.assistant.list') };
}

/** A choice for the model: its id, which the tool takes in place of a name, and what tells it apart. A member's address is not sent. */
function candidate({ value, name, number, key, of, away }: ListChoice) {
    const called = name || (number === undefined ? 'a member without a name' : cycleLabel({ name: null, number }));
    return { id: value, name: cut(called, NAME_MAX), ...(key === undefined ? {} : { key }), ...(of ? { of: cut(of, NAME_MAX) } : {}), ...(away ? { away } : {}) };
}

const asked = ({ filter, said, why, couldBe, more }: Unclear) => ({ filter, said: cut(said, NAME_MAX), why: WHY[why], ...(couldBe.length > 0 ? { couldBe: couldBe.map(candidate) } : {}), ...(more > 0 ? { andMore: more } : {}) });

/** One line of what was left out, as it is repeated to the person. */
const oneLine = (text: string): string => cut(text.replace(/[\s\p{C}]+/gu, ' ').trim(), LEFT_OUT_CHARS);

/** What the tool answers (`pm_show_list`): the list as code understood it, or what is not clear in the request. */
export async function showList(ctx: RequestContext, request: AskedList) {
    await assertCanReadWorkItems(ctx);
    const leftOut = [...new Set(request.leftOut.map(oneLine))].filter(Boolean).slice(0, LEFT_OUT_MAX);
    const reads = { people: [request.assignee, request.waitingOn, request.reviewer, request.fields].some((names) => names?.length), agents: !!request.agent?.length };
    let ground = await groundOf(ctx, undefined, reads);
    const page = projectPageOf(request, ground);
    // The page of one project has its fields as well.
    if (page) ground = { ...ground, config: await getPmWorkItemViewConfig(ctx, { projectKeyPrefix: page.keyPrefix }) };
    const read = readListRequest({ ...request, leftOut }, ground, page);

    if (read.kind === 'NOTHING') {
        return { shown: false as const, leftOut, why: 'No filter of the list says any of this, so no list is shown. Tell the person which parts those are.' };
    }
    if (read.kind === 'UNCLEAR') {
        const { unclear } = read;
        return {
            shown: false as const,
            unclear: unclear.slice(0, UNCLEAR_MAX).map(asked),
            ...(unclear.length > UNCLEAR_MAX ? { alsoUnclear: unclear.length - UNCLEAR_MAX } : {}),
            next: 'No list is shown yet. Ask the person which one they mean, then ask for the list again with that name or id. What cannot be filtered by goes into leftOut.',
        };
    }

    const { view, notes, project } = read;
    const query = queryOf(view, ground.config, project);
    const rows = await listWorkItems(ctx, { ...query, limit: SHOWN_ITEMS, ...(view.sort ? { order: view.sort } : {}) });
    const tell = await teller();
    const shown = named(view, ground, project);
    const short = { ...shown, filters: shown.filters.map((f) => ({ ...f, values: f.values.map((v) => (v.name ? { ...v, name: cut(v.name, NAME_MAX) } : { ...v, ...(v.email ? { name: 'a member without a name' } : {}) })) })) };
    return {
        shown: true as const,
        understood: listSentence(tell, short),
        leftOut,
        ...(notes.length > 0 ? { notes: notes.map((code) => ({ code, says: tell.says(`notes.${code}`) })) } : {}),
        count: rows.pageInfo.hasNextPage ? await countWorkItems(ctx, query) : rows.items.length,
        first: rows.items.map((i) => ({ id: i.id, key: i.key, title: cut(i.title, TITLE_MAX) })),
        page: listAddress(view),
        about: 'Below your answer the person sees what was understood, the filters, what was left out, how many work items there are, a link that opens the list, and a way to save it as a view.',
    };
}
