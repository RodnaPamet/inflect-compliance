/**
 * The structured-field parser for headers a stranger sends (Web Bot Auth
 * Phase 3). What matters is what it REFUSES: every accepted spelling is one
 * the signature check then trusts to mean what it says.
 */
import {
    MAX_DICTIONARY_MEMBERS,
    MAX_INNER_LIST_ITEMS,
    MAX_PARAMETERS,
    parseDictionary,
    parseItem,
} from '@/lib/web-bot-auth/structured-fields';

const CAP = 4096;

describe('what it reads', () => {
    it('an inner list with parameters, keeping the text as received', () => {
        const raw = '("@authority" "signature-agent";key="a");created=1;keyid="k";ok;tag="t"';
        const member = parseDictionary(`sig1=${raw}`, CAP)?.get('sig1');
        if (member?.kind !== 'inner-list') throw new Error('expected an inner list');
        expect(member.raw).toBe(raw);
        expect(member.items.map((i) => i.raw)).toEqual(['"@authority"', '"signature-agent";key="a"']);
        expect(member.items[1].params.get('key')).toEqual({ type: 'string', value: 'a' });
        expect(member.params.get('created')).toEqual({ type: 'integer', value: 1 });
        expect(member.params.get('ok')).toEqual({ type: 'boolean', value: true });
    });

    it('several members, byte sequences, tokens, decimals, escapes and a bare flag', () => {
        const d = parseDictionary('a=:AQID:, b=tok/en;q=0.5,\tc="x\\"y\\\\z", d;p=-7', CAP);
        expect([...(d ?? [])].map(([k, m]) => [k, m.kind === 'item' ? m.value : null])).toEqual([
            ['a', { type: 'bytes', value: Buffer.from([1, 2, 3]) }],
            ['b', { type: 'token', value: 'tok/en' }],
            ['c', { type: 'string', value: 'x"y\\z' }],
            ['d', { type: 'boolean', value: true }],
        ]);
        expect(d?.get('b')?.params.get('q')).toEqual({ type: 'decimal', value: 0.5 });
        expect(d?.get('d')?.params.get('p')).toEqual({ type: 'integer', value: -7 });
    });

    it('an item on its own, and an empty dictionary', () => {
        expect(parseItem('  "https://agent.example"  ', CAP)?.value).toEqual({ type: 'string', value: 'https://agent.example' });
        expect(parseDictionary('', CAP)?.size).toBe(0);
    });
});

describe('what it refuses, whole', () => {
    it.each([
        ['a trailing comma', 'a=1,'],
        ['a missing comma', 'a=1 b=2'],
        ['an upper-case key', 'A=1'],
        ['a key that starts with a digit', '1a=1'],
        ['an unterminated string', 'a="x'],
        ['an escape of anything but a quote or a backslash', 'a="\\n"'],
        ['a control character in a string', 'a="x\ny"'],
        ['a character outside ASCII in a string', 'a="é"'],
        ['an unterminated inner list', 'a=("x"'],
        ['inner-list items with nothing between them', 'a=("x""y")'],
        ['a nested list', 'a=(("x"))'],
        ['base64 without its padding', 'a=:AQI:'],
        ['base64url', 'a=:-_-_:'],
        ['a byte sequence that never ends', 'a=:AQID'],
        ['an integer past fifteen digits', 'a=1234567890123456'],
        ['a decimal with four places', 'a=1.2345'],
        ['a lone minus', 'a=-'],
        ['a boolean that is neither 0 nor 1', 'a=?2'],
        ['a parameter with no name', 'a=1;=2'],
        ['a space before a parameter', 'a=1 ;b=2'],
    ])('%s', (_what, header) => {
        expect(parseDictionary(header, CAP)).toBeNull();
    });

    // RFC 8941 keeps the LAST of two. Two readers that keep different ones
    // would judge two different signatures under one label.
    it('a duplicate member or a duplicate parameter, where the RFC keeps the last', () => {
        expect(parseDictionary('a=1, a=2', CAP)).toBeNull();
        expect(parseDictionary('a=1;p=1;p=2', CAP)).toBeNull();
    });

    it('anything longer than the caller allows, before reading it', () => {
        expect(parseItem('"abcd"', 6)?.value).toEqual({ type: 'string', value: 'abcd' });
        expect(parseItem('"abcde"', 6)).toBeNull();
        expect(parseDictionary('a=1', 2)).toBeNull();
    });

    it('more members, items or parameters than the caps', () => {
        const list = (n: number, f: (i: number) => string, sep: string) => Array.from({ length: n }, (_, i) => f(i)).join(sep);
        const members = (n: number) => list(n, (i) => `m${i}=1`, ', ');
        const items = (n: number) => `a=(${list(n, () => '"x"', ' ')})`;
        const params = (n: number) => `a=1${list(n, (i) => `;p${i}=1`, '')}`;
        for (const [make, cap] of [[members, MAX_DICTIONARY_MEMBERS], [items, MAX_INNER_LIST_ITEMS], [params, MAX_PARAMETERS]] as const) {
            expect(parseDictionary(make(cap), CAP)).not.toBeNull();
            expect(parseDictionary(make(cap + 1), CAP)).toBeNull();
        }
    });

    it('two items where one is expected', () => {
        expect(parseItem('"a", "b"', CAP)).toBeNull();
        expect(parseItem('', CAP)).toBeNull();
    });
});
