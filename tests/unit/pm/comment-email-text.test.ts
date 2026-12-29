/**
 * A comment as an email carries it, node by node: its HTML and its plain text,
 * and what is written for a part that is empty, unknown or incomplete.
 */
import { COMMENT_EMAIL_TEXT_MAX, commentAsRead, commentEmailText } from '@/lib/pm/comment-email/comment-text';
import type { ItemTextDocument, ItemTextNode } from '@/lib/pm/item-text';

const node = (type: string, ...content: ItemTextNode[]) => ({ type, content }) as ItemTextNode;
const text = (t: string, ...marks: { type: string; attrs?: Record<string, unknown> }[]) => ({ type: 'text', text: t, ...(marks.length > 0 ? { marks } : {}) }) as ItemTextNode;
const bare = (type: string, attrs?: Record<string, unknown>) => ({ type, ...(attrs ? { attrs } : {}) }) as ItemTextNode;
const para = (...content: ItemTextNode[]) => node('paragraph', ...content);
const names = { person: (id: string) => (id === 'u1' ? 'Ann <A>' : 'Unknown person'), agent: (id: string) => (id === 'a1' ? 'Helper & co' : 'Unknown agent') };
const email = (...content: ItemTextNode[]) => commentEmailText({ type: 'doc', content } as ItemTextDocument, names);

it('puts each block in a paragraph of its own, lists and quotes led as such', () => {
    const list = node('bulletList', node('listItem', para(text('one')), para(text('more'))), node('listItem', para(text('two'))));
    expect(email(node('blockquote', para(text('said'))), list, node('orderedList', node('listItem', para(text('first')))))).toEqual({
        html: '<blockquote><p>said</p></blockquote><ul><li><p>one</p><p>more</p></li><li><p>two</p></li></ul><ol><li><p>first</p></li></ol>',
        text: '> said\n\n- one\n\n  more\n\n- two\n\n- first',
    });
});

it('breaks a line in both, and names whom it mentions escaped in the HTML', () => {
    expect(email(para(text('Hi '), bare('personMention', { id: 'u1' }), bare('hardBreak'), text('a < b')))).toEqual({ html: '<p>Hi @Ann &lt;A&gt;<br>a &lt; b</p>', text: 'Hi @Ann <A>\na < b' });
    expect(email(para(bare('personMention', { id: 'gone' }))).text).toBe('@Unknown person');
    expect(email(para(bare('agentMention', { id: 'a1' }), text(' or '), bare('agentMention', { id: 'gone' })))).toEqual({ html: '<p>@Helper &amp; co or @Unknown agent</p>', text: '@Helper & co or @Unknown agent' });
});

it('writes a first heading larger than the others', () => {
    const heading = (level: number) => ({ ...node('heading', text('T')), attrs: { level } }) as ItemTextNode;
    expect(email(heading(1), heading(2), node('heading', text('T'))).html).toBe('<h3>T</h3><h4>T</h4><h4>T</h4>');
});

it('wraps text in its marks, the first outermost, and links only to an absolute address', () => {
    const link = (href?: unknown) => ({ type: 'link', ...(href === undefined ? {} : { attrs: { href } }) });
    expect(email(para(text('a', { type: 'bold' }, { type: 'italic' }), text('b', { type: 'strike' }), text('c', { type: 'code' }))).html).toBe('<p><strong><em>a</em></strong><s>b</s><code>c</code></p>');
    expect(email(para(text('x', link(' https://a.example/?b=1&c=2 ')))).html).toBe('<p><a href="https://a.example/?b=1&amp;c=2">x</a></p>');
    for (const mark of [link(), link(5), link('/t/acme'), link('javascript:alert(1)'), { type: 'blink' }]) {
        expect(email(para(text('x', mark))).html).toBe('<p>x</p>');
    }
});

it("follows a link's words by its address in the text, once, unless they are the address", () => {
    const link = (href: string) => ({ type: 'link', attrs: { href } });
    const std = link('https://a.example/std');
    expect(email(para(text('See '), text('the ', std), text('standard', { type: 'bold' }, std), text('.'))).text).toBe('See the standard (https://a.example/std).');
    expect(email(para(text('a', std), text('b', link('https://b.example/')))).text).toBe('a (https://a.example/std)b (https://b.example/)');
    expect(email(para(text('https://a.example/std', std), text(' or '), text('ann@a.example', link('mailto:ann@a.example')))).text).toBe('https://a.example/std or ann@a.example');
    expect(email(para(text('here', link('/t/acme')))).text).toBe('here');
    // An agent that the comment asks is told the words alone.
    expect(commentAsRead({ type: 'doc', content: [para(text('here', std))] } as ItemTextDocument, names)).toBe('here');
});

it('writes nothing for a node outside the set, a mention of nobody, or text with no characters', () => {
    expect(email(para(bare('personMention'), bare('text'), bare('sparkle')), bare('widget'))).toEqual({ html: '<p></p>', text: '' });
});

it('writes an empty block as its element, and none of its text', () => {
    expect(email(bare('paragraph'), bare('codeBlock'), node('bulletList', bare('listItem')), bare('horizontalRule'))).toEqual({ html: '<p></p><pre><code></code></pre><ul><li></li></ul><hr>', text: '' });
});

it('keeps code as written, escaped, without its marks', () => {
    expect(email(node('codeBlock', text('if a < b:'), bare('text'), text('\n  go', { type: 'bold' })))).toEqual({ html: '<pre><code>if a &lt; b:\n  go</code></pre>', text: 'if a < b:\n  go' });
});

it('cuts the plain text at a comment’s own bound', () => {
    const at = (length: number) => email(para(text('x'.repeat(length)))).text;
    expect(at(COMMENT_EMAIL_TEXT_MAX)).toHaveLength(COMMENT_EMAIL_TEXT_MAX);
    expect(at(COMMENT_EMAIL_TEXT_MAX + 1)).toBe(`${'x'.repeat(COMMENT_EMAIL_TEXT_MAX)}…`);
});
