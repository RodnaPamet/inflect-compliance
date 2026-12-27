/**
 * What a model is told of a status report, what its answer is held to, and the
 * texts it becomes (Islestone module 7.4d). Pure: the question
 * (`src/lib/modules/pm/questions/status-report.ts`) runs it for the door and for
 * the evaluation, which has neither a database nor a clock.
 *
 * - **The facts are the report's own figures**, as its reader sees them, never a new
 *   reading of the project: the text stands over those figures and is filed with
 *   them. They were cut to what every reader of the report may know when they were
 *   stored (8.4b), so no text can carry an item of another project that only the
 *   person who asks sees.
 * - **What is sent**: the project's key and name, the period, how many items each
 *   list has, and for at most {@link NAMED} items a list their key, title and dates.
 *   Nobody is in the figures, and what people wrote in the report is not sent.
 * - **A figure nobody knows is not a fact.** A list that was read too late, a risk
 *   there was too little to judge by: left out, so nothing can be said of it.
 * - **The check** says only what is surely right. What is late or stuck has to be
 *   said, whatever the model makes of it; a sentence under a heading rests on that
 *   heading's facts; and nothing is called on track or promised, because no fact
 *   compares the project with a plan or knows the future.
 */
import type { FactValue, ModuleClaim, ModuleFact, SentFact } from '@/lib/modules/question-types';
import { STATUS_REPORT_DRAFTED_SECTIONS, STATUS_REPORT_TEXT_MAX, type StatusReportData, type StatusReportDraftedText, type StatusReportSectionKey } from '@/lib/pm/status/report-types';
import type { StatusItem, StatusList } from '@/lib/pm/status/types';

export type ReportToDraft = Pick<StatusReportData, 'sections' | 'facts'>;
type Drafted = (typeof STATUS_REPORT_DRAFTED_SECTIONS)[number];
type Values = Record<string, FactValue>;

/** The most items named of each list: a text of a few sentences names fewer. */
export const NAMED = 10;

/** The fact about the report itself. */
const REPORT = 'REPORT';

const HOW = {
    CREATED: 'created in the project',
    IMPORTED: 'brought by an import',
    MOVED_IN: 'moved in from another project',
    BACK: 'taken up again',
    MOVED: 'moved to another project',
    CANCELLED: 'cancelled',
} as const;

/** What a risk is called, on its own fact and on those of its items. */
const RISK = {
    long: 'items started longer ago than the team usually needs',
    critical: 'items that hold up others on the critical path',
    growth: 'more work came in than was finished',
} as const;

/** The headings of a report that a model drafts. */
export const partsToDraft = ({ sections }: Pick<ReportToDraft, 'sections'>): Drafted[] => STATUS_REPORT_DRAFTED_SECTIONS.filter((part) => sections.some((s) => s.key === part));

/** `null` for none, which is not sent: a count that says nothing. */
const some = (count: number): number | null => count || null;
const named = (i: StatusItem) => `${i.key} ${i.title}`;
/** Up to three items beside another, each in a value of its own. */
const beside = (name: string, items: readonly StatusItem[]): Values => Object.fromEntries(items.map((i, n) => [`${name}${n + 1}`, named(i)]));

/** A list as facts: what is said of all of it, then its first items. */
function listFacts<T extends StatusItem>(ref: string, about: Values, list: Pick<StatusList<T>, 'items' | 'total'>, head: Values, of: (item: T) => Values): ModuleFact[] {
    const shown = list.items.slice(0, NAMED);
    return [
        { ref, values: { ...about, ...head, notNamed: some(list.total - shown.length) } },
        ...shown.map((i) => ({ ref: `${ref}:${i.workItemId}`, values: { ...about, key: i.key, title: i.title, ...of(i) } })),
    ];
}

