/**
 * The drafted text of a status report without a database (Islestone module 7.4d):
 * what a model is told of a report, the mark a drafted text is stored with and what it
 * says when the report is filed, what a draft does to the fields of the page, and that
 * every refusal of the door has a sentence.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import { answersIn, draftedSections, emptyContent, reportFactsOf, sectionsOf, withItemsUnnamed, withTexts, type DraftMark } from '@/app-layer/domain/pm/status/report-content';
import { NAMED, namesBehind, questionFactsOf, textsFrom } from '@/app-layer/domain/pm/status/report-question';
import { modelQuestionMessage, sayWithNames } from '@/components/pm/questions/refusal';
import { hidesOwnText, inUse, markOf, NOTHING_YET, offeredText, putBack, saved, takeBack, takeIn, textOf, theirs, toSave, withDraftFor, write, type Report, type Work } from '@/components/pm/status/reports/text-draft';
import { factsToSend } from '@/lib/modules/question-message';
import { STATUS_REPORT_SECTIONS, type StatusReportSectionKey, type StatusReportTextDraft } from '@/lib/pm/status/report-types';

import { statusFacts } from '../../helpers/pm-status-facts';

const reportOf = (sections: readonly StatusReportSectionKey[], facts = statusFacts()) => ({ sections: sections.map((key) => ({ key, text: 'What somebody wrote themselves' })), facts: reportFactsOf(facts, sections) });

describe('what a model is told of a report', () => {
    const facts = questionFactsOf(reportOf(STATUS_REPORT_SECTIONS));
    const valuesOf = (ref: string, of = facts) => of.find((f) => f.ref === ref)?.values;

    it('is the figures the report holds: totals, and items by key, title and date', () => {
        expect(facts[0]).toEqual({ ref: 'REPORT', values: { project: 'Platform', projectKey: 'PLT', from: '2031-03-10', until: '2031-03-16', figuresReadOn: '2031-03-17', partsToWrite: 'SUMMARY, DONE, ADDED, LEFT, SLIPPED, BLOCKED, RISKS' } });
        expect(valuesOf('OPEN')).toEqual({ asOf: '2031-03-17', openItems: 7 });
        expect(valuesOf('DONE')).toEqual({ part: 'DONE', from: '2031-03-10', until: '2031-03-16', itemsFinished: 2, notNamed: 1 });
        expect(valuesOf('SLIPPED')).toMatchObject({ dueDatesMovedLater: 1, dueDatesTakenAway: 1, dueDatesMovedEarlier: 1, mustSay: true });
        expect(valuesOf('SLIPPED:wi-3')).toEqual({ part: 'SLIPPED', key: 'PLT-3', title: 'Billing', dueBefore: '2031-03-14', dueAfter: '2031-03-20', workingDaysLater: 4 });
        expect(valuesOf('BLOCKED:wi-3')).toEqual({ part: 'BLOCKED', key: 'PLT-3', title: 'Billing', due: '2031-03-20', waitsFor1: 'PLT-4 Contract', waitsForMore: null, waitsForInOtherProjects: 2 });
        expect(valuesOf('RISKS:CRITICAL:wi-4')).toMatchObject({ workingDaysLate: 2, holdsUp1: 'PLT-3 Billing', holdsUpMore: 1 });
    });

    it('and nothing else: no id, no word that somebody wrote in the report', () => {
        const sent = JSON.stringify(factsToSend(facts).map((f) => f.values));
        expect(sent).not.toMatch(/wi-\d|"p1"|somebody wrote/);
    });

    it('is only what the sections are about: a summary has the totals, a heading with no figures behind it nothing', () => {
        expect(questionFactsOf(reportOf(['SUMMARY', 'FIGURES'])).map((f) => f.ref)).toEqual(['REPORT', 'OPEN', 'DONE', 'ADDED', 'LEFT', 'SLIPPED', 'BLOCKED']);
        expect(questionFactsOf(reportOf(['DONE'])).map((f) => f.ref)).toEqual(['REPORT', 'DONE', 'DONE:wi-1']);
        expect(questionFactsOf(reportOf(['FIGURES', 'DONE'])).map((f) => f.ref)).toEqual(['REPORT', 'DONE', 'DONE:wi-1']);
        expect(questionFactsOf(reportOf(['SUMMARY', 'NEXT']))).toEqual([]);
        expect(questionFactsOf(reportOf(['FIGURES', 'NEXT']))).toEqual([]);
    });

    it('leaves out what nobody knows, so that it cannot be called none', () => {
        const late = questionFactsOf(reportOf(STATUS_REPORT_SECTIONS, statusFacts({ asOf: '2031-06-01' })));
        expect(late.some((f) => f.ref === 'OPEN' || f.ref.startsWith('BLOCKED') || f.ref.startsWith('RISKS:LONG') || f.ref.startsWith('RISKS:CRITICAL'))).toBe(false);
        const base = statusFacts();
        const unknown = questionFactsOf(
            reportOf(STATUS_REPORT_SECTIONS, {
                ...base,
                slipped: { ...base.slipped, record: { covers: 'NONE' } },
                signals: { ...base.signals, longStarted: { ...base.signals.longStarted, raised: false, limit: null }, criticalBlockers: { ...base.signals.criticalBlockers, raised: false, schedule: 'CYCLE' } },
            }),
        );
        expect(unknown.map((f) => f.ref).filter((ref) => /SLIPPED|LONG|CRITICAL/.test(ref))).toEqual([]);
    });

    it('counts an item that the reader of the report does not see, and never names it', () => {
        const report = reportOf(STATUS_REPORT_SECTIONS);
        const seen = questionFactsOf({ ...report, facts: withItemsUnnamed(report.facts, new Set(['wi-4', 'wi-7'])) });
        expect(JSON.stringify(seen)).not.toMatch(/Contract|Not ours|PLT-4|PLT-7/);
        expect(valuesOf('BLOCKED:wi-3', seen)).toMatchObject({ waitsForInOtherProjects: 3 });
        expect(valuesOf('LEFT', seen)).toMatchObject({ itemsThatLeft: 1, notNamed: 1 });
    });

    it('names at most ten items of a list and counts the rest', () => {
        const base = statusFacts();
        const items = Array.from({ length: 25 }, (_, n) => ({ workItemId: `d-${n}`, key: `PLT-${n + 100}`, title: `Item ${n}`, on: '2031-03-12' }));
        const many = questionFactsOf(reportOf(['DONE'], { ...base, done: { total: 40, items, more: 15 } }));
        expect(many).toHaveLength(2 + NAMED);
        expect(valuesOf('DONE', many)).toMatchObject({ itemsFinished: 40, notNamed: 30 });
    });

    it('is told back to a person by the keys they know', () => {
        expect(namesBehind(facts, ['BLOCKED:wi-3', 'RISKS:CRITICAL:wi-4'])).toEqual(['PLT-3', 'PLT-4']);
        expect(namesBehind(facts, ['REPORT'])).toEqual(['Platform']);
        expect(namesBehind(facts, [])).toEqual([]);
    });

    it('comes back as a paragraph of summary and a line for each other claim, in the report’s order', () => {
        const claims = [
            { part: 'BLOCKED', text: 'One.' },
            { part: 'SUMMARY', text: 'First.' },
            { part: 'BLOCKED', text: 'Two.' },
            { part: 'SUMMARY', text: 'Second.' },
            { part: 'RISKS', text: 'Not a section of this report.' },
        ];
        expect(textsFrom(claims, ['SUMMARY', 'DONE', 'BLOCKED'])).toEqual([{ key: 'SUMMARY', text: 'First. Second.' }, { key: 'BLOCKED', text: 'One.\nTwo.' }]);
    });
});

const READ = '2031-03-17T09:00:00.000Z';
const LATER = '2031-03-18T09:00:00.000Z';

describe('the mark of a drafted text', () => {
    const mark = (more: Partial<DraftMark> = {}): DraftMark => ({ by: 'a-model', answer: 'module-answer:1', of: 2, changed: false, figures: READ, ...more });
    const save = (content: string, texts: Partial<Record<StatusReportSectionKey, string | null>>, marks: Partial<Record<StatusReportSectionKey, DraftMark | null>> = {}, figuresReadAt = READ) =>
        withTexts(content, new Map(Object.entries(texts) as Array<[StatusReportSectionKey, string | null]>), { marks: new Map(Object.entries(marks) as Array<[StatusReportSectionKey, DraftMark | null]>), figuresReadAt })!;
    const empty = emptyContent(['SUMMARY', 'DONE', 'NEXT']);
    const both = save(empty, { SUMMARY: 'S', DONE: 'D' }, { SUMMARY: mark(), DONE: mark() });
    const drafted = (content: string, key: StatusReportSectionKey, readAt = READ) => sectionsOf(content, readAt).find((s) => s.key === key)!.drafted;

    it('says which model wrote the text and nothing of the answer it came from; a person’s own text has none', () => {
        const own = save(both, { NEXT: 'Mine' });
        expect(sectionsOf(own, READ)).toEqual([
            { key: 'SUMMARY', text: 'S', drafted: { by: 'a-model', changed: false, olderFigures: false } },
            { key: 'DONE', text: 'D', drafted: { by: 'a-model', changed: false, olderFigures: false } },
            { key: 'NEXT', text: 'Mine' },
        ]);
        expect(draftedSections(sectionsOf(own))).toEqual(['SUMMARY', 'DONE']);
    });

    it('stays when the text is changed, says so, and goes with the text or when a person’s own replaces it', () => {
        expect(drafted(save(both, { SUMMARY: 'S and more' }), 'SUMMARY')).toMatchObject({ changed: true });
        expect(save(both, { SUMMARY: 'S' })).toBe(both);
        expect(drafted(save(both, { SUMMARY: null }), 'SUMMARY')).toBeUndefined();
        expect(save(save(both, { SUMMARY: null, DONE: null }), {})).toBe(empty);
        expect(drafted(save(both, { SUMMARY: 'Mine' }, { SUMMARY: null }), 'SUMMARY')).toBeUndefined();
    });

    it('tells a text that is older than the figures, until somebody changes it', () => {
        expect(drafted(both, 'DONE', LATER)).toMatchObject({ olderFigures: true });
        const looked = save(both, { DONE: 'D again' }, {}, LATER);
        expect([drafted(looked, 'DONE', LATER), drafted(looked, 'SUMMARY', LATER)]).toEqual([
            { by: 'a-model', changed: true, olderFigures: false },
            { by: 'a-model', changed: false, olderFigures: true },
        ]);
    });

    it('answers what became of the draft: taken as it was, changed, or kept in part', () => {
        const said = (content: string) => Object.fromEntries(answersIn(content));
        expect(said(empty)).toEqual({});
        expect(said(both)).toEqual({ 'module-answer:1': 'ACCEPTED' });
        expect(said(save(both, { DONE: 'D again' }))).toEqual({ 'module-answer:1': 'EDITED' });
        expect(said(save(both, { DONE: 'Mine' }, { DONE: null }))).toEqual({ 'module-answer:1': 'EDITED' });
        expect(said(save(both, { DONE: 'E' }, { DONE: mark({ answer: 'module-answer:2', of: 1 }) }))).toEqual({ 'module-answer:1': 'EDITED', 'module-answer:2': 'ACCEPTED' });
    });

    it('that a newer release wrote in another shape is left alone and not misread', () => {
        const newer = JSON.stringify({ v: 1, sections: [{ key: 'SUMMARY', text: 'S', drafted: { by: ['x', 'y'] } }] });
        expect(sectionsOf(newer, READ)).toEqual([{ key: 'SUMMARY', text: 'S' }]);
        expect(JSON.parse(withTexts(newer, new Map([['SUMMARY', 'T']]))!)).toEqual({ v: 1, sections: [{ key: 'SUMMARY', text: 'T', drafted: { by: ['x', 'y'] } }] });
    });
});

describe('a draft on the page', () => {
    const report = (texts: Partial<Record<StatusReportSectionKey, string>> = {}, more: Partial<Report> = {}): Report => ({
        version: 3,
        factsReadAt: READ,
        sections: (['SUMMARY', 'DONE', 'BLOCKED'] as const).map((key) => ({ key, text: texts[key] ?? null })),
        ...more,
    });
    const answer = (n = 1, texts: StatusReportTextDraft['texts'] = [{ key: 'SUMMARY', text: `Model ${n} S` }, { key: 'DONE', text: `Model ${n} D` }]): StatusReportTextDraft => ({ answerId: `module-answer:${n}`, seal: `seal ${n}`, model: 'a-model', figuresReadAt: READ, texts });
    const texts = (r: Report, w: Work) => r.sections.map((s) => textOf(r, w, s.key));

    it('fills what is empty, waits where a person wrote, saved or not, and saves nothing itself', () => {
        const r = report({ SUMMARY: 'Saved words' });
        const typed = write(r, NOTHING_YET, 'BLOCKED', 'Typed words');
        const w = takeIn(r, typed, answer(1, [...answer().texts, { key: 'BLOCKED', text: 'Model 1 B' }]));
        expect(texts(r, w)).toEqual(['Saved words', 'Model 1 D', 'Typed words']);
        expect([offeredText(w, 'SUMMARY'), offeredText(w, 'DONE'), offeredText(w, 'BLOCKED')]).toEqual(['Model 1 S', null, 'Model 1 B']);
        expect([markOf(r, w, 'SUMMARY'), markOf(r, w, 'DONE')]).toEqual([null, { changed: false, olderFigures: false }]);
        expect(toSave(r, w)).toEqual([
            { key: 'DONE', text: 'Model 1 D', drafted: { seal: 'seal 1' } },
            { key: 'BLOCKED', text: 'Typed words' },
        ]);
    });

    it('over a person’s words only when they ask, and gives them back', () => {
        const r = report({ SUMMARY: 'Saved words' });
        const used = withDraftFor(r, takeIn(r, NOTHING_YET, answer()), 'SUMMARY');
        expect([textOf(r, used, 'SUMMARY'), hidesOwnText(used, 'SUMMARY'), hidesOwnText(used, 'DONE')]).toEqual(['Model 1 S', true, false]);
        const changed = write(r, used, 'SUMMARY', 'Model 1 S, and mine');
        expect(markOf(r, changed, 'SUMMARY')).toMatchObject({ changed: true });
        const back = putBack(r, changed, 'SUMMARY');
        expect(textOf(r, back, 'SUMMARY')).toBe('Saved words');
        expect(toSave(r, back).map((s) => s.key)).toEqual(['DONE']);
        // What they had changed in it was theirs too.
        expect(offeredText(back, 'SUMMARY')).toBe('Model 1 S, and mine');
        const again = withDraftFor(r, back, 'SUMMARY');
        expect(markOf(r, again, 'SUMMARY')).toMatchObject({ changed: true });
        expect(toSave(r, again).find((s) => s.key === 'SUMMARY')).toEqual({ key: 'SUMMARY', text: 'Model 1 S, and mine', drafted: { seal: 'seal 1' } });
    });

    it('is taken back as a whole, but for what the person changed in it', () => {
        const r = report({ SUMMARY: 'Saved words' });
        const w = withDraftFor(r, takeIn(r, NOTHING_YET, answer()), 'SUMMARY');
        const all = takeBack(r, w);
        expect([texts(r, all.work), all.kept, toSave(r, all.work), all.work.draft]).toEqual([['Saved words', '', ''], [], [], null]);
        expect(inUse(all.work, 'module-answer:1')).toBe(false);
        const some = takeBack(r, write(r, w, 'DONE', 'Model 1 D, and mine'));
        expect([texts(r, some.work), some.kept]).toEqual([['Saved words', 'Model 1 D, and mine', ''], ['DONE']]);
        expect(inUse(some.work, 'module-answer:1')).toBe(true);
    });

    it('asked for again replaces a draft nobody touched, and never what stood before it or was changed since', () => {
        const r = report({ SUMMARY: 'Saved words' });
        const first = write(r, withDraftFor(r, takeIn(r, NOTHING_YET, answer(1)), 'SUMMARY'), 'DONE', 'Model 1 D, and mine');
        const second = takeIn(r, first, answer(2));
        expect(texts(r, second)).toEqual(['Model 2 S', 'Model 1 D, and mine', '']);
        expect(offeredText(second, 'DONE')).toBe('Model 2 D');
        expect(textOf(r, putBack(r, second, 'SUMMARY'), 'SUMMARY')).toBe('Saved words');
        expect(toSave(r, second).map((s) => s.drafted?.seal)).toEqual(['seal 2', 'seal 1']);
    });

    it('is the person’s again once they empty the field, and is offered below it', () => {
        const r = report();
        const w = write(r, write(r, takeIn(r, NOTHING_YET, answer()), 'SUMMARY', ''), 'SUMMARY', 'Mine');
        expect([markOf(r, w, 'SUMMARY'), offeredText(w, 'SUMMARY')]).toEqual([null, 'Model 1 S']);
        expect(toSave(r, w).find((s) => s.key === 'SUMMARY')).toEqual({ key: 'SUMMARY', text: 'Mine' });
    });

    it('once saved is known by the report, which is told when a person’s own words replace it', () => {
        const r = report();
        const after = saved(takeIn(r, NOTHING_YET, answer()));
        expect(after).toMatchObject({ edits: null, draft: { saved: true } });
        const stored = report({ SUMMARY: 'Model 1 S', DONE: 'Model 1 D' });
        const marked: Report = { ...stored, sections: stored.sections.map((s) => (s.text ? { ...s, drafted: { by: 'a-model', changed: false, olderFigures: false } } : s)) };
        expect(offeredText(after, 'SUMMARY')).toBeNull();
        expect(toSave(marked, write(marked, after, 'SUMMARY', 'Model 1 S.'))).toEqual([{ key: 'SUMMARY', text: 'Model 1 S.' }]);
        const own = write(marked, write(marked, after, 'SUMMARY', ''), 'SUMMARY', 'Mine');
        expect(toSave(marked, own)).toEqual([{ key: 'SUMMARY', text: 'Mine', drafted: null }]);
        // Taken back after a save, the fields are empty again and wait to be saved.
        expect(toSave(marked, takeBack(marked, after).work)).toEqual([{ key: 'SUMMARY', text: null }, { key: 'DONE', text: null }]);
        // A new draft replaces the saved one that nobody changed.
        expect(texts(marked, takeIn(marked, NOTHING_YET, answer(2)))).toEqual(['Model 2 S', 'Model 2 D', '']);
    });

    it('says that the figures were read again under it', () => {
        const w = takeIn(report(), NOTHING_YET, answer());
        expect(markOf(report({}, { factsReadAt: LATER }), w, 'SUMMARY')).toEqual({ changed: false, olderFigures: true });
    });

    it('is offered again where somebody else’s version was loaded', () => {
        const r = report();
        const w = theirs(takeIn(r, NOTHING_YET, answer()));
        expect([w.edits, offeredText(w, 'SUMMARY'), offeredText(w, 'DONE')]).toEqual([null, 'Model 1 S', 'Model 1 D']);
    });
});

describe('a refusal of the question', () => {
    const messages = (language: 'en' | 'bg') => JSON.parse(fs.readFileSync(path.join(process.cwd(), `messages/${language}.json`), 'utf8')).modules.pm.modelQuestion as Record<string, string>;

    it('has a sentence for every code the door can answer with', () => {
        const source = ['src/app-layer/usecases/module-answers.ts', 'src/app-layer/usecases/pm/status-report-text.ts', 'src/app-layer/ai/risk-assessment/feature-gate.ts', 'src/app-layer/ai/risk-assessment/rate-limiter.ts'].map((f) => fs.readFileSync(path.join(process.cwd(), f), 'utf8')).join('\n');
        const codes = [...new Set([...source.matchAll(/(?:reason|[A-Z_]+): '((?:AI|LOCAL|MODEL|MODULE)_[A-Z_]+)'/g)].map((m) => m[1]!))];
        expect(codes.length).toBeGreaterThan(20);
        expect(codes.filter((code) => modelQuestionMessage(code) === null)).toEqual([]);
        for (const language of ['en', 'bg'] as const) for (const code of codes) expect(messages(language)[modelQuestionMessage(code)!]).toBeTruthy();
    });

    it('has ones that name the items at fault, and none for other refusals', () => {
        expect(modelQuestionMessage('AI_FACT_READS_AS_ORDER')).toBe('order');
        expect(modelQuestionMessage('AI_FACT_HOLDS_SECRET')).toBe('secret');
        for (const language of ['en', 'bg'] as const) for (const key of ['order', 'secret'] as const) {
            expect(messages(language)[key]).toContain('{items}');
            // Where no item can be named, a sentence of its own: never "…: ."
            expect(sayWithNames((k, v) => `${k}${v ? `:${v.items}` : ''}`, key, [])).toBe(`${key}Unnamed`);
            expect(messages(language)[`${key}Unnamed`]).not.toContain('{');
        }
        for (const other of ['VERSION_CONFLICT', 'REPORT_FIGURES_OLD', 'toString', undefined]) expect(modelQuestionMessage(other)).toBeNull();
    });
});
