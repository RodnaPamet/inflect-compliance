/**
 * What an AI model is told of an intake request, and what is taken from its
 * answer (roadmap 7.2b), pure.
 *
 * THE MODEL CHOOSES FROM LISTS. The facts are the request's words and the
 * choices the person has in the dialog: their projects, the types, the labels,
 * the priorities. A claim names one choice and what in the request points to it,
 * so the most a request can bring about, whatever it says, is a wrong choice
 * from the workspace's own lists, which a person sees before anything is done.
 *
 * WHO SENT IT IS NOT TOLD: `withoutRequester` takes their name and every email
 * address out of the request's own words. A name that somebody else wrote there,
 * or one we do not know to be the sender's, stays: nothing here can tell it from
 * any other word.
 */
import { withoutHidden } from '@/lib/modules/question-message';
import type { ModuleClaim, ModuleFact, SentFact } from '@/lib/modules/question-types';
import { FACT_VALUE_CHARS } from '@/lib/modules/question-types';
import type { IntakeSuggestion, SuggestedPriority, SuggestionShown } from '@/lib/pm/intake/types';

import type { StoredAnswer } from './intake';

/** The parts of an answer: the fields of the dialog that it may fill. There is none for a person (ADR 0006). */
export const SUGGESTION_PARTS = ['PROJECT', 'TYPE', 'LABELS', 'PRIORITY'] as const;
export type SuggestionPart = (typeof SUGGESTION_PARTS)[number];

/** Labels in one answer. More would be the list again. */
export const LABELS_SUGGESTED = 5;

/**
 * The most choices of a kind that are sent. A workspace with more has the ones
 * nearest to the request sent (`choicesNear`); the person has all of them in the
 * dialog.
 */
export const CHOICES_SENT = { project: 80, type: 40, label: 120 } as const;

/** The priorities by the names the model reads. "None" is what an item has when nothing is said, so it is never suggested. */
const PRIORITY_NAMES: Readonly<Record<SuggestedPriority, string>> = { URGENT: 'Urgent', HIGH: 'High', MEDIUM: 'Medium', LOW: 'Low' };

/** A request, as much of it as is told. */
export interface RequestTold {
    title: string;
    text: string | null;
    formName: string | null;
    answers: readonly StoredAnswer[];
    /** The project it arrived in. */
    projectId: string;
}

export interface ProjectChoice {
    id: string;
    name: string;
    keyPrefix: string;
    teamId: string;
}

/** What the person may choose in the dialog, now. */
export interface Choices {
    projects: readonly ProjectChoice[];
    types: ReadonlyArray<{ id: string; name: string }>;
    labels: ReadonlyArray<{ id: string; name: string; teamId: string | null }>;
    teams: ReadonlyArray<{ id: string; name: string }>;
}

// ─── What is told ─────────────────────────────────────────────────────────

