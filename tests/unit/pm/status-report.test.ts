/**
 * The pure parts of a project's status reports (Islestone module 7.4b): the dates
 * the next one is proposed for, what of a project's status it holds, the texts
 * people write in it, its hash, the document both the page and the PDF draw, and
 * who may read and write one.
 */
import { emptyContent, isAboutNow, itemsNamedIn, orderedSections, parseReportFacts, reportFactsOf, reportHash, sectionsOf, withItemsUnnamed, withTexts } from '@/app-layer/domain/pm/status/report-content';
import { mayReadStatusReports, mayWriteStatusReports } from '@/app-layer/policies/pm/status-report';
import { statusReportEmailOf } from '@/app-layer/notifications/pm/mail';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { reportDocument } from '@/lib/pm/status/report-document';
import { dueReportPeriod, nextReportPeriod } from '@/lib/pm/status/report-period';
import { STATUS_REPORT_FREQUENCIES, STATUS_REPORT_NOW_DAYS, STATUS_REPORT_SECTIONS } from '@/lib/pm/status/report-types';
import type { ProjectStatusFacts } from '@/lib/pm/status/types';
import { createTranslator } from 'next-intl';
import en from '../../../messages/en.json';
import bg from '../../../messages/bg.json';

import { statusFacts } from '../../helpers/pm-status-facts';

describe('the next period', () => {
    // Wednesday 19 March 2031.
    const today = '2031-03-19';

    it('is the last whole one before today for a first report', () => {
        expect(nextReportPeriod('WEEKLY', today, null)).toEqual({ from: '2031-03-10', to: '2031-03-16' });
        expect(nextReportPeriod('EVERY_TWO_WEEKS', today, null)).toEqual({ from: '2031-03-03', to: '2031-03-16' });
        expect(nextReportPeriod('MONTHLY', today, null)).toEqual({ from: '2031-02-01', to: '2031-02-28' });
        // On a Monday the week that ended yesterday, on a Sunday the one before it, and over a new year.
        expect(nextReportPeriod('WEEKLY', '2031-03-17', null)).toEqual({ from: '2031-03-10', to: '2031-03-16' });
        expect(nextReportPeriod('WEEKLY', '2031-03-16', null)).toEqual({ from: '2031-03-03', to: '2031-03-09' });
        expect(nextReportPeriod('MONTHLY', '2032-01-01', null)).toEqual({ from: '2031-12-01', to: '2031-12-31' });
    });

    it('starts the day after the last one ended, also when that one ended early or runs past today', () => {
        expect(nextReportPeriod('WEEKLY', today, '2031-03-16')).toEqual({ from: '2031-03-17', to: '2031-03-23' });
        expect(nextReportPeriod('WEEKLY', today, '2031-03-12')).toEqual({ from: '2031-03-13', to: '2031-03-19' });
        expect(nextReportPeriod('EVERY_TWO_WEEKS', today, '2031-03-23')).toEqual({ from: '2031-03-24', to: '2031-04-06' });
        expect(nextReportPeriod('MONTHLY', today, '2031-02-28')).toEqual({ from: '2031-03-01', to: '2031-03-31' });
        // From the middle of a month to the day before its like; the last day of a month has none in a shorter one.
        expect(nextReportPeriod('MONTHLY', '2031-02-10', '2031-01-14')).toEqual({ from: '2031-01-15', to: '2031-02-14' });
        expect(nextReportPeriod('MONTHLY', '2031-02-10', '2031-01-30')).toEqual({ from: '2031-01-31', to: '2031-02-27' });
        expect(nextReportPeriod('MONTHLY', '2031-12-20', '2031-11-30')).toEqual({ from: '2031-12-01', to: '2031-12-31' });
    });

    it('starts again at the last whole period after a pause', () => {
        expect(nextReportPeriod('WEEKLY', today, '2031-01-05')).toEqual({ from: '2031-03-10', to: '2031-03-16' });
        expect(nextReportPeriod('MONTHLY', today, '2030-12-31')).toEqual({ from: '2031-02-01', to: '2031-02-28' });
    });
});

