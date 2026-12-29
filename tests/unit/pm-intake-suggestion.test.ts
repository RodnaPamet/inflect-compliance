/**
 * What an AI model is told of a request, what its answer may be and what is
 * taken from it (Islestone module 7.2b), without a database and without a model.
 */
import {
    CHOICES_SENT,
    choicesNear,
    inPieces,
    isOfRequest,
    readSuggestion,
    suggestionFacts,
    suggestionFaults,
    suggestionOutcome,
    withoutRequester,
    type Choices,
} from '@/app-layer/domain/pm/intake-suggestion';
import { factsAtFault, modelQuestionMessage } from '@/components/pm/questions/refusal';
import { factsToSend } from '@/lib/modules/question-message';
import type { ModuleClaim } from '@/lib/modules/question-types';
import { REQUEST_TRIAGE } from '@/lib/modules/pm/questions/request-triage';
import { shownInDialog, suggestsSomething } from '@/lib/pm/intake/suggestion';
import type { IntakeSuggestion } from '@/lib/pm/intake/types';
import { readRepoFile } from '../helpers/module-boundaries';
import en from '../../messages/en.json';
import bg from '../../messages/bg.json';

const CHOICES: Choices = {
    teams: [{ id: 't1', name: 'Engineering' }, { id: 't2', name: 'Marketing' }],
    projects: [{ id: 'p2', name: 'Website', keyPrefix: 'WEB', teamId: 't2' }, { id: 'p1', name: 'Portal', keyPrefix: 'PLT', teamId: 't1' }],
    types: [{ id: 'bug', name: 'Bug' }, { id: 'task', name: 'Task' }],
    labels: [{ id: 'web', name: 'texts', teamId: 't2' }, { id: 'any', name: 'invoices', teamId: null }, { id: 'eng', name: 'sign-in', teamId: 't1' }],
};
const REQUEST = { title: 'Cannot sign in', text: 'Nobody can.', formName: 'Help', answers: [], projectId: 'p1' };

