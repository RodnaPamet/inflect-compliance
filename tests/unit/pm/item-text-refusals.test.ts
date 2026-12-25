/**
 * What the module's item text refuses, and the path and reason it names: a
 * document from a request is a form write a person can correct, so nothing
 * outside the set is dropped silently. And what it accepts in its several
 * spellings, stored in one.
 */
import { ITEM_TEXT_LINK_TITLE_MAX } from '@/lib/pm/item-text';
import { sanitizeItemTextDocument } from '@/lib/pm/item-text-sanitize';

type Json = Record<string, unknown>;
const text = (t: string, marks?: unknown): Json => ({ type: 'text', text: t, ...(marks === undefined ? {} : { marks }) });
const para = (...content: unknown[]): Json => ({ type: 'paragraph', content });
const doc = (...content: unknown[]): Json => ({ type: 'doc', content });

const refusalOf = (raw: unknown, limits?: { maxNodes: number; maxJson: number }) => {
    const out = sanitizeItemTextDocument(raw, limits);
    return out.ok ? null : [out.refusal.path, out.refusal.problem];
};
const stored = (raw: unknown) => {
    const out = sanitizeItemTextDocument(raw);
    return out.ok ? out.document.content : out.refusal;
};

const FIRST = 'content[0]';
const TEXT = 'content[0].content[0]';
const MARK = `${TEXT}.marks[0]`;
const link = (attrs: Json) => doc(para(text('x', [{ type: 'link', attrs: { href: 'https://a.example', ...attrs } }])));

describe('a document', () => {
    const circular: Json = { type: 'doc' };
    circular.content = [circular];
    it.each([
        ['is not JSON', circular, '(document)', 'not a JSON document'],
        ['is absent', undefined, '(document)', 'a document must be an object'],
        ['is a list', [], '(document)', 'a document must be an object'],
        ['is a string', 'text', '(document)', 'a document must be an object'],
        ['has a key the set does not know', { ...doc(para()), version: 1 }, '(document)', 'unknown key version'],
        ['is of another type', { type: 'paragraph' }, 'type', "a document's type is doc"],
        ['holds no block', { type: 'doc' }, 'content', 'needs at least one block'],
    ])('is refused when it %s', (_what, raw, path, problem) => {
        expect(refusalOf(raw)).toEqual([path, problem]);
    });

    it('is held to the caps it is given', () => {
        const three = doc(para(text('a')), para());
        expect(refusalOf(three, { maxNodes: 3, maxJson: 1_000 })).toBeNull();
        expect(refusalOf(three, { maxNodes: 2, maxJson: 1_000 })).toEqual(['content[1]', 'more than 2 nodes']);
        expect(refusalOf(three, { maxNodes: 3, maxJson: 20 })).toEqual(['(document)', 'longer than 20 characters']);
    });
});

