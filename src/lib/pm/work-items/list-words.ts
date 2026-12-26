/**
 * What a list of work items holds, in one sentence that code writes (roadmap
 * 7.3): "Open, type Bug, assigned to Maria Petrova, due in the next 7 days, in
 * no cycle." The assistant's tool says it from the English catalogue, and the
 * card below the answer in the reader's language, so neither is a model's
 * account of what it asked for. Client-safe.
 */
import type { ListLayout } from './list-address';
import { choiceLabel, filterLabel, type ListChoice, type ListFilter, type ListWords } from './list-choices';

/** One filter of a list and the values it is set to. */
export interface ShownFilter extends Pick<ListFilter, 'key' | 'field'> {
    readonly values: readonly ListChoice[];
}

/** `by`: a named order or lane, or a custom field's `cf:<id>`, then with its `field`. */
export interface ShownBy {
    readonly by: string;
    readonly field?: string;
}

/** A list as an address names it, with the names the reader may see. */
export interface ShownList {
    readonly filters: readonly ShownFilter[];
    readonly q: string | null;
    readonly sort: ShownBy | null;
    readonly lanes: ShownBy | null;
    readonly layout: ListLayout | null;
    /** How many work items it holds now. */
    readonly count: number;
    /** The reader may save it as a view. */
    readonly maySave: boolean;
}

/** What a filter cannot do, that the list then does otherwise: `notes.<code>`. */
export const LIST_NOTES = ['WEEK', 'DUE_IS_OPEN', 'ARCHIVED', 'ORDER_IN_LIST'] as const;
export type ListNote = (typeof LIST_NOTES)[number];
export const isListNote = (value: unknown): value is ListNote => (LIST_NOTES as readonly unknown[]).includes(value);

export interface ListTeller {
    /** `modules.pm.workItems`: what the list calls its filters and values. */
    list: ListWords;
    /** `modules.pm.assistant.list`. */
    says: ListWords;
}

const OPEN = ['BACKLOG', 'UNSTARTED', 'STARTED'];
/** Values whose clause stands alone: "in no cycle", never "in the cycle No cycle". */
const ALONE: Readonly<Record<string, readonly string[]>> = {
    priority: ['NONE'],
    assigneeId: ['none'],
    waitingOnId: ['none'],
    delegate: ['any', 'none'],
    cycleId: ['current', 'none'],
    milestoneId: ['none'],
    due: ['overdue', 'next7d'],
};

/** What one value is called in the chips and the sentence: as the filter bar calls it, or that it is not to be had. */
export function shownValue({ list, says }: ListTeller, filter: Pick<ShownFilter, 'key'>, choice: ListChoice): string {
    return choice.gone ? says('gone') : choiceLabel(list, filter.key, choice);
}

function either({ says }: ListTeller, names: readonly string[]): string {
    return names.length < 2 ? (names[0] ?? '') : says('or', { list: names.slice(0, -1).join(', '), last: names.at(-1)! });
}

function clause(tell: ListTeller, filter: ShownFilter): string {
    const { says } = tell;
    const { key, field, values } = filter;
    const names = (of: readonly ListChoice[]) => either(tell, of.map((v) => shownValue(tell, filter, v)));
    if (field) return says('filter.field', { field: field.name, names: names(values) });
    if (key === 'stateCategory' && values.length === OPEN.length && OPEN.every((c) => values.some((v) => v.value === c))) return says('openWork');
    const alone = values.filter((v) => v.name === undefined && !v.gone && ALONE[key]?.includes(v.value));
    const records = values.filter((v) => !alone.includes(v));
    return either(tell, [...(records.length > 0 ? [says(`filter.${key}`, { names: names(records) })] : []), ...alone.map((v) => says(`alone.${key}.${v.value}`))]);
}

const lowerFirst = (text: string): string => text.charAt(0).toLocaleLowerCase() + text.slice(1);
const upperFirst = (text: string): string => text.charAt(0).toLocaleUpperCase() + text.slice(1);

/** The whole list in one sentence. */
export function listSentence(tell: ListTeller, shown: Omit<ShownList, 'count' | 'maySave'>): string {
    const { list, says } = tell;
    const { filters, q, sort, lanes, layout } = shown;
    const parts = filters.map((f) => clause(tell, f));
    if (q) parts.push(says('words', { words: q }));
    if (parts.length === 0) parts.push(says('all'));
    if (lanes) parts.push(says('lanes', { lanes: lowerFirst(lanes.field === undefined ? list(`lanes.${lanes.by}`) : list('lanes.field', { field: lanes.field })) }));
    else if (layout && (layout !== 'list' || !sort)) parts.push(says(`layout.${layout}`));
    if (sort) parts.push(sort.field === undefined ? says(`sort.${sort.by}`) : says('sort.field', { field: sort.field }));
    return `${upperFirst(parts.join(', '))}.`;
}

/** What the filters are called and set to, each a chip. */
export function listChips(tell: ListTeller, { filters, q }: Pick<ShownList, 'filters' | 'q'>): { key: string; label: string; field?: ShownFilter['field']; value: string }[] {
    return [
        ...filters.map((f) => ({ key: f.key, field: f.field, label: filterLabel(tell.list, f), value: either(tell, f.values.map((v) => shownValue(tell, f, v))) })),
        ...(q ? [{ key: 'q', label: tell.says('search'), value: q }] : []),
    ];
}
