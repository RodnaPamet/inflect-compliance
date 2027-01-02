/**
 * НАП's file layout for form 1010 read into a small tree (Inflect Business
 * P35.2): each element with whether it may be left out, whether it repeats and
 * what text it takes. Pure. Only the script that prints
 * `schema-2025.generated.ts` and its test read the XSD itself; the app holds
 * the printed tree.
 *
 * It knows exactly the constructs `dec92` uses and refuses any other, so a new
 * year's layout with something new in it is read by a person first.
 */
import { attribute, XmlStream } from '@/lib/tabular/xml';

export type Dec92Text = 'text' | 'money' | 'whole' | 'yesno' | 'day';

export interface Dec92Node {
    readonly name: string;
    readonly optional?: true;
    readonly repeats?: true;
    readonly text?: Dec92Text;
    readonly min?: number;
    readonly max?: number;
    readonly children?: readonly Dec92Node[];
}

interface Raw { readonly tag: string; readonly attributes: ReadonlyMap<string, string>; readonly children: Raw[] }

const TEXTS: Readonly<Record<string, Dec92Text>> = {
    'xs:string': 'text', 'xs:float': 'money', 'xs:decimal': 'money', 'xs:int': 'whole', 'xs:integer': 'whole', 'xs:boolean': 'yesno', 'xs:date': 'day',
};
/** Limits this reading leaves out: none of them stands on a part that is written. */
const NOT_KEPT = ['enumeration', 'totalDigits', 'minInclusive', 'maxInclusive', 'annotation'];

const ATTRIBUTES = ['name', 'type', 'base', 'value', 'minOccurs', 'maxOccurs'];

function rawTree(source: string): Raw {
    const root: Raw = { tag: '', attributes: new Map(), children: [] };
    const open: Raw[] = [root];
    const stream = new XmlStream({
        open(name, tag) {
            const given = ATTRIBUTES.flatMap((a) => { const v = attribute(tag, a); return v === undefined ? [] : [[a, v] as const]; });
            const node: Raw = { tag: name, attributes: new Map(given), children: [] };
            open[open.length - 1].children.push(node);
            open.push(node);
        },
        close() { open.pop(); },
        text() {},
    });
    stream.push(source);
    stream.end();
    return root.children[0];
}

/** The named top elements of a layout as a tree, in the layout's own order. */
export function dec92Tree(source: string, parts: readonly string[]): readonly Dec92Node[] {
    const schema = rawTree(source);
    const named = new Map(schema.children.filter((c) => c.tag !== 'element' && c.attributes.has('name')).map((c) => [c.attributes.get('name') as string, c]));
    const one = (of: Raw, tag: string) => of.children.find((c) => c.tag === tag);

    function simple(type: Raw): Pick<Dec92Node, 'text' | 'min' | 'max'> {
        const restriction = one(type, 'restriction');
        const base = restriction?.attributes.get('base') ?? '';
        const under = named.get(base);
        const { text, ...limits }: { text?: Dec92Text; min?: number; max?: number } = under ? simple(under) : { text: TEXTS[base] };
        if (!restriction || !text) throw new Error('The layout has a text type this does not read.');
        for (const facet of restriction.children) {
            const value = Number(facet.attributes.get('value'));
            if (facet.tag === 'minLength') { if (value > 0) limits.min = value; }
            else if (facet.tag === 'maxLength') limits.max = value;
            else if (facet.tag === 'length') { limits.min = value; limits.max = value; }
            else if (!NOT_KEPT.includes(facet.tag)) throw new Error(`The layout has a limit this does not read: ${facet.tag}.`);
        }
        return { text, ...limits };
    }

    function node(element: Raw): Dec92Node {
        const typeName = element.attributes.get('type');
        const type = typeName === undefined ? one(element, 'complexType') ?? one(element, 'simpleType') : named.get(typeName);
        const optional = element.attributes.get('minOccurs') === '0';
        const repeats = element.attributes.get('maxOccurs') === 'unbounded';
        const head = { name: element.attributes.get('name') as string, ...(optional ? { optional } as const : {}), ...(repeats ? { repeats } as const : {}) };
        if (!type) {
            const text = TEXTS[typeName ?? ''];
            if (!text) throw new Error(`The layout has a type this does not read: ${typeName ?? head.name}.`);
            return { ...head, text };
        }
        if (type.tag === 'simpleType') return { ...head, ...simple(type) };
        const groups = type.children.filter((c) => c.tag !== 'annotation');
        if (groups.length !== 1 || !['all', 'sequence'].includes(groups[0].tag)) throw new Error(`The layout has a group this does not read: ${head.name}.`);
        return { ...head, children: groups[0].children.filter((c) => c.tag === 'element').map(node) };
    }

    const top = schema.children.find((c) => c.tag === 'element');
    const all = top ? one(one(top, 'complexType') as Raw, 'all')?.children ?? [] : [];
    return all.filter((c) => c.tag === 'element' && parts.includes(c.attributes.get('name') ?? '')).map(node);
}

/** The parts Inflect writes. The others are typed on НАП's portal. */
export const DEC92_PARTS = ['part13', 'part4', 'part5', 'part8'] as const;

/** The module `schema-2025.generated.ts` is made of. */
export function printDec92Tree(tree: readonly Dec92Node[], from: { readonly file: string; readonly sha256: string; readonly constant: string }): string {
    const show = (n: Dec92Node, depth: number): string => {
        const pad = '    '.repeat(depth);
        const facts = [`name: '${n.name}'`, n.optional && 'optional: true', n.repeats && 'repeats: true', n.text && `text: '${n.text}'`, n.min !== undefined && `min: ${n.min}`, n.max !== undefined && `max: ${n.max}`]
            .filter(Boolean).join(', ');
        return n.children ? `${pad}{ ${facts}, children: [\n${n.children.map((c) => show(c, depth + 1)).join('')}${pad}] },\n` : `${pad}{ ${facts} },\n`;
    };
    return `/**
 * GENERATED from НАП's \`${from.file}\` (SHA-256
 * \`${from.sha256}\`) by
 * \`npx tsx scripts/erp-cit-schema.ts\`. A test prints it again from the file and
 * compares. Do not edit.
 */
import type { Dec92Node } from './xsd-tree';

export const ${from.constant}: readonly Dec92Node[] = [
${tree.map((n) => show(n, 1)).join('')}];
`;
}