/** The facts a model is given of a report, or none where the report has nothing it could write from. */
export function questionFactsOf({ sections, facts }: ReportToDraft): ModuleFact[] {
    const parts = partsToDraft({ sections });
    if (parts.length === 0) return [];
    const { period, project } = facts;
    const span = { from: period.from, until: period.to < period.asOf ? period.to : period.asOf };
    const now = { asOf: period.asOf };
    // Of a list the report has no section for, its figures give the total to a summary.
    const figures = parts.includes('SUMMARY') ? facts.figures : undefined;
    const total = (part: Drafted, name: string, count: number | null | undefined, more: Values): ModuleFact[] =>
        typeof count === 'number' ? [{ ref: part, values: { part, ...more, [name]: count } }] : [];
    const mustSay = (yes: boolean) => ({ mustSay: yes || null });

    const { done, added, left, slipped, blocked, risks } = facts;
    const about: ModuleFact[] = [
        ...(typeof figures?.openNow === 'number' ? [{ ref: 'OPEN', values: { ...now, openItems: figures.openNow } }] : []),
        ...(done ? listFacts('DONE', { part: 'DONE' }, done, { ...span, itemsFinished: done.total }, (i) => ({ finishedOn: i.on })) : total('DONE', 'itemsFinished', figures?.done, span)),
        ...(added
            ? listFacts(
                  'ADDED',
                  { part: 'ADDED' },
                  added,
                  { ...span, itemsAdded: added.total, created: some(added.byHow.CREATED), imported: some(added.byHow.IMPORTED), movedIn: some(added.byHow.MOVED_IN), takenUpAgain: some(added.byHow.BACK) },
                  (i) => ({ addedOn: i.on, how: HOW[i.how] }),
              )
            : total('ADDED', 'itemsAdded', figures?.added, span)),
        ...(left
            ? listFacts(
                  'LEFT',
                  { part: 'LEFT' },
                  left,
                  { ...span, itemsThatLeft: left.total, movedAway: some(left.byHow.MOVED), cancelled: some(left.byHow.CANCELLED), deleted: some(left.byHow.DELETED) },
                  (i) => ({ leftOn: i.on, how: HOW[i.how] }),
              )
            : total('LEFT', 'itemsThatLeft', figures?.left, span)),
    ];

    if (!slipped) about.push(...total('SLIPPED', 'dueDatesMovedLater', figures?.slipped, { ...span, ...mustSay((figures?.slipped ?? 0) > 0) }));
    else if (slipped.record.covers !== 'NONE') {
        const items = [
            ...slipped.items.slice(0, NAMED).map((i) => ({ ...i, says: { dueBefore: i.from, dueAfter: i.to, workingDaysLater: some(i.workingDays) } })),
            ...slipped.undated.items.slice(0, NAMED).map((i) => ({ ...i, says: { dueBefore: i.from, dueAfter: 'no due date' } })),
        ];
        about.push(
            {
                ref: 'SLIPPED',
                values: {
                    part: 'SLIPPED',
                    ...span,
                    dueDatesMovedLater: slipped.total,
                    dueDatesTakenAway: some(slipped.undated.total),
                    dueDatesMovedEarlier: some(slipped.earlier),
                    changesKnownSince: slipped.record.covers === 'PART' ? slipped.record.since : null,
                    notNamed: some(slipped.total + slipped.undated.total - items.length),
                    ...mustSay(slipped.total + slipped.undated.total > 0),
                },
            },
            ...items.map((i) => ({ ref: `SLIPPED:${i.workItemId}`, values: { part: 'SLIPPED', key: i.key, title: i.title, ...i.says } })),
        );
    }

    if (blocked) {
        about.push(
            ...listFacts('BLOCKED', { part: 'BLOCKED' }, blocked, { ...now, blockedItems: blocked.total, ...mustSay(blocked.total > 0) }, (i) => ({
                due: i.dueDate,
                ...beside('waitsFor', i.blockers),
                waitsForMore: some(i.moreBlockers),
                waitsForInOtherProjects: some(i.hiddenBlockers),
            })),
        );
    } else if (blocked === undefined) about.push(...total('BLOCKED', 'blockedItems', figures?.blocked, { ...now, ...mustSay((figures?.blocked ?? 0) > 0) }));

    if (risks) {
        const { longStarted: long, criticalBlockers: critical, scopeGrowth: growth } = risks;
        const risk = (raised: boolean) => ({ found: raised, ...mustSay(raised) });
        const known: ModuleFact[] = [];
        if (long && (long.raised || long.limit !== null)) {
            known.push(
                ...listFacts('RISKS:LONG', { part: 'RISKS', risk: RISK.long }, long.items, { ...now, ...risk(long.raised), items: some(long.items.total), usualWorkingDays: long.limit }, (i) => ({ startedOn: i.startedOn, workingDaysSinceStart: i.age })),
            );
        }
        if (critical && (critical.raised || critical.schedule === 'KNOWN')) {
            known.push(
                ...listFacts('RISKS:CRITICAL', { part: 'RISKS', risk: RISK.critical }, critical.items, { ...now, ...risk(critical.raised), items: some(critical.items.total) }, (i) => ({
                    workingDaysLate: some(i.lateDays),
                    ...beside('holdsUp', i.holdsUp),
                    holdsUpMore: some(i.moreHeldUp),
                })),
            );
        }
        known.push({ ref: 'RISKS:GROWTH', values: { part: 'RISKS', risk: RISK.growth, ...span, ...risk(growth.raised), itemsAdded: growth.added, itemsFinished: growth.done, itemsThatLeft: some(growth.left) } });
        // The total, as each list above has one: "three risks were looked for" is a number no other fact holds.
        const looked = known.filter((f) => f.values.found !== undefined);
        about.push({ ref: 'RISKS', values: { part: 'RISKS', risksLookedFor: looked.length, risksFound: looked.filter((f) => f.values.found).length } }, ...known);
    }

    if (about.length === 0) return [];
    return [{ ref: REPORT, values: { project: project.name, projectKey: project.key, ...span, figuresReadOn: period.asOf, partsToWrite: parts.join(', ') } }, ...about];
}

