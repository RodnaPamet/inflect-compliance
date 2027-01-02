/**
 * Holds a file against a published schema (Inflect Business P32). Server only.
 *
 * It knows exactly the constructs the pinned schemas of НОИ and НАП use: named
 * and inline types, sequences, `all`, restrictions and unions. Anything else
 * throws `UnsupportedOfficialSchema`, because a check that skipped what it did
 * not know would call a file valid without having looked.
 *
 * It reads the finished text, not the tree the writer held, so a mistake in
 * the writing is found too. `[]` means the file meets the schema. It does not
 * mean the authority takes it: only the authority can say so.
 */
import { readXml } from '@/lib/erp/saft/validator/xml';

const XS = 'http://www.w3.org/2001/XMLSchema';
const MAX_FINDINGS = 50;

export class UnsupportedOfficialSchema extends Error {}

export interface SchemaFinding {
    /** Where, by element and place in the file. Never the value: it may be a diagnosis. */
    readonly path: string;
    readonly code: 'UNKNOWN_ELEMENT' | 'MISSING_ELEMENT' | 'TOO_MANY' | 'WRONG_ORDER' | 'BAD_VALUE' | 'TEXT_NOT_ALLOWED' | 'NOT_WELL_FORMED';
}

interface Node {
    readonly kind: string;
    readonly attrs: ReadonlyMap<string, string>;
    readonly children: Node[];
}
type Check = (value: string) => boolean;
interface Item {
    readonly name: string;
    readonly min: number;
    readonly max: number;
    readonly type: Type;
}
type Type = { readonly kind: 'text'; readonly is: Check } | { readonly kind: 'parts'; readonly ordered: boolean; readonly items: readonly Item[] };
export interface OfficialSchema {
    readonly root: Item;
}

/** The reader knows UTF-8 alone. The text is decoded already, so what it says of its own encoding is dropped. */
const decoded = (text: string): string => text.replace(/^\uFEFF?<\?xml[^>]*\?>/, '');

const fail = (why: string): never => { throw new UnsupportedOfficialSchema(why); };

const NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;
const DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
function isDate(value: string): boolean {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (!m || m[1] === '0000') return false;
    const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
    const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    return day >= 1 && day <= (month === 2 && !leap ? 28 : (DAYS[month - 1] ?? 0));
}
const BUILTIN: Readonly<Record<string, Check>> = {
    string: () => true,
    integer: (v) => /^[+-]?\d+$/.test(v),
    positiveInteger: (v) => /^\+?0*[1-9]\d*$/.test(v),
    decimal: (v) => NUMBER.test(v),
    float: (v) => NUMBER.test(v),
    date: isDate,
};

function readTree(text: string): { readonly root: Node; readonly prefix: string } {
    const roots: Node[] = [];
    const stack: Node[] = [];
    let quiet = 0;
    let prefix = '';
    const fault = readXml(decoded(text), {
        open(name, attributes) {
            if (quiet > 0 || (stack.length > 0 && stack[stack.length - 1].kind === 'documentation')) { quiet += 1; return true; }
            if (name.ns !== XS) fail(`${name.local} is not an XML Schema element`);
            if (roots.length === 0) prefix = name.prefix;
            const node: Node = { kind: name.local, attrs: new Map(attributes.map((a) => [a.local, a.value])), children: [] };
            (stack.length > 0 ? stack[stack.length - 1].children : roots).push(node);
            stack.push(node);
            return true;
        },
        text() { /* only documentation holds any */ },
        close() { if (quiet > 0) quiet -= 1; else stack.pop(); },
    });
    if (fault || roots.length !== 1) return fail('the schema is not well-formed XML');
    return { root: roots[0], prefix };
}

const meaning = (n: Node): Node[] => n.children.filter((c) => c.kind !== 'annotation');
const only = (n: Node, ...allowed: string[]): void => {
    for (const a of n.attrs.keys()) if (!allowed.includes(a)) fail(`${n.kind} has the unknown attribute ${a}`);
};