describe('a node', () => {
    it.each([
        ['that is no object', doc('text'), FIRST, 'a node must be an object'],
        ['with a key the set does not know', doc({ type: 'paragraph', style: 'x' }), FIRST, 'unknown key style'],
        ['of a type the set does not know', doc({ type: 'iframe' }), FIRST, 'unknown node'],
        ['that is a document inside a document', doc({ type: 'doc' }), FIRST, 'unknown node'],
        ['whose attributes are no object', doc({ type: 'heading', attrs: [] }), `${FIRST}.attrs`, 'attrs must be an object'],
        ['with an attribute the set does not know', doc({ type: 'paragraph', attrs: { align: 'left' } }), `${FIRST}.attrs.align`, 'unknown attribute'],
        ['that is a marked block', doc({ type: 'paragraph', marks: [{ type: 'bold' }] }), `${FIRST}.marks`, 'a block takes no marks'],
        ['that is a block with text', doc({ type: 'paragraph', text: 'x' }), `${FIRST}.text`, 'only a text node holds text'],
        ['whose content is no list', doc({ type: 'paragraph', content: 'x' }), `${FIRST}.content`, 'content must be a list'],
        ['that holds content and may not', doc({ type: 'horizontalRule', content: [text('x')] }), `${FIRST}.content`, 'this node holds no content'],
        ['of text without text', doc(para({ type: 'text' })), `${TEXT}.text`, 'a text node holds text'],
        ['of text with attributes', doc(para({ type: 'text', text: 'x', attrs: {} })), TEXT, 'a text node holds only text and marks'],
        ['of text with content', doc(para({ type: 'text', text: 'x', content: [] })), TEXT, 'a text node holds only text and marks'],
    ])('%s is refused', (_what, raw, path, problem) => {
        expect(refusalOf(raw)).toEqual([path, problem]);
    });

    it('may spell its absences as null or empty, and stores none of them', () => {
        expect(stored(doc({ type: 'paragraph', attrs: null, content: null, marks: [] }, { type: 'heading', attrs: { level: null } }, para(text('x', [])), para(text(''))))).toEqual([{ type: 'paragraph' }, { type: 'heading', attrs: { level: 1 } }, { type: 'paragraph', content: [{ type: 'text', text: 'x' }] }, { type: 'paragraph' }]);
    });

    it('built without a prototype is an object like any other', () => {
        const bare: Json = Object.assign(Object.create(null) as Json, { type: 'horizontalRule' });
        expect(stored(doc(bare))).toEqual([{ type: 'horizontalRule' }]);
    });
});

describe('the place of a node', () => {
    const item = (...content: unknown[]) => ({ type: 'listItem', content });
    const list = (...content: unknown[]) => doc({ type: 'bulletList', content });
    it.each([
        ['text among blocks', doc(text('x')), FIRST, 'a block belongs here'],
        ['a block inside a paragraph', doc(para(para())), TEXT, 'inline content belongs here'],
        ['a break inside a code block', doc({ type: 'codeBlock', content: [{ type: 'hardBreak' }] }), TEXT, 'only text belongs here'],
        ['a list without items', list(), `${FIRST}.content`, 'needs at least one list item'],
        ['a paragraph directly in a list', list(para()), TEXT, 'a list item belongs here'],
        ['an item that starts with no paragraph', list(item({ type: 'horizontalRule' })), `${TEXT}.content`, 'a list item starts with a paragraph'],
        ['an empty item', list(item()), `${TEXT}.content`, 'a list item starts with a paragraph'],
        ['text after an item’s paragraph', list(item(para(), text('x'))), `${TEXT}.content[1]`, 'a block belongs here'],
        ['marked text in a code block', doc({ type: 'codeBlock', content: [text('x', [{ type: 'bold' }])] }), `${TEXT}.marks`, 'this text may not be marked'],
    ])('%s is refused', (_what, raw, path, problem) => {
        expect(refusalOf(raw)).toEqual([path, problem]);
    });
});

