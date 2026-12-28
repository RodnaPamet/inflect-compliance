/**
 * The ADF converter on any input (Islestone module A39c; Islestone's
 * `tests/unit/import/fuzz/adf.test.ts`, sub-phase 5.5b, same licensor), over fixed
 * seeds (`pm-seeded-random.ts`). For any JSON at all, and for any ADF-shaped tree
 * of any node types, marks and attributes:
 *
 *   - the converter never throws;
 *   - its document, when there is one, is accepted by the module's own sanitiser,
 *     so an import never writes item text a person could not have written;
 *   - no link it keeps has another scheme than http, https or mailto, and no
 *     mention node is made;
 *   - its text is within the caps, and its time is bounded on a wide, deep input.
 */
import { ADF_LIMITS, adfPlainText, adfToItemText } from '@/lib/pm/import/adf';
import { sanitizeItemTextDocument } from '@/lib/pm/item-text-sanitize';

import { holds, type Draw } from '../../helpers/pm-seeded-random';

const RUNS = 1_500;
const NODE_TYPES = [
    'paragraph', 'heading', 'blockquote', 'bulletList', 'orderedList', 'listItem', 'taskList', 'taskItem', 'decisionList', 'decisionItem', 'codeBlock', 'rule', 'panel',
    'expand', 'nestedExpand', 'layoutSection', 'layoutColumn', 'table', 'tableRow', 'tableCell', 'tableHeader', 'mediaSingle', 'mediaGroup', 'media', 'mediaInline',
    'text', 'hardBreak', 'mention', 'emoji', 'date', 'status', 'inlineCard', 'blockCard', 'embedCard', 'extension', 'bodiedExtension', 'unknownThing', 'doc',
];
const MARKS = ['strong', 'em', 'strike', 'code', 'underline', 'textColor', 'subsup', 'link', 'border', 'nonsense'];
const HREFS = ['https://example.com/x', 'http://a.test', 'mailto:a@b.test', 'javascript:alert(1)', 'JaVaScRiPt:x', 'data:text/html,1', 'vbscript:x', '//evil.test', '/relative', 'tel:+359', '', ' https://example.com '];
const TEXTS = ['', ' ', 'a', 'Fix the pump', 'помпа', '👩‍👩‍👧 е\u0301', '\u0000\u2028\u0007', 'a\nb\r\nc', '<b onload=x>', '\ud800', '__proto__', 'x'.repeat(300)];

/** Any JSON-like value, at most `depth` deep. */
function anything(d: Draw, depth = 3): unknown {
    switch (d.int(0, depth > 0 ? 8 : 5)) {
        case 0:
            return null;
        case 1:
            return d.chance(0.5);
        case 2:
            return d.pick([0, -1, 1.5, NaN, Infinity, 1e21, 2 ** 31]);
        case 3:
            return d.pick(TEXTS);
        case 4:
            return d.pick(HREFS);
        case 5:
            return undefined;
        case 6:
            return Array.from({ length: d.int(0, 4) }, () => anything(d, depth - 1));
        default:
            return Object.fromEntries(Array.from({ length: d.int(0, 4) }, () => [d.pick(['type', 'content', 'attrs', 'marks', 'text', 'toString', 'x']), anything(d, depth - 1)]));
    }
}

function attrs(d: Draw): unknown {
    switch (d.int(0, 5)) {
        case 0:
            return { level: d.pick<unknown>([-5, 0, 1, 2, 6, 20, 'two', null]) };
        case 1:
            return { order: d.pick<unknown>([0, 1, 7, 2.5, 1e9, 'x', NaN]) };
        case 2:
            return { text: d.pick(TEXTS), id: d.pick(TEXTS), shortName: d.pick(TEXTS) };
        case 3:
            return { url: d.pick(HREFS), language: d.pick(TEXTS), title: d.pick(TEXTS), timestamp: d.pick<unknown>(['1700000000000', 1_700_000_000_000, 'soon', 9e99]) };
        case 4:
            return { alt: d.pick(TEXTS), type: d.pick(['file', 'image', 'link']), fileName: d.pick(TEXTS) };
        default:
            return anything(d);
    }
}

