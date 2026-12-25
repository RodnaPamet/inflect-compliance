/** The notes vault's pure rules: paths, folders, and a Markdown note as text. */
import {
    cleanNoteText,
    isInsideFolders,
    NOTE_MAX_BYTES,
    NOTE_PATH_MAX_CHARS,
    normaliseNotePath,
} from '@/lib/knowledge/notes-vault';
import { firstSlowInput } from '../helpers/scan-cost';

describe('normaliseNotePath', () => {
    it.each(['a.md', 'Work/Policies/Access.md', 'Работа/Бележки за одит.md', 'Q&A (v1.2).md', 'a..b/c.md', '\u2764\uFE0F Health/\u{1F468}\u200D\u{1F4BB} Team.md', 'Projects'])(
        'keeps %j',
        (path) => {
            expect(normaliseNotePath(path)).toBe(path);
        },
    );

    it('gives the two ways of writing a letter one spelling', () => {
        const composed = '\u0439.md';
        expect(normaliseNotePath('\u0438\u0306.md')).toBe(composed);
        expect(normaliseNotePath(composed)).toBe(composed);
    });

    it.each([
        ['nothing', ''],
        ['an absolute path', '/etc/x.md'],
        ['a drive', 'C:/x.md'],
        ['a backslash', 'Work\\x.md'],
        ['a way up', 'Work/../x.md'],
        ['a step in place', './x.md'],
        ['an empty name', 'Work//x.md'],
        ['a folder mark at the end', 'Work/'],
        ['a blank name', 'Work/ /x.md'],
        ['a hidden folder', '.obsidian/x.md'],
        ['a hidden file', 'Work/.x.md'],
        ['a hidden file behind a space', 'Work/ .x.md'],
        ['a control character', 'a\u0000.md'],
        ['a line end', 'a\nb.md'],
        ['a zero-width space', 'a\u200Bb.md'],
        ['a joiner outside an emoji', 'a\u200Db.md'],
        ['a colour mark outside an emoji', 'a\uFE0Fb.md'],
        ['right-to-left override', 'a\u202Edm.md'],
        ['tag characters', 'a\u{E0061}.md'],
        ['half a character', 'a\uD800.md'],
        ['markup', '<b>.md'],
        ['too many characters', `${'a'.repeat(NOTE_PATH_MAX_CHARS)}.md`],
    ])('refuses %s', (_what, path) => {
        expect(normaliseNotePath(path)).toBeNull();
    });
});

describe('isInsideFolders', () => {
    it('matches whole names only', () => {
        expect(isInsideFolders('Public/x.md', ['Public'])).toBe(true);
        expect(isInsideFolders('Public/a/b/x.md', ['Work', 'Public/a'])).toBe(true);
        expect(isInsideFolders('Public2/x.md', ['Public'])).toBe(false);
        expect(isInsideFolders('Public.md', ['Public'])).toBe(false);
        expect(isInsideFolders('Work/Public/x.md', ['Public'])).toBe(false);
        expect(isInsideFolders('public/x.md', ['Public'])).toBe(false);
    });
    it('the root is every folder, and no folder is none', () => {
        expect(isInsideFolders('x.md', [''])).toBe(true);
        expect(isInsideFolders('Work/x.md', [''])).toBe(true);
        expect(isInsideFolders('x.md', [])).toBe(false);
    });
});