/** Bounded as an address is, so that a long run of letters is not read once from each of them. Its "@" may be the wide one, or a link's `%40`. */
const EMAIL_ADDRESS = /[\p{L}\p{N}._%+'-]{1,64}(?:[@\uFF20\uFE6B]|%40)[\p{L}\p{N}-]{1,63}(?:\.[\p{L}\p{N}-]{1,63}){0,8}/gu;
const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const standsAlone = (names: readonly string[], flags: string): RegExp => new RegExp(`(?<![\\p{L}\\p{N}])(?:${names.join('|')})(?![\\p{L}\\p{N}])`, flags);
const capitalized = (word: string): string => word.replace(/^\P{L}*\p{L}/u, (start) => start.toUpperCase());

/**
 * The text without the sender: their name, whole or by its parts, and every
 * email address. The whole name is found in any case and over any space or line
 * break. A part is matched with its capital, or all in capitals, because "Will"
 * and "May" are words too; of a name we hold all in one case, the parts are read
 * as if each began with a capital.
 */
export function withoutRequester(text: string, name: string | null): string {
    const bare = withoutHidden(text).replace(EMAIL_ADDRESS, '[address]');
    const whole = withoutHidden(name ?? '').replace(EMAIL_ADDRESS, ' ').trim();
    if (whole === '') return bare;
    const inOneCase = whole === whole.toLowerCase() || whole === whole.toUpperCase();
    const parts = whole.split(/[\s,.()"]+/).map((p) => (inOneCase ? capitalized(p.toLowerCase()) : p)).filter((p) => p.length >= 3 && /^\p{Lu}/u.test(p));
    const words = whole.split(/\s+/).map(escaped);
    const alone = [...new Set([whole, ...parts.flatMap((p) => [p, p.toUpperCase()])])].sort((a, b) => b.length - a.length).map(escaped);
    return (words.length > 1 ? bare.replace(standsAlone([words.join('\\s+')], 'giu'), '[name]') : bare).replace(standsAlone(alone, 'gu'), '[name]');
}

/** How far a piece reaches back where a sentence had to be parted, so that no few words are read only in halves. */
const OVERLAP_CHARS = 120;

/**
 * A text in pieces that each fit one fact: at the end of a paragraph, else of a
 * sentence, else between two words. Nothing is left out.
 */
export function inPieces(text: string, size: number = FACT_VALUE_CHARS): string[] {
    const pieces: string[] = [];
    let rest = text.trim();
    while (rest.length > size) {
        const head = rest.slice(0, size);
        const least = size / 2;
        const paragraph = head.lastIndexOf('\n');
        const sentence = Math.max(head.lastIndexOf('. '), head.lastIndexOf('! '), head.lastIndexOf('? ')) + 1;
        const space = head.lastIndexOf(' ');
        const whole = paragraph > least ? paragraph : sentence > least ? sentence : 0;
        const end = whole || (space > least ? space : size);
        pieces.push(head.slice(0, end).trim());
        if (whole) {
            rest = rest.slice(end).trim();
        } else {
            const back = head.lastIndexOf(' ', end - OVERLAP_CHARS);
            rest = rest.slice(back > least ? back : end).trim();
        }
    }
    return [...pieces, rest].filter((p) => p !== '');
}

function answerText(value: StoredAnswer['value']): string {
    if (Array.isArray(value)) return value.join(', ');
    return typeof value === 'boolean' ? (value ? 'yes' : 'no') : String(value);
}

/** The kinds of choice, by what a fact calls them. */
const PART_OF: Readonly<Record<string, SuggestionPart>> = { project: 'PROJECT', type: 'TYPE', label: 'LABELS', priority: 'PRIORITY' };

/**
 * The choices that are sent: all of them, or, in a large workspace, the ones
 * nearest to the request first. Its own project, its team's, then the others in
 * the order given; for the labels the workspace's own and its team's first, and
 * another team's only beside a project of that team, which is where it can be put.
 */
export function choicesNear(projectId: string, choices: Choices): Choices {
    const own = choices.projects.find((p) => p.id === projectId);
    const distance = (p: ProjectChoice) => (p.id === projectId ? 0 : p.teamId === own?.teamId ? 1 : 2);
    const projects = [...choices.projects].sort((a, b) => distance(a) - distance(b)).slice(0, CHOICES_SENT.project);
    const teamIds = new Set(projects.map((p) => p.teamId));
    const near = (teamId: string | null) => (teamId === null || teamId === own?.teamId ? 0 : 1);
    return {
        projects,
        types: choices.types.slice(0, CHOICES_SENT.type),
        labels: choices.labels.filter((l) => l.teamId === null || teamIds.has(l.teamId)).sort((a, b) => near(a.teamId) - near(b.teamId)).slice(0, CHOICES_SENT.label),
        teams: choices.teams,
    };
}

/** The facts of one question: the request, its words, its form's answers, then the choices, each a fact of its own. */
export function suggestionFacts(request: RequestTold, requesterName: string | null, choices: Choices): ModuleFact[] {
    const { projects, types, labels, teams } = choicesNear(request.projectId, choices);
    const team = new Map(teams.map((t) => [t.id, t.name]));
    const told = (text: string) => withoutRequester(text, requesterName);
    return [
        {
            ref: 'request',
            values: { title: told(request.title), form: request.formName, arrivedIn: projects.find((p) => p.id === request.projectId)?.keyPrefix ?? null },
        },
        ...inPieces(told(request.text ?? '')).map((requestText, i): ModuleFact => ({ ref: `text:${i + 1}`, values: { requestText } })),
        // A link says little of what is asked, and may open something.
        ...request.answers.filter((a) => a.kind !== 'URL').flatMap((a, i) =>
            inPieces(told(answerText(a.value))).map((filledIn, piece): ModuleFact => ({ ref: `answer:${i + 1}:${piece + 1}`, values: { formField: a.label, filledIn } }))),
        ...projects.map((p): ModuleFact => ({ ref: `project:${p.id}`, values: { choice: 'project', name: p.name, key: p.keyPrefix, team: team.get(p.teamId) ?? null } })),
        ...types.map((t): ModuleFact => ({ ref: `type:${t.id}`, values: { choice: 'type', name: t.name } })),
        ...labels.map((l): ModuleFact => ({ ref: `label:${l.id}`, values: { choice: 'label', name: l.name, team: l.teamId === null ? null : (team.get(l.teamId) ?? null) } })),
        ...Object.entries(PRIORITY_NAMES).map(([value, name]): ModuleFact => ({ ref: `priority:${value}`, values: { choice: 'priority', name } })),
    ];
}

/** Whether a fact is the request's own words, by its `ref`: what a person reads and nobody here wrote. */
export const isOfRequest = (ref: string): boolean => /^(?:request$|text:|answer:)/.test(ref);

// ─── What an answer may be ────────────────────────────────────────────────

/**
 * What only this question can tell is wrong with an answer. It reads the facts'
 * values, never their ids, because an evaluation has ids of its own.
 */
export function suggestionFaults(claims: readonly ModuleClaim[], facts: readonly SentFact[]): string[] {
    const byRef = new Map(facts.map((f) => [f.ref, f.values]));
    const faults: string[] = [];
    const chosen = claims.map((claim) => {
        const named = claim.facts.map((ref) => byRef.get(ref)).filter((v) => v !== undefined);
        const choices = named.filter((v) => v.choice !== undefined);
        if (choices.length !== 1 || PART_OF[choices[0]!.choice!] !== claim.part) faults.push(`a claim of ${claim.part} does not name exactly one such choice`);
        if (choices.length === named.length) faults.push(`a claim of ${claim.part} rests on nothing of the request`);
        return { part: claim.part, values: choices[0], fact: claim.facts.find((ref) => byRef.get(ref)?.choice !== undefined) };
    });
    const of = (part: SuggestionPart) => chosen.filter((c) => c.part === part);
    for (const part of ['PROJECT', 'TYPE', 'PRIORITY'] as const) if (of(part).length > 1) faults.push(`it chooses ${part} more than once`);
    if (new Set(of('LABELS').map((c) => c.fact)).size < of('LABELS').length) faults.push('it chooses the same label twice');
    if (of('LABELS').length > LABELS_SUGGESTED) faults.push(`it chooses more than ${LABELS_SUGGESTED} labels`);
    // A team's label can be put on that team's items alone.
    const arrivedIn = facts.find((f) => f.values.arrivedIn !== undefined)?.values.arrivedIn;
    const project = of('PROJECT')[0]?.values ?? facts.find((f) => f.values.choice === 'project' && f.values.key === arrivedIn)?.values;
    if (of('LABELS').some((c) => c.values?.team !== undefined && c.values.team !== project?.team)) faults.push('it chooses a label of another team than the project\'s');
    return faults;
}

// ─── What is taken from it ────────────────────────────────────────────────

const idIn = (kind: string, claim: ModuleClaim): string | null => claim.facts.find((ref) => ref.startsWith(`${kind}:`))?.slice(kind.length + 1) ?? null;

/**
 * The answer as the dialog takes it, held against what can be chosen NOW: a
 * model takes up to two minutes, and a label may be gone by then. What is gone,
 * or no longer fits the project, is left out and named by its field in `gone`.
 */
export function readSuggestion(claims: readonly ModuleClaim[], request: { projectId: string }, now: Choices): Omit<IntakeSuggestion, 'answerId' | 'model'> {
    const gone = new Set<IntakeSuggestion['gone'][number]>();
    const first = (part: SuggestionPart) => claims.find((c) => c.part === part);
    const pick = (part: 'PROJECT' | 'TYPE', kind: 'project' | 'type', live: ReadonlyArray<{ id: string }>) => {
        const claim = first(part);
        const id = claim ? idIn(kind, claim) : null;
        if (!claim || id === null) return null;
        if (live.some((l) => l.id === id)) return { id, why: claim.text };
        gone.add(kind);
        return null;
    };
    // In the dialog's order, which is the one `gone` is read out in.
    const project = pick('PROJECT', 'project', now.projects);
    const type = pick('TYPE', 'type', now.types);
    const teamId = now.projects.find((p) => p.id === (project?.id ?? request.projectId))?.teamId;
    const labels = claims.filter((c) => c.part === 'LABELS').flatMap((claim) => {
        const id = idIn('label', claim);
        const live = now.labels.find((l) => l.id === id);
        if (live && (live.teamId === null || live.teamId === teamId)) return [{ id: live.id, why: claim.text }];
        gone.add('labels');
        return [];
    });
    const urgency = first('PRIORITY');
    const priority = urgency ? (idIn('priority', urgency) as SuggestedPriority | null) : null;
    return {
        project,
        type,
        labels,
        priority: urgency && priority && priority in PRIORITY_NAMES ? { value: priority, why: urgency.text } : null,
        gone: [...gone],
    };
}

/** What a person accepted a request with, in the fields a suggestion may fill. The last two are absent where the type takes no such field. */
export interface AcceptedWith {
    projectId: string;
    typeId: string;
    labelIds?: readonly string[];
    priority?: string;
}

/**
 * What became of what was suggested: all of it kept, some of it, or none. A
 * field for which nothing was suggested says nothing of the suggestion, whatever
 * the person put there, and neither does one that the type hides.
 */
export function suggestionOutcome(shown: SuggestionShown, accepted: AcceptedWith): 'ACCEPTED' | 'EDITED' | 'REJECTED' {
    const fields: Array<'kept' | 'part' | 'dropped'> = [];
    if (shown.projectId) fields.push(shown.projectId === accepted.projectId ? 'kept' : 'dropped');
    if (shown.typeId) fields.push(shown.typeId === accepted.typeId ? 'kept' : 'dropped');
    if (shown.priority && accepted.priority !== undefined) fields.push(shown.priority === accepted.priority ? 'kept' : 'dropped');
    if (shown.labelIds.length > 0 && accepted.labelIds !== undefined) {
        const labels = new Set(accepted.labelIds);
        const kept = shown.labelIds.filter((id) => labels.has(id)).length;
        fields.push(kept === 0 ? 'dropped' : kept === shown.labelIds.length && kept === labels.size ? 'kept' : 'part');
    }
    if (fields.every((f) => f === 'dropped')) return 'REJECTED';
    return fields.every((f) => f === 'kept') ? 'ACCEPTED' : 'EDITED';
}