/** `\d`, plain characters, sets and counts mean the same here as in XML Schema. */
const SAFE_PATTERN = /^(?:\\d|[A-Za-z0-9:-]|\[(?:[A-Za-z0-9]-[A-Za-z0-9]|[A-Za-z0-9])+\]|\{\d+(?:,\d*)?\})+$/;

export function compileOfficialSchema(text: string): OfficialSchema {
    const { root, prefix } = readTree(text);
    if (root.kind !== 'schema') fail('the root is not a schema');
    const named = new Map<string, Node>();
    for (const n of meaning(root)) if (n.kind !== 'element') named.set(n.attrs.get('name') ?? fail('a type has no name'), n);
    const done = new Map<string, Type>();

    function typeNamed(reference: string): Type {
        const [head, tail] = reference.includes(':') ? reference.split(':') : ['', reference];
        if (head === prefix && head !== '') return { kind: 'text', is: BUILTIN[tail] ?? fail(`the built-in type ${tail} is not known`) };
        const before = done.get(tail);
        if (before) return before;
        const node = named.get(tail) ?? fail(`the type ${tail} is missing`);
        const made = node.kind === 'simpleType' ? simple(node) : complex(node);
        done.set(tail, made);
        return made;
    }
    function textOf(reference: string): Check {
        const t = typeNamed(reference);
        return t.kind === 'text' ? t.is : fail(`${reference} is not a simple type`);
    }
    function simple(n: Node): Type & { kind: 'text' } {
        only(n, 'name');
        const [body, ...more] = meaning(n);
        if (!body || more.length > 0) return fail('a simple type has not exactly one body');
        if (body.kind === 'union') {
            only(body, 'memberTypes');
            const checks = [...(body.attrs.get('memberTypes') ?? '').split(/\s+/).filter(Boolean).map(textOf), ...meaning(body).map((c) => simple(c).is)];
            if (checks.length === 0) fail('a union has no members');
            return { kind: 'text', is: (v) => checks.some((c) => c(v)) };
        }
        if (body.kind !== 'restriction') return fail(`${body.kind} is not known in a simple type`);
        only(body, 'base');
        const inline = meaning(body).filter((f) => f.kind === 'simpleType');
        const base = body.attrs.get('base');
        const checks: Check[] = [base ? textOf(base) : inline.length === 1 ? simple(inline[0]).is : fail('a restriction has no base')];
        const values = new Set<string>();
        for (const f of meaning(body)) {
            if (f.kind === 'simpleType') continue;
            const value = f.attrs.get('value') ?? fail(`${f.kind} has no value`);
            const size = Number(value);
            switch (f.kind) {
                case 'enumeration': values.add(value); break;
                case 'pattern': {
                    if (!SAFE_PATTERN.test(value)) fail(`the pattern ${value} is not known`);
                    const re = new RegExp(`^(?:${value})$`);
                    checks.push((v) => re.test(v));
                    break;
                }
                case 'length': checks.push((v) => [...v].length === size); break;
                case 'minLength': checks.push((v) => [...v].length >= size); break;
                case 'maxLength': checks.push((v) => [...v].length <= size); break;
                case 'minInclusive': checks.push((v) => Number(v) >= size); break;
                case 'maxInclusive': checks.push((v) => Number(v) <= size); break;
                case 'minExclusive': checks.push((v) => Number(v) > size); break;
                case 'totalDigits': checks.push((v) => v.replace(/\D/g, '').replace(/^0+(?=\d)/, '').length <= size); break;
                case 'fractionDigits': checks.push((v) => (v.split('.')[1] ?? '').length <= size); break;
                default: fail(`the facet ${f.kind} is not known`);
            }
        }
        if (values.size > 0) checks.push((v) => values.has(v));
        return { kind: 'text', is: (v) => checks.every((c) => c(v)) };
    }
    function complex(n: Node): Type {
        only(n, 'name');
        const [body, ...more] = meaning(n);
        if (!body || more.length > 0) return fail('a complex type has not exactly one content model');
        if (body.kind !== 'sequence' && body.kind !== 'all') return fail(`${body.kind} is not known as a content model`);
        only(body, 'minOccurs');
        const optional = body.attrs.get('minOccurs') === '0';
        const items = meaning(body).map((c) => (c.kind === 'element' ? element(c) : fail(`${c.kind} is not known in a content model`)));
        return { kind: 'parts', ordered: body.kind === 'sequence', items: optional ? items.map((i) => ({ ...i, min: 0 })) : items };
    }
    function element(n: Node): Item {
        only(n, 'name', 'type', 'minOccurs', 'maxOccurs');
        const inline = meaning(n);
        const reference = n.attrs.get('type');
        if ((reference ? 1 : 0) + inline.length !== 1) fail(`${n.attrs.get('name')} has not exactly one type`);
        const max = n.attrs.get('maxOccurs') ?? '1';
        return {
            name: n.attrs.get('name') ?? fail('an element has no name'),
            min: Number(n.attrs.get('minOccurs') ?? '1'), max: max === 'unbounded' ? Number.POSITIVE_INFINITY : Number(max),
            type: reference ? typeNamed(reference) : inline[0].kind === 'simpleType' ? simple(inline[0]) : complex(inline[0]),
        };
    }
    // Every named type is compiled, so an unknown construct shows at once and not in the first file that meets it.
    for (const name of named.keys()) typeNamed(name);
    const roots = meaning(root).filter((n) => n.kind === 'element');
    return roots.length === 1 ? { root: element(roots[0]) } : fail('the schema has not exactly one root element');
}