describe('what is told', () => {
    it('is the request, its words and answers, then every choice, each under an id that says what it is', () => {
        const facts = suggestionFacts(
            {
                ...REQUEST,
                answers: [
                    { fieldId: 'a', label: 'Browsers', kind: 'MULTI_SELECT', customFieldId: null, value: ['Firefox', 'Safari'] },
                    { fieldId: 'b', label: 'Where?', kind: 'URL', customFieldId: null, value: 'https://example.com/secret-place' },
                    { fieldId: 'c', label: 'Every day?', kind: 'CHECKBOX', customFieldId: null, value: false },
                    { fieldId: 'd', label: 'How many?', kind: 'NUMBER', customFieldId: null, value: 40 },
                ],
            },
            null,
            CHOICES,
        );
        expect(facts.filter((f) => isOfRequest(f.ref))).toEqual([
            { ref: 'request', values: { title: 'Cannot sign in', form: 'Help', arrivedIn: 'PLT' } },
            { ref: 'text:1', values: { requestText: 'Nobody can.' } },
            { ref: 'answer:1:1', values: { formField: 'Browsers', filledIn: 'Firefox, Safari' } },
            { ref: 'answer:2:1', values: { formField: 'Every day?', filledIn: 'no' } },
            { ref: 'answer:3:1', values: { formField: 'How many?', filledIn: '40' } },
        ]);
        // Its own project first, and its team's labels before another's.
        expect(facts.filter((f) => !isOfRequest(f.ref))).toEqual([
            { ref: 'project:p1', values: { choice: 'project', name: 'Portal', key: 'PLT', team: 'Engineering' } },
            { ref: 'project:p2', values: { choice: 'project', name: 'Website', key: 'WEB', team: 'Marketing' } },
            { ref: 'type:bug', values: { choice: 'type', name: 'Bug' } },
            { ref: 'type:task', values: { choice: 'type', name: 'Task' } },
            { ref: 'label:any', values: { choice: 'label', name: 'invoices', team: null } },
            { ref: 'label:eng', values: { choice: 'label', name: 'sign-in', team: 'Engineering' } },
            { ref: 'label:web', values: { choice: 'label', name: 'texts', team: 'Marketing' } },
            ...[['URGENT', 'Urgent'], ['HIGH', 'High'], ['MEDIUM', 'Medium'], ['LOW', 'Low']].map(([v, name]) => ({ ref: `priority:${v}`, values: { choice: 'priority', name } })),
        ]);
    });

    it('is told without the sender: their name, by its parts too, and every address', () => {
        const text = 'Hello, I am Maria Petrova (maria.petrova+work@example.co.uk, ivan@пример.бг). Call Petrova or Maria. Mariana and maria stay.';
        expect(withoutRequester(text, 'Maria Petrova')).toBe('Hello, I am [name] ([address], [address]). Call [name] or [name]. Mariana and maria stay.');
        expect(withoutRequester('Поздрави,\nКремена Дончева', 'Кремена Дончева')).toBe('Поздрави,\n[name]');
        // "Will" is a word as well: only as it is written, and never a part of one or two letters.
        expect(withoutRequester('It will rain. Will Li asked. Li said so.', 'Will Li')).toBe('It will rain. [name] asked. Li said so.');
        // What stands in a name is text, never a pattern.
        expect(withoutRequester('a.c and (abc', 'a.c')).toBe('[name] and (abc');
        expect(withoutRequester('a (b', '(b')).toBe('a [name]');
        for (const nobody of [null, '', '  ', 'x@example.com']) expect(withoutRequester('Maria wrote', nobody)).toBe('Maria wrote');
        const [request, words, answer] = suggestionFacts(
            { ...REQUEST, title: 'Maria needs help', text: 'Maria', answers: [{ fieldId: 'a', label: 'Who?', kind: 'SHORT_TEXT', customFieldId: null, value: 'Maria, maria@example.com' }] },
            'Maria',
            CHOICES,
        );
        expect([request!.values.title, words!.values.requestText, answer!.values.filledIn]).toEqual(['[name] needs help', '[name]', '[name], [address]']);
    });

    // The door takes the hidden characters out of what it sends, so a name or an address they part is whole again there.
    it.each([
        ['an address parted by a hidden character', 'Write to maria\u200b@example.com, maria@\u00adexample.com', null, 'Write to [address], [address]'],
        ['an address with a wide "@", and one in a link', 'maria\uff20example.com https://example.org/?to=maria%40example.com', null, '[address] https://example.org/?to=[address]'],
        ['a name parted by a hidden character', 'Regards, Pet\u00adrova', 'Maria Petrova', 'Regards, [name]'],
        ['a short name over a line, and over a space that does not break', 'I am Li\nWu. Li\u00a0Wu', 'Li  Wu', 'I am [name]. [name]'],
        ['a name in capitals', 'MARIA PETROVA, or PETROVA', 'Maria Petrova', '[name], or [name]'],
        ['a name we hold in small letters', 'Maria Petrova, or Petrova', 'maria petrova', '[name], or [name]'],
        ['a name we hold in capitals', 'Maria Petrova, or Petrova', 'MARIA PETROVA', '[name], or [name]'],
    ])('and as it is sent: %s', (_which, text, name, sent) => {
        const words = factsToSend(suggestionFacts({ ...REQUEST, text }, name, CHOICES)).find((f) => f.ref === 'text:1');
        expect(words!.values.requestText).toBe(sent);
    });

    it('goes in pieces that each fit a fact, parted where a reader would, and nothing is left out', () => {
        expect(inPieces('')).toEqual([]);
        expect(inPieces('short')).toEqual(['short']);
        const paragraph = `${'word '.repeat(150).trim()}.`;
        expect(inPieces(`${paragraph}\n\n${paragraph}`)).toEqual([paragraph, paragraph]);
        expect(inPieces(`${paragraph} ${paragraph}`)).toEqual([paragraph, paragraph]);
        // A sentence that had to be parted is read whole somewhere: the next piece reaches back.
        const words = Array.from({ length: 700 }, (_, i) => `w${i}`);
        const pieces = inPieces(words.join(' '));
        for (const p of pieces) expect(p.length).toBeLessThanOrEqual(1000);
        for (let i = 0; i + 10 <= words.length; i++) {
            const run = words.slice(i, i + 10).join(' ');
            expect(pieces.some((p) => p.includes(run))).toBe(true);
        }
        const unbroken = inPieces('x'.repeat(2500));
        expect(unbroken.map((p) => p.length)).toEqual([1000, 1000, 500]);
        // The longest a request may be.
        expect(inPieces('слово '.repeat(1667)).length).toBeLessThanOrEqual(12);
    });

    it('in a large workspace has the choices nearest to the request, within what one question takes', () => {
        const teams = Array.from({ length: 50 }, (_, i) => ({ id: `t${i}`, name: `Team ${i}` }));
        const projects = Array.from({ length: 200 }, (_, i) => ({ id: `p${i}`, name: `Project ${i}`, keyPrefix: `P${i}`, teamId: `t${i % 50}` }));
        const labels = Array.from({ length: 500 }, (_, i) => ({ id: `l${i}`, name: `Label ${i}`, teamId: i % 5 === 0 ? null : `t${i % 50}` }));
        const types = Array.from({ length: 60 }, (_, i) => ({ id: `y${i}`, name: `Type ${i}` }));
        const near = choicesNear('p199', { teams, projects, labels, types });
        expect(near.projects).toHaveLength(CHOICES_SENT.project);
        expect(near.projects.slice(0, 4).map((p) => p.id)).toEqual(['p199', 'p49', 'p99', 'p149']);
        expect(near.labels).toHaveLength(CHOICES_SENT.label);
        expect(near.labels.slice(0, 100).every((l) => l.teamId === null || l.teamId === 't49')).toBe(true);
        const listed = new Set(near.projects.map((p) => p.teamId));
        expect(near.labels.every((l) => l.teamId === null || listed.has(l.teamId))).toBe(true);
        const facts = suggestionFacts({ ...REQUEST, projectId: 'p199', text: 'слово '.repeat(1667) }, null, { teams, projects, labels, types });
        expect(facts.length).toBeLessThanOrEqual(REQUEST_TRIAGE.limits.facts);
    });

    it('names no project it arrived in when that one can no longer be chosen', () => {
        expect(suggestionFacts({ ...REQUEST, projectId: 'gone' }, null, CHOICES)[0]!.values).toEqual({ title: 'Cannot sign in', form: 'Help', arrivedIn: null });
    });
});

