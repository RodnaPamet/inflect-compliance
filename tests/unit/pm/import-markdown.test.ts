/**
 * Linear's Markdown to item text, on what Linear writes and on any input at all
 * (Islestone module A40a; Islestone's owner decision 737), over fixed seeds
 * (`pm-seeded-random.ts`): it never throws, what it returns the module's own
 * sanitiser accepts, no link it keeps has another scheme than http, https or
 * mailto, its text is within the caps, and its time is bounded.
 */
import { IMPORT_TEXT_LIMITS } from '@/lib/pm/import/import-text';
import { markdownToItemText } from '@/lib/pm/import/markdown';
import type { ItemTextNode } from '@/lib/pm/item-text';
import { sanitizeItemTextDocument } from '@/lib/pm/item-text-sanitize';

import { holds, type Draw } from '../../helpers/pm-seeded-random';

const isFile = (url: string) => url.startsWith('https://uploads.linear.app/');

/** A document as one short line a node: its type, its marks and its text. */
function outline(input: string): string[] {
    const show = (n: ItemTextNode): string => {
        if (n.type === 'text') return `${(n.marks ?? []).map((m) => (m.type === 'link' ? `link<${String(m.attrs?.href)}>` : m.type)).join('+')}${n.marks ? ':' : ''}${n.text}`;
        if (n.type === 'hardBreak') return '/';
        const attrs = n.attrs ? JSON.stringify(n.attrs) : '';
        return `${n.type}${attrs}(${(n.content ?? []).map(show).join('|')})`;
    };
    return (markdownToItemText(input, isFile).document?.content ?? []).map(show);
}

describe("Linear's Markdown as item text", () => {
    it.each([
        ['a heading, its closing marks and a level item text has not', '# One #\n\n##### Five', ['heading{"level":1}(One)', 'heading{"level":3}(Five)']],
        ['a line\'s end as a break', 'one\ntwo\n\nthree', ['paragraph(one|/|two)', 'paragraph(three)']],
        ['marks, one in another', '**bold** and *it* and ~~no~~ and ***both*** and `co*de*`', ['paragraph(bold:bold| and |italic:it| and |strike:no| and |bold+italic:both| and |code:co*de*)']],
        ['an underscore inside a word, a lone star and an escape as they are', 'snake_case_name 2 * 3 * 4 \\*not\\*', ['paragraph(snake_case_name 2 * 3 * 4 *not*)']],
        ['a link, an address and an address in a sentence', '[a **b**](https://x.test/a_(1)) <https://y.test> see https://z.test/q.', ['paragraph(link<https://x.test/a_(1)>:a |link<https://x.test/a_(1)>+bold:b| |link<https://y.test>:https://y.test| see |link<https://z.test/q>:https://z.test/q|.)']],
        ['a link nowhere safe as its text', '[go](javascript:alert) [in](/team/ALP)', ['paragraph(go| (javascript:alert)| |in| (/team/ALP))']],
        ['an image and a file by name', '![a b.png](https://uploads.linear.app/1) [log.txt](https://uploads.linear.app/2) ![](https://uploads.linear.app/3)', ['paragraph([image: a b.png]| |[file: log.txt]| |[image])']],
        ['lists, one in another, with a task\'s box', '- one\n- [x] two\n  - deep\n\n3. three\n4. four', ['bulletList(listItem(paragraph(one))|listItem(paragraph([x] two)|bulletList(listItem(paragraph(deep)))))', 'orderedList{"start":3}(listItem(paragraph(three))|listItem(paragraph(four)))']],
        ['a quote with a list in it', '> said\n>\n> * a', ['blockquote(paragraph(said)|bulletList(listItem(paragraph(a))))']],
        ['code as it is, and a fence nobody closes', '```ts\nconst a = "**b**";\n```\n\n~~~\nopen', ['codeBlock{"language":"ts"}(const a = "**b**";)', 'codeBlock(open)']],
        ['a rule and a table', '---\n\n| A | B |\n| --- | --- |\n| 1 | **2** |', ['horizontalRule()', 'paragraph(A | B)', 'paragraph(1 | |bold:2)']],
        ['a heading of marks alone, one with more space, and marks that belong to the word', '# ##\n\n#    Far   ##  \n\n# C#', ['heading{"level":1}(##)', 'heading{"level":1}(Far)', 'heading{"level":1}(C#)']],
        ['a fence with more after its language, and an item far from its mark', '~~~  js  title=x\na\n~~~\n\n-    far', ['codeBlock{"language":"js"}(a)', 'bulletList(listItem(paragraph(far)))']],
        ['HTML as text', '<b onload=x>hi</b>', ['paragraph(<b onload=x>hi</b>)']],
        ['nothing', '  \n\n', []],
    ])('reads %s', (_name, input, want) => {
        expect(outline(input)).toEqual(want);
    });

    it('is null for what is no text, and cut past the caps', () => {
        expect([markdownToItemText(null).document, markdownToItemText({ a: 1 }).document]).toEqual([null, null]);
        const long = markdownToItemText('word '.repeat(20_000));
        expect([long.cut, JSON.stringify(long.document).length < 40_000]).toEqual([true, true]);
    });
});