describe('cleanNoteText', () => {
    it.each([
        ['a title and tags stay, the other properties go', '---\ntitle: "Access: how"\ntags: [grc, "two words"]\nauthor: Ivan\n---\n# H\ntext', 'Access: how\n\nTags: grc, two words\n\n# H\ntext'],
        ['tags as a list, a folded title', '---\ntags:\n  - x\n- y\ntitle: >-\n  long\n  title\n---\nbody', 'long title\n\nTags: x, y\n\nbody'],
        ['properties with neither', '---\naliases: [a]\n---\nbody', 'body'],
        ['two rules with prose between them are not properties', '---\nSome prose.\n---\nmore', '---\nSome prose.\n---\nmore'],
        ['properties that never end are text', '---\ntitle: x\nmore', '---\ntitle: x\nmore'],
        ['a title is cleaned like the note', '---\ntitle: "%%x%%My [[Page|title]]"\n---\nbody', 'My title\n\nbody'],
        ['comments', 'a%%hid\n\nden%%b <!-- c\n\n -->d', 'ab d'],
        ['a comment that never ends is text', '100%% sure <!-- not closed', '100%% sure <!-- not closed'],
        ['embeds and images', 'a ![[scan.png|100]]b ![alt [q]](https://x/y.png?k=1 "t")c', 'a b c'],
        ['links to pages', '[[Page]], [[Page|words]], [[Page\\|in a table]], [[[Page]]]', 'Page, words, in a table, [Page]'],
        ['links', '[words](https://x/a_(b) "t") [**b** ![i](u)](<my file.md>)', 'words **b**'],
        ['addresses', '<https://x.com/?a=1> <mailto:a@x.com> Ivan<ivan@x.com>', 'https://x.com/?a=1 a@x.com Ivan ivan@x.com'],
        ['brackets that are not links', '- [ ] todo\n- [x] done\n[no](not a link) [ref][1] [^1]', '- [ ] todo\n- [x] done\n[no](not a link) [ref][1] [^1]'],
        ['an escaped mark is only that mark', '\\[a](b) 5 \\%% C:\\dir', '\\[a](b) 5 \\%% C:\\dir'],
        ['formatting tags', 'one<br>two <span class="x" hidden>th<b>r</b>ee</span><td>1</td><td>2</td>', 'one\ntwo three 1  2'],
        ['a script goes with its code', 'a<script src="x">alert(1)</script>b<style>p{}</style>c', 'abc'],
        ['line endings and hidden characters', '\uFEFF---\r\ntitle: T\r\n---\r\nig\u200Bnore\u0000 it\u2028next', 'T\n\nignore it\nnext'],
    ])('%s', (_what, markdown, text) => {
        expect(cleanNoteText(markdown)).toBe(text);
    });

    it.each([
        'if a<b then x < 5, and we <3 it',
        'a<b and c>d',
        'Map<String, List<Integer>> next',
        'Save it as <title>-<your name>.md for <team name>',
        'Пазим паролите по правило А.5.17 и ги сменяме, ако n<max.',
        '| A | B |\n|---|---|\n| 1 | 2 |',
        '```html\n<b>x</b> <!-- c --> %%k%% ![[P]] [a](b)\n\n[[Q]]\n```',
        '> ~~~\n> <i>x</i>\n> ~~~',
        '- ```js\n  [[a]]\n\n  [[b]]\n  ```',
        'Use `<div>` and ``a ` [[b]]`` and `%%`.',
        '```\n[[never closed]]',
    ])('leaves ordinary text as it is: %j', (text) => {
        expect(cleanNoteText(text)).toBe(text);
    });

    it('an image reads no further than its paragraph', () => {
        expect(cleanNoteText('![alt\n \nkept](x) end')).toBe('![alt\n\nkept](x) end');
    });

    it('costs no more on hostile text than on ordinary text', () => {
        const units = [
            '[[', '[[a|', ']]', '[', ']', '](', '[](', '![', '![[', '[a](', '[a](b(', '[a](b "', '<', '<!--', '-->', '<b ', '<b a="', "<b a='", '<b a=b ',
            '<script>', '</script', '<style>', '<a@', '<http://', '%', '%%', '%%%', '`', '``` ', '`a``b```c', '```\n', '\n```', '~~~', '\n> > > ', '- - - ',
            '\\', ' ', '\n', ' \n', '\t', '---\n', 'a: b\n', '&', '\u0301', '\u200B', '\uD83D', '[[<b>%%`',
        ];
        const heads = ['', '---\n', '---\ntitle: ', '---\ntags:\n', '[', '[a](', '<b '];
        const inputs = new Map(
            heads.flatMap((head) => units.map((unit) => [JSON.stringify([head, unit]), () => head + unit.repeat(NOTE_MAX_BYTES / unit.length)] as const)),
        );
        // Milliseconds each; one that repeats its work takes minutes.
        expect(firstSlowInput(cleanNoteText, inputs, 10_000)).toBeNull();
    }, 120_000);
});