function node(d: Draw, depth: number): Record<string, unknown> {
    const out: Record<string, unknown> = { type: d.pick(NODE_TYPES) };
    if (d.chance(0.6)) out.text = d.pick(TEXTS);
    if (d.chance(0.5)) out.attrs = attrs(d);
    if (d.chance(0.4)) {
        out.marks = Array.from({ length: d.int(0, 4) }, () => (d.chance(0.5) ? { type: d.pick(MARKS) } : d.chance(0.7) ? { type: 'link', attrs: { href: d.pick(HREFS) } } : anything(d)));
    }
    if (depth > 0 && d.chance(0.8)) out.content = Array.from({ length: d.int(0, 5) }, () => node(d, depth - 1));
    return out;
}

function check(input: unknown): void {
    const { document } = adfToItemText(input);
    if (!document) return;
    const accepted = sanitizeItemTextDocument(document);
    if (!accepted.ok) throw new Error(`the sanitiser refused it: ${accepted.refusal.path} ${accepted.refusal.problem}`);
    const json = JSON.stringify(document);
    if (/"personMention"|"agentMention"|"workItemMention"/.test(json)) throw new Error('a mention node was made');
    for (const m of json.matchAll(/"href":"([^"]*)"/g)) if (!/^(https?:|mailto:)/i.test(m[1]!)) throw new Error(`a link kept ${m[1]}`);
    const text = adfPlainText(document, 1_000_000);
    if (text.replace(/\s/g, '').length > ADF_LIMITS.maxTextChars) throw new Error('text past the cap');
}

/** The best of three runs, so a busy machine does not fail the bound. */
function bestTimeMs(run: () => void): number {
    return Math.min(
        ...[1, 2, 3].map(() => {
            const from = performance.now();
            run();
            return performance.now() - from;
        }),
    );
}

describe('the ADF converter, on any input', () => {
    it('any JSON at all: never throws, and what it returns the sanitiser accepts', () => {
        holds(RUNS, (d) => check(anything(d, 4)));
        holds(RUNS, (d) => check({ type: 'doc', content: Array.from({ length: d.int(0, 5) }, () => anything(d, 4)) }));
    });

    it('any ADF-shaped tree: accepted by the sanitiser, links only on allowed schemes, no mention made, within the caps', () => {
        let documents = 0;
        holds(RUNS, (d) => {
            const input = { version: 1, type: 'doc', content: Array.from({ length: d.int(0, 8) }, () => node(d, 5)) };
            check(input);
            if (adfToItemText(input).document) documents += 1;
        });
        // The trees drawn do hold text: the property is not passing on nothing.
        expect(documents).toBeGreaterThan(RUNS / 2);
    });

    it('a wide and deep document converts in bounded time', () => {
        let deep: unknown = { type: 'paragraph', content: [{ type: 'text', text: 'x' }] };
        for (let i = 0; i < 5_000; i++) deep = { type: i % 2 ? 'blockquote' : 'panel', content: [deep] };
        const wide = { type: 'doc', content: Array.from({ length: 20_000 }, (_, i) => ({ type: 'paragraph', content: [{ type: 'text', text: `p${i} `.repeat(20), marks: [{ type: 'strong' }] }] })) };
        expect(bestTimeMs(() => check({ type: 'doc', content: [deep] }))).toBeLessThan(1_500);
        expect(bestTimeMs(() => check(wide))).toBeLessThan(3_000);
    });

    // An example Islestone's fuzzing found.
    it('a card or link to a path stays text, never a link into this workspace', () => {
        for (const content of [
            [{ type: 'blockCard', attrs: { url: '/relative' } }],
            [{ type: 'paragraph', content: [{ type: 'inlineCard', attrs: { url: '/relative' } }] }],
            [{ type: 'paragraph', content: [{ type: 'text', text: 'x', marks: [{ type: 'link', attrs: { href: '/api/t/x' } }] }] }],
            [{ type: 'paragraph', content: [{ type: 'text', text: 'call', marks: [{ type: 'link', attrs: { href: 'tel:+359' } }] }] }],
        ]) {
            const input = { version: 1, type: 'doc', content };
            expect(() => check(input)).not.toThrow();
            expect(JSON.stringify(adfToItemText(input).document)).not.toContain('"href"');
        }
    });
});