describe('the period whose draft starts by itself (7.4c)', () => {
    it('is the next one once its last day is over, and none before', () => {
        expect(dueReportPeriod('WEEKLY', '2031-03-23', '2031-03-16')).toBeNull();
        expect(dueReportPeriod('WEEKLY', '2031-03-24', '2031-03-16')).toEqual({ from: '2031-03-17', to: '2031-03-23' });
        expect(dueReportPeriod('MONTHLY', '2031-03-31', '2031-02-28')).toBeNull();
        expect(dueReportPeriod('MONTHLY', '2031-04-01', '2031-02-28')).toEqual({ from: '2031-03-01', to: '2031-03-31' });
        // A report a person ran past today leaves nothing due.
        expect(dueReportPeriod('WEEKLY', '2031-03-19', '2031-03-30')).toBeNull();
    });

    it('is one, the last whole one, however long nobody reported', () => {
        expect(dueReportPeriod('WEEKLY', '2031-03-19', '2030-10-06')).toEqual({ from: '2031-03-10', to: '2031-03-16' });
        expect(dueReportPeriod('EVERY_TWO_WEEKS', '2031-03-19', null)).toEqual({ from: '2031-03-03', to: '2031-03-16' });
    });

    it('leaves nothing more due once it is drafted, whatever the frequency', () => {
        for (const frequency of STATUS_REPORT_FREQUENCIES)
            for (const today of ['2031-01-01', '2031-03-17', '2031-03-31', '2032-02-29']) expect([frequency, today, dueReportPeriod(frequency, today, dueReportPeriod(frequency, today, null)!.to)]).toEqual([frequency, today, null]);
    });
});

describe("a status report's queued email", () => {
    it('names its report and its reader in its key, and no other key does', () => {
        expect(statusReportEmailOf('t1:PM_STATUS_REPORT_FILED:a@example.com:statusReport:report-1:user_2:2031-03-17')).toEqual({ reportId: 'report-1', userId: 'user_2' });
        for (const key of ['', 't1:PM_CHECKLIST_RECORD_COMPLETED:a@example.com:checklistRecord:r:u:2031-03-17', 't1:X:statusReport:r:2031-03-17', 't1:X:statusReport:r:u:2031-03-17:more', "t1:X:statusReport:r' OR 1=1:u:2031-03-17"]) expect([key, statusReportEmailOf(key)]).toEqual([key, null]);
    });
});