interface Frame {
    readonly path: string;
    readonly type: Type;
    readonly counts: Map<string, number>;
    at: number;
    text: string;
}

export function checkAgainstSchema(schema: OfficialSchema, text: string): SchemaFinding[] {
    const findings: SchemaFinding[] = [];
    const say = (path: string, code: SchemaFinding['code']) => { if (findings.length < MAX_FINDINGS) findings.push({ path, code }); };
    const stack: Frame[] = [];
    let skipped = 0;
    const enter = (path: string, type: Type) => stack.push({ path, type, counts: new Map(), at: 0, text: '' });
    const fault = readXml(decoded(text), {
        open(name, attributes) {
            if (skipped > 0) { skipped += 1; return true; }
            const parent = stack[stack.length - 1];
            if (!parent) {
                if (name.local !== schema.root.name || name.ns !== '' || attributes.length > 0) { say(`/${name.local}`, 'UNKNOWN_ELEMENT'); skipped = 1; return true; }
                enter(`/${name.local}`, schema.root.type);
                return true;
            }
            const items = parent.type.kind === 'parts' ? parent.type.items : [];
            const place = items.findIndex((i) => i.name === name.local);
            if (place < 0 || name.ns !== '' || attributes.length > 0) { say(`${parent.path}/${name.local}`, 'UNKNOWN_ELEMENT'); skipped = 1; return true; }
            const count = (parent.counts.get(name.local) ?? 0) + 1;
            parent.counts.set(name.local, count);
            const path = `${parent.path}/${name.local}${items[place].max > 1 ? `[${count}]` : ''}`;
            if (count > items[place].max) say(path, 'TOO_MANY');
            if (parent.type.kind === 'parts' && parent.type.ordered) {
                if (place < parent.at) say(path, 'WRONG_ORDER');
                parent.at = Math.max(parent.at, place);
            }
            enter(path, items[place].type);
            return true;
        },
        text(value) { if (skipped === 0 && stack.length > 0) stack[stack.length - 1].text += value; },
        close() {
            if (skipped > 0) { skipped -= 1; return; }
            const f = stack.pop();
            if (!f) return;
            if (f.type.kind === 'text') { if (!f.type.is(f.text)) say(f.path, 'BAD_VALUE'); return; }
            if (f.text.trim() !== '') say(f.path, 'TEXT_NOT_ALLOWED');
            for (const i of f.type.items) if ((f.counts.get(i.name) ?? 0) < i.min) say(`${f.path}/${i.name}`, 'MISSING_ELEMENT');
        },
    });
    if (fault) say('/', 'NOT_WELL_FORMED');
    return findings;
}