const claim = (part: string, ...facts: string[]): ModuleClaim => ({ part, text: `Why ${facts.at(-1)}.`, facts });

describe('what an answer may be', () => {
    const facts = factsToSend(suggestionFacts(REQUEST, null, CHOICES));
    const faults = (...claims: ModuleClaim[]) => suggestionFaults(claims, facts);

    it.each<[string, ModuleClaim[]]>([
        ['one of each, and a label of the project’s team', [claim('PROJECT', 'request', 'project:p1'), claim('TYPE', 'text:1', 'type:bug'), claim('LABELS', 'request', 'label:eng'), claim('LABELS', 'request', 'label:any'), claim('PRIORITY', 'text:1', 'priority:HIGH')]],
        ['a label of another team beside a project of that team', [claim('LABELS', 'request', 'label:web'), claim('PROJECT', 'request', 'project:p2')]],
        ['nothing', []],
    ])('%s', (_what, claims) => {
        expect(faults(...claims)).toEqual([]);
    });

    it.each<[string, ModuleClaim[], string]>([
        ['a claim that chooses nothing', [claim('TYPE', 'request')], 'a claim of TYPE does not name exactly one such choice'],
        ['a claim that chooses two', [claim('TYPE', 'request', 'type:bug', 'type:task')], 'a claim of TYPE does not name exactly one such choice'],
        ['a type in the place of a label', [claim('LABELS', 'request', 'type:bug')], 'a claim of LABELS does not name exactly one such choice'],
        ['a choice that rests on nothing of the request', [claim('TYPE', 'type:bug')], 'a claim of TYPE rests on nothing of the request'],
        ['two types', [claim('TYPE', 'request', 'type:bug'), claim('TYPE', 'request', 'type:task')], 'it chooses TYPE more than once'],
        ['a label twice', [claim('LABELS', 'request', 'label:any'), claim('LABELS', 'text:1', 'label:any')], 'it chooses the same label twice'],
        ['a label of another team', [claim('LABELS', 'request', 'label:web')], 'it chooses a label of another team than the project\'s'],
        ['a label of the team it arrived in, beside another team’s project', [claim('PROJECT', 'request', 'project:p2'), claim('LABELS', 'request', 'label:eng')], 'it chooses a label of another team than the project\'s'],
    ])('and not %s', (_what, claims, says) => {
        expect(faults(...claims)).toEqual([says]);
    });

    it('no more labels than a person would look through', () => {
        const many = { ...CHOICES, labels: Array.from({ length: 6 }, (_, i) => ({ id: `l${i}`, name: `Label ${i}`, teamId: null })) };
        const claims = many.labels.map((l) => claim('LABELS', 'request', `label:${l.id}`));
        expect(suggestionFaults(claims, factsToSend(suggestionFacts(REQUEST, null, many)))).toEqual(['it chooses more than 5 labels']);
    });
});