describe('the figures a report holds', () => {
    const all = [...STATUS_REPORT_SECTIONS];

    it('are those of its sections alone', () => {
        const facts = reportFactsOf(statusFacts(), ['SUMMARY', 'DONE', 'NEXT']);
        expect(Object.keys(facts).sort()).toEqual(['done', 'period', 'project']);
        expect(facts.done).toEqual(statusFacts().done);
        expect(Object.keys(reportFactsOf(statusFacts(), all)).sort()).toEqual(['added', 'blocked', 'done', 'figures', 'left', 'period', 'project', 'risks', 'slipped']);
    });

    it('come back from storage as they went in', () => {
        const facts = reportFactsOf(statusFacts(), all);
        expect(parseReportFacts(JSON.stringify(facts))).toEqual(facts);
    });

    it('take nothing the schema does not name, whoever adds it to a status', () => {
        // A person beside an item, a count of one's work, who is over capacity: none has a place in a report.
        const status = statusFacts();
        const planted = {
            ...status,
            notForReports: { known: true, overCapacity: { total: 1, items: [{ userId: 'u-zlatka', name: 'Zlatka', weeks: [] }], more: 0 } },
            assignees: ['u-zlatka'],
            done: { ...status.done, byPerson: { 'u-zlatka': 3 }, items: status.done.items.map((i) => ({ ...i, doneBy: 'Zlatka' })) },
            blocked: { ...status.blocked, items: status.blocked.items.map((i) => ({ ...i, assignee: 'Zlatka', blockers: i.blockers.map((b) => ({ ...b, assigneeId: 'u-zlatka' })) })) },
            signals: { ...status.signals, overCapacity: { userId: 'u-zlatka' }, longStarted: { ...status.signals.longStarted, waitingOn: 'Zlatka' } },
        } as unknown as ProjectStatusFacts;
        expect(JSON.stringify(reportFactsOf(planted, all))).not.toMatch(/zlatka/i);
        expect(reportFactsOf(planted, all)).toEqual(reportFactsOf(status, all));
    });

    it('count an item a reader may not see where they named it, and change no total (8.4b)', () => {
        const facts = reportFactsOf(statusFacts(), all);
        expect(itemsNamedIn(facts).sort()).toEqual(['wi-1', 'wi-2', 'wi-3', 'wi-4', 'wi-5', 'wi-6', 'wi-7', 'wi-8', 'wi-9']);
        expect(withItemsUnnamed(facts, new Set())).toBe(facts);
        const seen = withItemsUnnamed(facts, new Set(['wi-3', 'wi-4', 'wi-7', 'wi-8']));
        expect(itemsNamedIn(seen).sort()).toEqual(['wi-1', 'wi-2', 'wi-5', 'wi-6', 'wi-9']);
        expect(seen).toMatchObject({ left: { total: 1, items: [], more: 1 }, slipped: { total: 1, items: [], more: 1, undated: { total: 1, items: [], more: 1 } }, risks: { criticalBlockers: { raised: true, items: { total: 1, items: [], more: 1 } } } });
        // What blocks an item that stays is one more it is not told of, and what an item holds up the same.
        expect(withItemsUnnamed(facts, new Set(['wi-4'])).blocked!.items[0]).toMatchObject({ workItemId: 'wi-3', blockers: [], hiddenBlockers: 3 });
        expect(withItemsUnnamed(facts, new Set(['wi-3'])).risks!.criticalBlockers!.items.items[0]).toMatchObject({ workItemId: 'wi-4', holdsUp: [], moreHeldUp: 2 });
        // It is a report still, whatever it holds.
        expect(parseReportFacts(JSON.stringify(seen))).toEqual(seen);
        const some = reportFactsOf(statusFacts(), ['DONE']);
        expect(withItemsUnnamed(some, new Set(['wi-1']))).toEqual({ ...some, done: { total: 2, items: [], more: 2 } });
    });

    it('leave out what is only known of today once the period is long past', () => {
        const at = (asOf: string) => reportFactsOf(statusFacts({ asOf }), all);
        expect(isAboutNow({ to: '2031-03-16', asOf: '2031-03-23' })).toBe(true);
        expect(isAboutNow({ to: '2031-03-16', asOf: '2031-03-24' })).toBe(false);
        // A period still running is about now too.
        expect(isAboutNow({ to: '2031-03-30', asOf: '2031-03-19' })).toBe(true);
        expect(at('2031-03-23')).toMatchObject({ figures: { openNow: 7, blocked: 1 }, blocked: { total: 1 }, risks: { longStarted: { raised: true }, criticalBlockers: { raised: true } } });
        const late = at('2031-03-24');
        expect(late).toMatchObject({ figures: { openNow: null, blocked: null, done: 2, slipped: 1 }, blocked: null, risks: { longStarted: null, criticalBlockers: null, scopeGrowth: { raised: true } } });
        // The lists of the period itself stay.
        expect(late.done).toEqual(at('2031-03-23').done);
    });

    it('do not call an unrecorded slip none', () => {
        const status = statusFacts();
        status.slipped = { total: 0, items: [], more: 0, record: { covers: 'NONE' }, undated: { total: 0, items: [], more: 0 }, earlier: 0 };
        expect(reportFactsOf(status, all).figures?.slipped).toBeNull();
    });
});

