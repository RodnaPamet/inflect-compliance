/**
 * The sample project's plan and what each language says of it (Islestone module
 * 8.2):
 *
 *   - it says that it is a sample, in its name, its first item and its page;
 *   - no date is over on the day it is made, whatever weekday that is, and an
 *     item never starts before what blocks it is due;
 *   - what it tells somebody to press is what the screen says, in their language;
 *   - both languages say the same things in the same shape.
 */
import * as fs from 'fs';
import * as path from 'path';

import { CreateProjectSchema } from '@/app-layer/schemas/pm/work-config.schemas';
import { SAMPLE_CYCLE_DAYS, SAMPLE_ITEMS, SAMPLE_LANGUAGES, SAMPLE_MILESTONE_IN, sampleCycleSpan, sampleDay, type SampleLanguage, type SampleLine, type SampleTexts } from '@/lib/pm/sample/plan';
import { sampleTexts } from '@/lib/pm/sample/texts';

const WORD: Record<SampleLanguage, RegExp> = { en: /sample/i, bg: /примерен|примерния/i };
/** The seven days a sample can be made on, a leap day and a year's end among them. */
const DAYS = ['2027-03-01', '2028-02-29', '2027-06-09', '2026-12-31', '2027-01-01', '2027-02-27', '2027-10-31'];

const lineText = (line: SampleLine, texts: SampleTexts) => line.map((part) => (typeof part === 'string' ? part : texts.items[part.item].title)).join('');
/** Every sentence a person reads in the sample. */
function sentences(texts: SampleTexts): string[] {
    return [
        ...Object.values(texts.items).flatMap((item) => [item.title, ...item.description]),
        ...texts.formSubItems,
        texts.checklist.description,
        ...texts.checklist.sections.flatMap((s) => [s.title, ...s.checks.flatMap((c) => [c.title, c.guidance ?? ''])]),
        ...texts.page.blocks.flatMap((b) => ('heading' in b ? [b.heading] : 'paragraph' in b ? [lineText(b.paragraph, texts)] : b.list.map((l) => lineText(l, texts)))),
    ];
}
/** Every label under the module's messages. */
function labels(language: SampleLanguage): Set<string> {
    const found = new Set<string>();
    const walk = (value: unknown): void => {
        if (typeof value === 'string') found.add(value);
        else if (value && typeof value === 'object') Object.values(value).forEach(walk);
    };
    walk((JSON.parse(fs.readFileSync(path.join(process.cwd(), 'messages', `${language}.json`), 'utf8')) as { modules: { pm: unknown } }).modules.pm);
    return found;
}

describe('the plan', () => {
    it('covers every weekday it can be made on', () => {
        expect(new Set(DAYS.map((d) => new Date(`${d}T00:00:00Z`).getUTCDay())).size).toBe(7);
    });

    it.each(DAYS)('made on %s, has no date that is over, none on a weekend, and none before the work it waits for', (today) => {
        const dates = new Map(SAMPLE_ITEMS.map((i) => [i.key, { start: i.startsIn === undefined ? null : sampleDay(today, i.startsIn), due: i.dueIn === undefined ? null : sampleDay(today, i.dueIn) }]));
        const milestone = sampleDay(today, SAMPLE_MILESTONE_IN);
        for (const day of [...[...dates.values()].flatMap((d) => [d.start, d.due]), milestone]) {
            if (day === null) continue;
            expect(day >= today).toBe(true);
            expect([0, 6]).not.toContain(new Date(`${day}T00:00:00Z`).getUTCDay());
        }
        for (const item of SAMPLE_ITEMS) {
            const own = dates.get(item.key)!;
            if (own.start && own.due) expect(own.start <= own.due).toBe(true);
            if (own.due && item.inMilestone) expect(own.due <= milestone).toBe(true);
            for (const blocker of item.blockedBy ?? []) expect(dates.get(blocker)!.due! < (own.start ?? own.due)!).toBe(true);
        }
        const span = sampleCycleSpan(today);
        expect(span.startsOn).toBe(today);
        expect((Date.parse(span.endsOn) - Date.parse(span.startsOn)) / 86_400_000).toBe(SAMPLE_CYCLE_DAYS - 1);
    });

    it('teaches a cycle, a dependency, a milestone, and nothing that rings somebody: the one assigned item has no date', () => {
        expect(SAMPLE_ITEMS.filter((i) => i.inCycle).length).toBeGreaterThanOrEqual(3);
        expect(SAMPLE_ITEMS.filter((i) => i.blockedBy).length).toBeGreaterThanOrEqual(1);
        expect(SAMPLE_ITEMS.filter((i) => i.inMilestone).length).toBeGreaterThanOrEqual(1);
        const mine = SAMPLE_ITEMS.filter((i) => i.assignToMaker);
        expect(mine.map((i) => [i.key, i.startsIn, i.dueIn])).toEqual([['start', undefined, undefined]]);
        const at = new Map(SAMPLE_ITEMS.map((i, index) => [i.key, index]));
        for (const item of SAMPLE_ITEMS) for (const blocker of item.blockedBy ?? []) expect(at.get(blocker)!).toBeLessThan(at.get(item.key)!);
    });
});

describe.each(SAMPLE_LANGUAGES)('in %s', (language) => {
    const texts = sampleTexts(language);

    it('says that it is a sample: in its name, its first item, its checklist and its page', () => {
        const said = [texts.projectName, texts.teamName, texts.items.start.title, texts.checklist.description, texts.page.title, lineText((texts.page.blocks[0] as { paragraph: SampleLine }).paragraph, texts)];
        expect(said.filter((text) => !WORD[language].test(text))).toEqual([]);
    });

    it('has a name and a key a person could have typed', () => {
        expect(CreateProjectSchema.safeParse({ teamId: 'cmsampleteam000000000000', name: texts.projectName, keyPrefix: texts.keyPrefix }).success).toBe(true);
    });

    it('names in quotes only what a screen says, or what is in the sample itself', () => {
        const known = labels(language);
        for (const own of [texts.cycleName, texts.milestoneName, texts.checklist.name, texts.page.title, ...Object.values(texts.states)]) known.add(own);
        const quoted = sentences(texts).flatMap((s) => [...s.matchAll(language === 'en' ? /“([^”]+)”/g : /„([^“]+)“/g)].map((m) => m[1]!));
        expect(quoted.length).toBeGreaterThan(10);
        expect(quoted.filter((q) => !known.has(q))).toEqual([]);
    });

    it('writes like a person: no dash for a clause, no straight quotes, no text left empty', () => {
        expect(sentences(texts).filter((text) => /[—–"]|->|→|\bTODO\b/.test(text))).toEqual([]);
        for (const item of Object.values(texts.items)) for (const paragraph of item.description) expect(paragraph.trim()).not.toBe('');
    });
});

it('both languages say the same things in the same shape', () => {
    const shape = (t: SampleTexts) => ({
        items: Object.entries(t.items).map(([key, item]) => [key, item.description.length]),
        sections: t.checklist.sections.map((s) => [s.signOffRequired, s.checks.map((c) => [c.failNeedsWorkItem, c.guidance === null])]),
        blocks: t.page.blocks.map((b) => ('heading' in b ? 'heading' : 'paragraph' in b ? 'paragraph' : b.list.map((line) => line.flatMap((part) => (typeof part === 'string' ? [] : [part.item]))))),
    });
    expect(shape(sampleTexts('bg'))).toEqual(shape(sampleTexts('en')));
});
