/**
 * ONE WORD FOR ONE THING, IN BULGARIAN TOO (`docs/pm/adr/0006-vocabulary.md`).
 *
 * The Islestone module's work item is „работен елемент“. „Задача“ is the compliance
 * product's own `Task`, which stands on the same person's screens beside it, and
 * „работна задача“ had crept in for the module's: the templates, the dialogs of a
 * request, the audit log, six refusals. A sub-item is „подзадача“, by choice.
 *
 * The English sentence says which of the two a Bulgarian one means, so it is asked.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { BG_ERROR_SENTENCES } from '@/data/error-i18n/bg';

const json = (path: string): unknown => JSON.parse(readFileSync(join(process.cwd(), path), 'utf8'));

function* sentences(node: unknown, path = ''): Generator<[string, string]> {
    if (typeof node === 'string') yield [path, node];
    else if (node && typeof node === 'object') for (const [key, value] of Object.entries(node)) yield* sentences(value, path ? `${path}.${key}` : key);
}

/** „Задача“, and not the „подзадача“ of a sub-item nor the type „Рутинна задача“ (Chore). */
const saysTask = (bulgarian: string) => /(?<!под)задач/i.test(bulgarian.replace(/рутинна задача/gi, ''));
/** The English names somebody's task or job, or another tool's issue. */
const meansTask = (english: string) => /\b(tasks?|jobs?|issues?)\b/i.test(english);
const meansWorkItem = (english: string) => /\bwork items?\b/i.test(english);

/** What an agent is asked to do is its task, though the English does not say the word. */
const ITS_TASK = new Set(['modules.pm.automations.sheet.asksAgent']);

const EN = new Map(sentences(json('messages/en.json')));
const BG = new Map(sentences(json('messages/bg.json')));
/** Each refusal by its English sentence. */
const REFUSALS = Object.entries(BG_ERROR_SENTENCES);

describe('the Bulgarian word for a work item of the PM module', () => {
    it('is never „задача“ where the English says work item, anywhere in the product', () => {
        const items = [...EN].filter(([, english]) => meansWorkItem(english));
        expect(items.length).toBeGreaterThan(300);
        const wrong = items.filter(([key, english]) => !meansTask(english) && saysTask(BG.get(key) ?? '')).map(([key]) => `${key}: ${BG.get(key)}`);
        expect(wrong).toEqual([]);
    });

    it('is never „задача“ in the module, where nothing in the English is a task, a job or an issue', () => {
        const wrong = [...BG].filter(([key, bulgarian]) => key.startsWith('modules.pm.') && saysTask(bulgarian) && !meansTask(EN.get(key) ?? '') && !ITS_TASK.has(key)).map(([key, bulgarian]) => `${key}: ${bulgarian}`);
        expect(wrong).toEqual([]);
        for (const key of ITS_TASK) expect({ key, still: saysTask(BG.get(key) ?? '') }).toEqual({ key, still: true });
    });

    it('is never „задача“ in a refusal that says work item', () => {
        expect(REFUSALS.length).toBeGreaterThan(3000);
        const wrong = REFUSALS.filter(([english, bulgarian]) => meansWorkItem(english) && !meansTask(english) && saysTask(bulgarian));
        expect(wrong).toEqual([]);
    });
});