describe('the texts', () => {
    it('start empty, in the order a report shows them, once each and only known ones', () => {
        expect(orderedSections(['NEXT', 'DONE', 'SOMETHING_NEWER', 'DONE', 'SUMMARY'])).toEqual(['SUMMARY', 'DONE', 'NEXT']);
        expect(sectionsOf(emptyContent(['NEXT', 'SUMMARY']))).toEqual([
            { key: 'SUMMARY', text: null },
            { key: 'NEXT', text: null },
        ]);
    });

    it('change only where one is sent, and refuse a section the report does not have', () => {
        const one = withTexts(emptyContent(['SUMMARY', 'NEXT']), new Map([['SUMMARY', 'All well.']]))!;
        const two = withTexts(one, new Map([['NEXT', 'Ship it.']]))!;
        expect(sectionsOf(two)).toEqual([
            { key: 'SUMMARY', text: 'All well.' },
            { key: 'NEXT', text: 'Ship it.' },
        ]);
        expect(sectionsOf(withTexts(two, new Map([['SUMMARY', null]]))!)[0]).toEqual({ key: 'SUMMARY', text: null });
        expect(withTexts(two, new Map([['RISKS', 'x']]))).toBeNull();
    });

    it('keep what a newer release wrote beside them', () => {
        const newer = JSON.stringify({ v: 1, template: 'b', sections: [{ key: 'SUMMARY', text: 'drafted', draftedBy: 'model' }, { key: 'FORECAST', text: 'later' }] });
        expect(sectionsOf(newer)).toEqual([{ key: 'SUMMARY', text: 'drafted' }]);
        expect(JSON.parse(withTexts(newer, new Map([['SUMMARY', 'mine']]))!)).toEqual({ v: 1, template: 'b', sections: [{ key: 'SUMMARY', text: 'mine', draftedBy: 'model' }, { key: 'FORECAST', text: 'later' }] });
    });
});

describe('the hash', () => {
    const filed = { id: 'r1', name: 'Weekly', from: '2031-03-10', to: '2031-03-16', revision: 1, factsReadAt: '2031-03-17T08:00:00.000Z', contentJson: '{"v":1}', factsJson: '{"a":1}', filedByUserId: 'u1', filedAt: '2031-03-17T09:00:00.000Z' };

    it('is the same for the same report and another for any difference', () => {
        const hash = reportHash(filed);
        expect(hash).toMatch(/^[0-9a-f]{64}$/);
        expect(reportHash({ ...filed })).toBe(hash);
        const others = (Object.keys(filed) as Array<keyof typeof filed>).map((k) => reportHash({ ...filed, [k]: k === 'revision' ? 2 : `${filed[k]}x` }));
        expect(new Set([hash, ...others]).size).toBe(others.length + 1);
    });
});

