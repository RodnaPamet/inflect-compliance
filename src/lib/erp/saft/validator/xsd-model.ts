/**
 * What a compiled schema looks like, and how a content model becomes a table
 * of allowed next elements.
 *
 * A sequence with optional and repeated parts is a small regular expression
 * over element names. Laid out by positions (Glushkov's construction) it says,
 * after each element, exactly which may follow: one look-up per element however
 * large the file, and a precise "expected" list when the look-up fails.
 */

/** The schema uses something this validator does not know. Never guessed at. */
export class UnsupportedSchema extends Error {}

export type Facets = {
    readonly enumeration: ReadonlySet<string> | null;
    readonly pattern: RegExp | null;
    readonly length: number | null;
    readonly maxLength: number | null;
    readonly totalDigits: number | null;
    readonly fractionDigits: number | null;
    readonly minInclusive: string | null;
    readonly maxInclusive: string | null;
};
export type Builtin = 'string' | 'decimal' | 'integer' | 'nonNegativeInteger' | 'date' | 'time' | 'anyURI';
/** One set of facets per restriction, from the base down: a value meets every one. */
export type SimpleType = { readonly kind: 'simple'; readonly builtin: Builtin; readonly facets: readonly Facets[] };
/** An element the schema gives no type: its content is free. */
export type AnyType = { readonly kind: 'any' };
export type ComplexType = { readonly kind: 'complex'; readonly model: ContentModel };
export type SchemaType = SimpleType | AnyType | ComplexType;

/** `type` is filled in after every name is known: types refer to each other. */
export type ElementDeclaration = { readonly name: string; type: SchemaType };

export type Particle = { readonly min: 0 | 1; readonly many: boolean } & (
    | { readonly kind: 'element'; readonly element: ElementDeclaration }
    | { readonly kind: 'sequence' | 'choice'; readonly items: readonly Particle[] }
);

export type ContentModel = {
    /** State 0 is the start; state n is "element n was the last one". */
    readonly next: readonly ReadonlyMap<string, number>[];
    readonly complete: readonly boolean[];
    readonly elements: readonly (ElementDeclaration | null)[];
    readonly byName: ReadonlyMap<string, ElementDeclaration>;
    readonly repeated: ReadonlySet<string>;
    /** Elements the format demands wherever their parent (or their branch of a choice) is used. */
    readonly mandatory: ReadonlySet<string>;
};

export type CompiledSchema = {
    readonly namespace: string;
    readonly globals: ReadonlyMap<string, ElementDeclaration>;
    /** Element names that can occur more than once somewhere: they carry an index in a path. */
    readonly repeated: ReadonlySet<string>;
};

type Fragment = { empty: boolean; first: number[]; last: number[] };

export function contentModel(root: Particle): ContentModel {
    const elements: (ElementDeclaration | null)[] = [null];
    const follow: Set<number>[] = [new Set()];
    const repeated = new Set<string>();
    const mandatory = new Set<string>();

    const visit = (particle: Particle, inRepeat: boolean): Fragment => {
        const many = inRepeat || particle.many;
        let part: Fragment;
        if (particle.kind === 'element') {
            const position = elements.push(particle.element) - 1;
            follow.push(new Set());
            if (many) repeated.add(particle.element.name);
            if (particle.min === 1) mandatory.add(particle.element.name);
            part = { empty: false, first: [position], last: [position] };
        } else if (particle.kind === 'choice') {
            const branches = particle.items.map((item) => visit(item, many));
            part = {
                empty: branches.length === 0 || branches.some((one) => one.empty),
                first: branches.flatMap((one) => one.first),
                last: branches.flatMap((one) => one.last),
            };
        } else {
            part = { empty: true, first: [], last: [] };
            for (const item of particle.items) {
                const following = visit(item, many);
                for (const from of part.last) following.first.forEach((to) => follow[from].add(to));
                part = {
                    empty: part.empty && following.empty,
                    first: part.empty ? [...part.first, ...following.first] : part.first,
                    last: following.empty ? [...part.last, ...following.last] : following.last,
                };
            }
        }
        if (particle.many) for (const from of part.last) part.first.forEach((to) => follow[from].add(to));
        return particle.min === 0 ? { ...part, empty: true } : part;
    };

    const whole = visit(root, false);
    whole.first.forEach((to) => follow[0].add(to));
    const last = new Set(whole.last);

    const byName = new Map<string, ElementDeclaration>();
    for (const element of elements) if (element) byName.set(element.name, element);
    const next = follow.map((positions) => {
        const table = new Map<string, number>();
        for (const position of [...positions].sort((a, b) => a - b)) {
            const name = elements[position]?.name ?? '';
            if (table.has(name)) throw new UnsupportedSchema(`Two places in one content model can take ${name}.`);
            table.set(name, position);
        }
        return table;
    });
    return { next, complete: elements.map((_, state) => (state === 0 ? whole.empty : last.has(state))), elements, byName, repeated, mandatory };
}