const PIECES = [
    '\n', '\n\n', ' ', '    ', '\t', '- ', '* ', '+ ', '1. ', '99) ', '> ', '# ', '###### ', '```', '~~~', '```js\n', '---', '***', '___', '|', '| a | b |', '**', '__', '*', '_', '~~', '`', '``',
    '\\', '[', ']', '(', ')', '![', '](', '<', '>', '!', 'word', 'помпа', '👩‍👩‍👧', '\u0000', '\u2028', '\ud800', 'https://a.test/x', '[x](https://a.test)', '[x](javascript:1)', '![i](https://uploads.linear.app/1)', '[x](/in)', 'mailto:a@b.test', '[m](mailto:a@b.test)', '[ ] ', '\r\n', '__proto__',
];
const anyMarkdown = (d: Draw, most: number) => Array.from({ length: d.int(0, most) }, () => d.pick(PIECES)).join('');

function check(input: string): void {
    const { document } = markdownToItemText(input, isFile);
    if (!document) return;
    const accepted = sanitizeItemTextDocument(document);
    if (!accepted.ok) throw new Error(`the sanitiser refused it: ${accepted.refusal.path} ${accepted.refusal.problem}`);
    const json = JSON.stringify(document);
    for (const m of json.matchAll(/"href":"([^"]*)"/g)) if (!/^(https?:|mailto:)/i.test(m[1]!)) throw new Error(`a link kept ${m[1]}`);
    const text = [...json.matchAll(/"text":"((?:[^"\\]|\\.)*)"/g)].reduce((n, m) => n + (JSON.parse(`"${m[1]}"`) as string).length, 0);
    if (text > IMPORT_TEXT_LIMITS.maxTextChars) throw new Error('text past the cap');
}

/** The best of three runs, so a busy machine does not fail the bound. */
const bestTimeMs = (run: () => void): number =>
    Math.min(
        ...[1, 2, 3].map(() => {
            const from = performance.now();
            run();
            return performance.now() - from;
        }),
    );

describe('the Markdown converter, on any input', () => {
    it('any run of its own marks: accepted by the sanitiser, links only on allowed schemes, within the caps', () => {
        let documents = 0;
        holds(3_000, (d) => {
            const input = anyMarkdown(d, 60);
            check(input);
            if (markdownToItemText(input).document) documents += 1;
        });
        // The text drawn does say something: the property is not passing on nothing.
        expect(documents).toBeGreaterThan(1_500);
    });

    it('text made to be slow is read in bounded time', () => {
        const slow = ['[', '![', '**a ', '*a', '_a ', '`a``b', '```\n', '> ', '- ', '  - a\n', '|', '\\', '(', '<', 'h', 'https://a.test/', '[a](', '~~a~~ ', '\n', '# ', '***'].map((piece) => {
            const input = piece.repeat(Math.ceil(200_000 / piece.length));
            return [piece, Math.round(bestTimeMs(() => check(input)))] as const;
        });
        expect(slow.filter(([, ms]) => ms > 1_500)).toEqual([]);
    });

    it('one very long run between a start and an end is read in bounded time', () => {
        // The shape a pattern fails on last: each place in the run is a place to try the end again from.
        const shapes: Record<string, [string, string, string]> = {
            'a heading whose spaces lead nowhere': ['# ', ' ', '\u2028x'],
            'spaces inside a heading': ['# a', ' ', 'b'],
            'closing marks that close nothing': ['# a ', '#', 'b'],
            'an item whose spaces lead nowhere': ['- ', ' ', '\u2028x'],
            'a fence of tildes with a backtick after it': ['', '~', '`'],
            'spaces after a fence, then a backtick': ['~~~', ' ', 'a`'],
            'a word after a fence, then a backtick': ['~~~', 'a', '`'],
            'an address that is mostly punctuation': ['https://a.test/', '.', 'a'],
            'a row whose last cell never ends': ['|', '|', 'a'],
            'a rule that is not one': ['', '* ', 'a'],
        };
        const slow = Object.entries(shapes).map(([name, [start, run, end]]) => {
            const input = start + run.repeat((200_000 - start.length - end.length) / run.length) + end;
            return [name, Math.round(bestTimeMs(() => check(input)))] as const;
        });
        expect(slow.filter(([, ms]) => ms > 500)).toEqual([]);
        // Many addresses, each at its longest and nearly all punctuation.
        const address = `https://a.test/${'.'.repeat(2_000)}a `;
        expect(bestTimeMs(() => check(address.repeat(90)))).toBeLessThan(500);
    });
});