describe.each([
    ['en', en],
    ['bg', bg],
] as const)('the document in %s', (locale, messages) => {
    // A key that is missing, or a value nobody gave, throws instead of reading as itself.
    const t = createTranslator({ locale, messages: messages as Record<string, unknown>, namespace: 'modules.pm', onError: (err) => { throw err; } }) as unknown as (key: string, values?: Record<string, string | number>) => string;
    const sections = STATUS_REPORT_SECTIONS.map((key) => ({ key, text: key === 'SUMMARY' ? 'All well.' : null }));
    const doc = (facts: ProjectStatusFacts) => new Map(reportDocument(sections, reportFactsOf(facts, STATUS_REPORT_SECTIONS), t, (ymd) => `<${ymd}>`).map((s) => [s.key, s]));

    it('says each section with its count, its items and what is not named', () => {
        const d = doc(statusFacts());
        expect([...d.keys()]).toEqual([...STATUS_REPORT_SECTIONS]);
        expect(d.get('SUMMARY')).toMatchObject({ text: 'All well.', blocks: [], figures: [] });
        expect(d.get('DONE')).toMatchObject({ count: 2, blocks: [{ lines: [{ item: { key: 'PLT-1' }, note: '<2031-03-11>' }] }] });
        expect(d.get('DONE')!.blocks[0]!.more).toContain('1');
        expect(d.get('SLIPPED')!.blocks[0]!.lines[0]!.note).toContain('<2031-03-20>');
        expect(d.get('BLOCKED')!.blocks[0]!.lines[0]!.beside).toMatchObject({ items: [{ key: 'PLT-4' }], more: [expect.stringContaining('2')] });
        expect(d.get('RISKS')!.blocks.map((b) => b.reading?.state)).toEqual(['raised', 'raised', 'raised']);
        expect(d.get('FIGURES')!.figures.map((f) => f.value)).toEqual(['7', '2', '3', '1', '1', '1']);
    });

    it('names the day where the Status page says "now"', () => {
        const d = doc(statusFacts());
        const now = locale === 'en' ? /\bnow\b/i : /\bсега\b/i;
        expect([...d.values()].filter((s) => now.test(`${s.title} ${s.figures.map((f) => f.label).join(' ')} ${JSON.stringify(s.blocks)}`)).map((s) => s.key)).toEqual([]);
        for (const key of ['FIGURES', 'BLOCKED', 'RISKS'] as const) expect(JSON.stringify(d.get(key)!.blocks[0]!.says)).toContain('<2031-03-17>');
    });

    it('says why a figure is not known, never zero', () => {
        const d = doc(statusFacts({ asOf: '2031-05-01' }));
        expect(d.get('BLOCKED')!.count).toBeUndefined();
        expect(d.get('BLOCKED')!.blocks).toEqual([{ says: [expect.stringContaining(String(STATUS_REPORT_NOW_DAYS))], lines: [] }]);
        expect(d.get('FIGURES')!.figures.map((f) => f.value)).toEqual(['–', '2', '3', '1', '1', '–']);
        expect(d.get('RISKS')!.blocks.map((b) => b.reading?.state)).toEqual(['unknown', 'unknown', 'raised']);
    });

    it('has words for an empty period and for every reason a risk is not known', () => {
        const none = { total: 0, items: [], more: 0 };
        for (const schedule of ['NO_DATES', 'TOO_LARGE', 'CYCLE', 'KNOWN'] as const) {
            const status = statusFacts();
            const quiet: ProjectStatusFacts = {
                ...status,
                openNow: 0,
                done: none,
                added: { ...none, byHow: { CREATED: 0, IMPORTED: 0, MOVED_IN: 0, BACK: 0 } },
                left: { ...none, byHow: { MOVED: 0, CANCELLED: 0, DELETED: 0 } },
                slipped: { ...none, record: { covers: 'PART', since: '2031-03-12' }, undated: none, earlier: 0 },
                blocked: none,
                signals: {
                    longStarted: { ...status.signals.longStarted, raised: false, limit: schedule === 'KNOWN' ? 9 : null, items: none },
                    criticalBlockers: { raised: false, schedule, items: none },
                    scopeGrowth: { raised: false, added: 0, done: 0, left: 0 },
                },
            };
            const d = doc(quiet);
            const known = schedule === 'KNOWN' ? 'clear' : 'unknown';
            expect(d.get('RISKS')!.blocks.map((b) => b.reading?.state)).toEqual([known, known, 'clear']);
            for (const key of ['DONE', 'ADDED', 'LEFT', 'SLIPPED', 'BLOCKED'] as const) expect(d.get(key)!.blocks[0]!.says.at(-1)).toBeTruthy();
        }
    });
});

describe('who reads and writes status reports', () => {
    const as = (role: string, inflect: 'OWNER' | 'ADMIN' | 'EDITOR' | 'READER') => ({ appPermissions: withModuleRoles(getPermissionsForRole(inflect), { PM: role } as never) });

    it('is who reads the Status page, and of them who edits projects', () => {
        const answers = ([['OWNER', 'OWNER'], ['ADMIN', 'ADMIN'], ['MEMBER', 'EDITOR'], ['VIEWER', 'READER'], ['GUEST', 'READER']] as const).map(([role, inflect]) => [role, mayReadStatusReports(as(role, inflect)), mayWriteStatusReports(as(role, inflect))]);
        expect(answers).toEqual([
            ['OWNER', true, true],
            ['ADMIN', true, true],
            ['MEMBER', true, true],
            ['VIEWER', true, false],
            ['GUEST', false, false],
        ]);
    });
});