describe('a mark', () => {
    const marked = (marks: unknown) => doc(para(text('x', marks)));
    it.each([
        ['marks that are no list', marked('bold'), `${TEXT}.marks`, 'marks must be a list'],
        ['a mark that is no object', marked(['bold']), MARK, 'a mark must be an object'],
        ['a key the set does not know', marked([{ type: 'bold', on: true }]), MARK, 'unknown key on'],
        ['a type the set does not know', marked([{ type: 'blink' }]), MARK, 'unknown mark'],
        ['the same mark twice', marked([{ type: 'bold' }, { type: 'bold' }]), `${TEXT}.marks[1]`, 'a mark appears twice'],
        ['attributes that are no object', marked([{ type: 'bold', attrs: 'x' }]), `${MARK}.attrs`, 'attrs must be an object'],
        ['an attribute the set does not know', marked([{ type: 'bold', attrs: { color: 'red' } }]), `${MARK}.attrs.color`, 'unknown attribute'],
        ['a link without a target', marked([{ type: 'link' }]), `${MARK}.attrs.href`, 'a link target outside the allowed schemes'],
        ['code beside another mark', marked([{ type: 'code' }, { type: 'bold' }]), `${TEXT}.marks`, 'inline code takes no other mark'],
        ['a link target frame that is no text', link({ target: 1 }), `${MARK}.attrs.target`, 'must be text'],
        ['a link relation that is no text', link({ rel: [] }), `${MARK}.attrs.rel`, 'must be text'],
        ['a link class that is no text', link({ class: {} }), `${MARK}.attrs.class`, 'must be text'],
        ['a link title that is no text', link({ title: 5 }), `${MARK}.attrs.title`, 'a link title must be short text'],
        ['a link title too long', link({ title: 'x'.repeat(ITEM_TEXT_LINK_TITLE_MAX + 1) }), `${MARK}.attrs.title`, 'a link title must be short text'],
    ])('is refused: %s', (_what, raw, path, problem) => {
        expect(refusalOf(raw)).toEqual([path, problem]);
    });

    it('keeps a link’s title when it says something, and no attribute of its rendering', () => {
        const attrsOf = (attrs: Json) => {
            const [first] = stored(link(attrs)) as { content: { marks: { attrs: Json }[] }[] }[];
            return first!.content[0]!.marks[0]!.attrs;
        };
        const href = attrsOf({}).href;
        expect(attrsOf({ title: 'The plan', target: '_blank', rel: 'noopener', class: 'x' })).toEqual({ href, title: 'The plan' });
        expect(attrsOf({ title: '', target: null })).toEqual({ href });
        expect(attrsOf({ title: null })).toEqual({ href });
    });
});

describe("a block's own attributes", () => {
    const ordered = (attrs: Json) => doc({ type: 'orderedList', attrs, content: [{ type: 'listItem', content: [para()] }] });
    const only = (raw: unknown) => (stored(raw) as { attrs?: Json }[])[0]!.attrs;

    it("stores an ordered list's start and numbering only where they differ from the default", () => {
        expect(only(ordered({ start: 3, type: 'a' }))).toEqual({ start: 3, type: 'a' });
        expect(only(ordered({ start: 0 }))).toEqual({ start: 0 });
        expect(only(ordered({ start: 1, type: null }))).toBeUndefined();
    });

    it.each([
        ['a numbering there is not', ordered({ type: 'x' }), `${FIRST}.attrs.type`, 'an unknown numbering'],
        ['a numbering that is no text', ordered({ type: 1 }), `${FIRST}.attrs.type`, 'an unknown numbering'],
        ['a negative start', ordered({ start: -1 }), `${FIRST}.attrs.start`, 'must be a whole number from 0 to 100000'],
        ['a start that is no whole number', ordered({ start: 1.5 }), `${FIRST}.attrs.start`, 'must be a whole number from 0 to 100000'],
        ['a start as text', ordered({ start: '3' }), `${FIRST}.attrs.start`, 'must be a whole number from 0 to 100000'],
        ['a heading past level 3', doc({ type: 'heading', attrs: { level: 4 } }), `${FIRST}.attrs.level`, 'must be a whole number from 1 to 3'],
        ['a language too long to be one', doc({ type: 'codeBlock', attrs: { language: 'x'.repeat(65) } }), `${FIRST}.attrs.language`, 'must be short text'],
        ['a language that is no text', doc({ type: 'codeBlock', attrs: { language: 5 } }), `${FIRST}.attrs.language`, 'must be short text'],
        ['a mention of nobody', doc(para({ type: 'personMention' })), `${TEXT}.attrs.id`, 'a mention names a person by id'],
    ])('refuses %s', (_what, raw, path, problem) => {
        expect(refusalOf(raw)).toEqual([path, problem]);
    });

    it('accepts a code block’s language and does not store it', () => {
        expect(stored(doc({ type: 'codeBlock', attrs: { language: 'python' } }, { type: 'codeBlock', attrs: { language: null } }))).toEqual([{ type: 'codeBlock' }, { type: 'codeBlock' }]);
    });
});