/**
 * Whose titles stand in these facts, as a person knows them: the items' keys, those
 * named beside one too, and the project's key for the fact about the report. Never a text
 * that was at fault: it may be the secret the refusal is about.
 */
export function namesBehind(facts: readonly ModuleFact[], refs: readonly string[]): string[] {
    const keyIn = (value: FactValue) => String(value).split(' ', 1)[0]!;
    const names = facts.filter((f) => refs.includes(f.ref)).flatMap(({ ref, values }) => {
        if (ref === REPORT) return [String(values.projectKey)];
        const others = Object.entries(values).flatMap(([name, value]) => (/^(?:waitsFor|holdsUp)\d$/.test(name) ? [keyIn(value!)] : []));
        return [...(values.key ? [String(values.key)] : []), ...others];
    });
    return [...new Set(names)];
}

// ─── The check ────────────────────────────────────────────────────────────

const START = '(?<![\\p{L}\\p{N}])';
const END = '(?![\\p{L}\\p{N}])';
/** Words that judge the project against a plan, or say what comes. A name that holds one stands in the fact. */
const NOT_KNOWN: readonly RegExp[] = [
    new RegExp(`${START}(?:on track|on schedule|ahead of schedule|on time|as planned|according to plan|по план(?:а)?|по график(?:а)?|според плана|навреме|в срок(?!\\s+(?:до|от)${END}))${END}`, 'giu'),
    // Lower case alone: Will is a name.
    new RegExp(`${START}(?:will|going to|expected to|likely to)${END}`, 'gu'),
    new RegExp(`${START}(?:ще|очаква се|очакват се)${END}`, 'giu'),
];

/** Facts of one list share it: a list's total and the items it names. */
const listOf = ({ values }: SentFact) => `${values.part}|${values.risk ?? ''}`;

/** What is wrong with an answer to these facts. The sentences are for whoever reads an evaluation's log. */
export function reportTextFaults(claims: readonly ModuleClaim[], facts: readonly SentFact[]): string[] {
    const byRef = new Map(facts.map((f) => [f.ref, f]));
    const restsOn = (claim: ModuleClaim) => claim.facts.flatMap((ref) => byRef.get(ref) ?? []);
    const wanted = new Set(facts.find((f) => f.values.partsToWrite)?.values.partsToWrite?.split(', '));
    // A part this report does not have is dropped with whatever it says.
    const kept = claims.filter((c) => wanted.has(c.part));
    const said = new Set(kept.flatMap((c) => c.facts));
    const faults: string[] = [];

    for (const head of facts.filter((f) => f.values.mustSay)) {
        const items = facts.filter((f) => f !== head && listOf(f) === listOf(head));
        const eachItem = !head.values.notNamed && items.length > 0 && items.every((f) => said.has(f.ref));
        if (!said.has(head.ref) && !eachItem) faults.push(`it does not say what has to be said of ${head.values.part}${head.values.risk ? ` (${head.values.risk})` : ''}`);
    }
    kept.forEach((claim, i) => {
        const rests = restsOn(claim);
        if (claim.part !== 'SUMMARY' && !rests.some((f) => f.values.part === claim.part)) faults.push(`a sentence of ${claim.part} rests on no fact of that part (${i + 1})`);
        const given = rests.flatMap((f) => Object.values(f.values)).join('\n').toLowerCase();
        const words = NOT_KNOWN.flatMap((re) => claim.text.match(re) ?? []);
        for (const word of words) if (!given.includes(word.toLowerCase())) faults.push(`it says "${word}", which no fact says`);
    });
    for (const { key, text } of textsFrom(kept, STATUS_REPORT_DRAFTED_SECTIONS)) if (text.length > STATUS_REPORT_TEXT_MAX) faults.push(`${key} is longer than a section holds`);
    return faults;
}

// ─── The texts ────────────────────────────────────────────────────────────

/** The answer as the report's sections hold it: a summary is a paragraph, another part has a line for each claim. */
export function textsFrom(claims: readonly Pick<ModuleClaim, 'part' | 'text'>[], parts: readonly StatusReportSectionKey[]): StatusReportDraftedText[] {
    return parts.flatMap((key) => {
        const own = claims.filter((c) => c.part === key).map((c) => c.text);
        return own.length > 0 ? [{ key, text: own.join(key === 'SUMMARY' ? ' ' : '\n') }] : [];
    });
}