describe('what is taken from it', () => {
    const all = [claim('PROJECT', 'request', 'project:p2'), claim('TYPE', 'text:1', 'type:bug'), claim('LABELS', 'request', 'label:web'), claim('LABELS', 'request', 'label:any'), claim('PRIORITY', 'text:1', 'priority:HIGH')];
    const read = (now: Partial<Choices> = {}) => readSuggestion(all, { projectId: 'p1' }, { ...CHOICES, ...now });

    it('is each choice by its id, with why', () => {
        expect(read()).toEqual({
            project: { id: 'p2', why: 'Why project:p2.' },
            type: { id: 'bug', why: 'Why type:bug.' },
            labels: [{ id: 'web', why: 'Why label:web.' }, { id: 'any', why: 'Why label:any.' }],
            priority: { value: 'HIGH', why: 'Why priority:HIGH.' },
            gone: [],
        });
        expect(readSuggestion([], { projectId: 'p1' }, CHOICES)).toEqual({ project: null, type: null, labels: [], priority: null, gone: [] });
    });

    it('leaves out what is gone meanwhile, and what no longer fits with it, and says of which field', () => {
        expect(read({ types: [], labels: CHOICES.labels.filter((l) => l.id !== 'any') })).toMatchObject({ type: null, labels: [{ id: 'web' }], gone: ['type', 'labels'] });
        // Without its project, that team's label has no place on an item of the one it arrived in.
        expect(read({ projects: CHOICES.projects.filter((p) => p.id !== 'p2') })).toMatchObject({ project: null, labels: [{ id: 'any' }], gone: ['project', 'labels'] });
    });

    it('is held once more against the lists of a page that was opened earlier', () => {
        const suggestion: IntakeSuggestion = { answerId: 'a', model: 'm', ...read() };
        const lists = { projects: CHOICES.projects, types: CHOICES.types, labels: CHOICES.labels };
        expect(shownInDialog(suggestion, 'p1', lists)).toEqual({ shown: { projectId: 'p2', typeId: 'bug', labelIds: ['web', 'any'], priority: 'HIGH' }, gone: [] });
        expect(shownInDialog(suggestion, 'p1', { ...lists, projects: [{ id: 'p2', teamId: 't2', archived: true }, { id: 'p1', teamId: 't1' }], types: [] })).toEqual({
            shown: { projectId: null, typeId: null, labelIds: ['any'], priority: 'HIGH' },
            gone: ['project', 'type', 'labels'],
        });
        expect(shownInDialog({ ...suggestion, gone: ['labels'], labels: [], project: null, priority: null }, 'p1', lists)).toEqual({ shown: { projectId: null, typeId: 'bug', labelIds: [], priority: null }, gone: ['labels'] });
        expect(suggestsSomething(suggestion)).toBe(true);
        expect(suggestsSomething({ ...suggestion, project: null, type: null, labels: [], priority: null })).toBe(false);
    });
});

describe('what became of it', () => {
    const shown = { projectId: 'p2', typeId: 'bug', labelIds: ['web', 'any'], priority: 'HIGH' as const };
    const same = { projectId: 'p2', typeId: 'bug', labelIds: ['any', 'web'], priority: 'HIGH' };

    it.each<[string, Parameters<typeof suggestionOutcome>, 'ACCEPTED' | 'EDITED' | 'REJECTED']>([
        ['all of it', [shown, same], 'ACCEPTED'],
        ['another priority', [shown, { ...same, priority: 'LOW' }], 'EDITED'],
        ['a label more', [shown, { ...same, labelIds: ['web', 'any', 'eng'] }], 'EDITED'],
        ['a label less', [shown, { ...same, labelIds: ['web'] }], 'EDITED'],
        ['nothing of it', [shown, { projectId: 'p1', typeId: 'task', labelIds: [], priority: 'NONE' }], 'REJECTED'],
        ['a type that takes neither labels nor a priority', [shown, { projectId: 'p2', typeId: 'bug' }], 'ACCEPTED'],
        ['the one field it filled, and others the person filled', [{ projectId: null, typeId: 'bug', labelIds: [], priority: null }, same], 'ACCEPTED'],
        ['nothing, because all of it was gone', [{ projectId: null, typeId: null, labelIds: [], priority: null }, same], 'REJECTED'],
    ])('%s', (_what, [was, is], outcome) => {
        expect(suggestionOutcome(was, is)).toBe(outcome);
    });
});

describe('the sentences for a refusal', () => {
    /** Every code the door, its gate and its limiter can answer with, read from their sources. */
    const REASONS = ['src/app-layer/usecases/module-answers.ts', 'src/app-layer/ai/risk-assessment/feature-gate.ts', 'src/app-layer/ai/risk-assessment/rate-limiter.ts', 'src/lib/server/assistant-access.server.ts'].flatMap((file) =>
        [...readRepoFile(file).matchAll(/'(AI_[A-Z_]+|(?<=reason: ')[A-Z_]+)'/g)].map((m) => m[1]!),
    );

    it('has one for every code, in both languages', () => {
        expect(REASONS.length).toBeGreaterThan(20);
        for (const reason of new Set(REASONS)) {
            const key = modelQuestionMessage(reason);
            expect([reason, key]).toEqual([reason, expect.any(String)]);
            for (const catalogue of [en, bg]) expect(catalogue.modules.pm.modelQuestion[key!]).toEqual(expect.any(String));
        }
    });

    it('and none for a refusal that is not the door’s', () => {
        for (const other of [undefined, 'ALREADY_DECIDED', 'constructor']) expect(modelQuestionMessage(other)).toBeNull();
        expect(factsAtFault({ facts: ['label:1', 7] })).toEqual(['label:1']);
        for (const none of [null, undefined, {}, { facts: 'label:1' }]) expect(factsAtFault(none)).toEqual([]);
    });
});
