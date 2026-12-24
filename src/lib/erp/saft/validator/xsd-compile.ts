/**
 * Compiles НАП's schema, and nothing broader.
 *
 * It knows exactly the constructs that schema uses. Anything else, an unknown
 * element, attribute, facet, type or number of repeats, throws
 * `UnsupportedSchema`: a validator that skipped what it did not know would call
 * a file valid without having looked. The whole schema is compiled at once, so
 * an unknown construct shows on the first run, not on the first file that
 * happens to reach it.
 */
import { contentModel, UnsupportedSchema } from './xsd-model';
import type { Builtin, CompiledSchema, ElementDeclaration, Facets, Particle, SchemaType, SimpleType } from './xsd-model';
import { readXml } from './xml';

const XS = 'http://www.w3.org/2001/XMLSchema';
const BUILTINS: ReadonlySet<string> = new Set<Builtin>(['string', 'decimal', 'integer', 'nonNegativeInteger', 'date', 'time', 'anyURI']);
const NUMBERS: ReadonlySet<Builtin> = new Set<Builtin>(['decimal', 'integer', 'nonNegativeInteger']);
const NO_FACETS: Facets = {
    enumeration: null, pattern: null, length: null, maxLength: null,
    totalDigits: null, fractionDigits: null, minInclusive: null, maxInclusive: null,
};
/** Only patterns that mean the same in XML Schema and here: literals, digits, plain sets and counts. */
const SAFE_PATTERN = /^(?:[A-Za-z0-9]|\[(?:[A-Za-z0-9]-[A-Za-z0-9]|[A-Za-z0-9])+\]|\{[0-9]+(?:,[0-9]+)?\})+$/;

type Node = { readonly kind: string; readonly attributes: ReadonlyMap<string, string>; readonly children: Node[] };

/** The schema as a tree, with the namespaces its root declares. */
function readSchema(text: string): { root: Node; prefixes: ReadonlyMap<string, string> } {
    const prefixes = new Map<string, string>();
    const roots: Node[] = [];
    const stack: Node[] = [];
    let foreign = 0;
    const fault = readXml(text, {
        open(name, attributes, declared) {
            const documentation = stack.length > 0 && stack[stack.length - 1].kind === 'documentation';
            if (foreign > 0 || documentation) {
                foreign += 1;
                return true;
            }
            for (const one of declared) {
                if (/\s/.test(one.ns)) throw new UnsupportedSchema('A namespace name in the schema holds a space.');
                if (roots.length > 0) throw new UnsupportedSchema('A namespace is declared below the root of the schema.');
                prefixes.set(one.prefix, one.ns);
            }
            if (name.ns !== XS) throw new UnsupportedSchema(`${name.local} is not an XML Schema element.`);
            const node: Node = {
                kind: name.local,
                attributes: new Map(attributes.map((one) => [one.prefix === '' ? one.local : `${one.prefix}:${one.local}`, one.value])),
                children: [],
            };
            (stack.length > 0 ? stack[stack.length - 1].children : roots).push(node);
            stack.push(node);
            return true;
        },
        text(value) {
            const inside = stack[stack.length - 1];
            if (foreign === 0 && inside.kind !== 'documentation' && value.trim() !== '') throw new UnsupportedSchema('There is loose text in the schema.');
        },
        close() {
            if (foreign > 0) foreign -= 1;
            else stack.pop();
        },
    });
    if (fault) throw new UnsupportedSchema(`The schema is not well-formed XML: ${fault.detail}`);
    return { root: roots[0], prefixes };
}

/** The children that carry meaning; every attribute must be one of those named. */
function open(node: Node, allowed: readonly string[], children: readonly string[]): Node[] {
    for (const name of node.attributes.keys()) {
        if (!allowed.includes(name)) throw new UnsupportedSchema(`${node.kind} has the unknown attribute ${name}.`);
    }
    const kept = node.children.filter((child) => child.kind !== 'annotation');
    for (const child of kept) {
        if (!children.includes(child.kind)) throw new UnsupportedSchema(`${node.kind} holds the unknown construct ${child.kind}.`);
    }
    return kept;
}

const wholeNumber = (value: string, what: string): number => {
    if (!/^[0-9]{1,6}$/.test(value)) throw new UnsupportedSchema(`${what} has the unknown value ${value}.`);
    return Number(value);
};

class Compiler {
    private readonly target: string;
    private readonly elementNodes = new Map<string, Node>();
    private readonly typeNodes = new Map<string, Node>();
    private readonly globals = new Map<string, ElementDeclaration>();
    private readonly types = new Map<string, SchemaType>();
    private readonly building = new Set<string>();
    private readonly later: (() => void)[] = [];
    private readonly repeated = new Set<string>();

    constructor(private readonly root: Node, private readonly prefixes: ReadonlyMap<string, string>) {
        if (root.kind !== 'schema') throw new UnsupportedSchema('The root of the schema is not xs:schema.');
        const top = open(root, ['attributeFormDefault', 'elementFormDefault', 'id', 'targetNamespace', 'version', 'xml:lang'], ['element', 'complexType', 'simpleType']);
        this.target = root.attributes.get('targetNamespace') ?? '';
        if (this.target === '' || root.attributes.get('elementFormDefault') !== 'qualified') {
            throw new UnsupportedSchema('The schema does not put its elements in its own namespace.');
        }
        for (const node of top) {
            const name = node.attributes.get('name');
            const table = node.kind === 'element' ? this.elementNodes : this.typeNodes;
            if (!name || table.has(name)) throw new UnsupportedSchema(`A ${node.kind} has no name, or one already used.`);
            table.set(name, node);
        }
    }

    compile(): CompiledSchema {
        for (const name of this.elementNodes.keys()) this.globals.set(name, { name, type: { kind: 'any' } });
        for (const [name, node] of this.elementNodes) {
            const declaration = this.globals.get(name);
            if (declaration) this.fillType(declaration, node, ['name', 'type']);
        }
        for (const name of this.typeNodes.keys()) this.namedType(name);
        for (let job = this.later.shift(); job; job = this.later.shift()) job();
        return { namespace: this.target, globals: this.globals, repeated: this.repeated };
    }

    private reference(value: string): { ns: string; local: string } {
        const parts = value.split(':');
        const ns = parts.length === 2 ? this.prefixes.get(parts[0]) : this.prefixes.get('');
        if (parts.length > 2 || ns === undefined) throw new UnsupportedSchema(`The reference ${value} leads nowhere.`);
        return { ns, local: parts[parts.length - 1] };
    }

    /** Later, because two types may name each other. */
    private fillType(declaration: ElementDeclaration, node: Node, allowed: readonly string[]): void {
        const [inline, ...more] = open(node, allowed, ['complexType', 'simpleType']);
        const named = node.attributes.get('type');
        if (more.length > 0 || (inline && named)) throw new UnsupportedSchema(`${declaration.name} has two types.`);
        if (!inline && !named) return;
        this.later.push(() => {
            declaration.type = inline ? this.type(inline, []) : this.typeOf(named ?? '');
        });
    }

    private typeOf(value: string): SchemaType {
        const { ns, local } = this.reference(value);
        if (ns === XS) {
            if (!BUILTINS.has(local)) throw new UnsupportedSchema(`The built-in type ${local} is not known.`);
            return { kind: 'simple', builtin: local as Builtin, facets: [] };
        }
        if (ns !== this.target) throw new UnsupportedSchema(`The type ${value} is in another namespace.`);
        return this.namedType(local);
    }

    private namedType(name: string): SchemaType {
        const known = this.types.get(name);
        if (known) return known;
        const node = this.typeNodes.get(name);
        if (!node || this.building.has(name)) throw new UnsupportedSchema(`The type ${name} is missing, or built on itself.`);
        this.building.add(name);
        const type = this.type(node, ['name']);
        this.building.delete(name);
        this.types.set(name, type);
        return type;
    }

    private type(node: Node, allowed: readonly string[]): SchemaType {
        if (node.kind === 'simpleType') return this.simpleType(node, allowed);
        const model = contentModel(this.content(node, allowed));
        for (const name of model.repeated) this.repeated.add(name);
        return { kind: 'complex', model };
    }

    /** A complex type as one particle; an extension is its base followed by its own part. */
    private content(node: Node, allowed: readonly string[]): Particle {
        const [body, ...more] = open(node, allowed, ['sequence', 'choice', 'complexContent']);
        if (!body || more.length > 0) throw new UnsupportedSchema('A complex type does not hold exactly one content model.');
        if (body.kind !== 'complexContent') return this.particle(body);
        const [derived, ...others] = open(body, [], ['extension', 'restriction']);
        const base = derived?.attributes.get('base');
        if (!derived || !base || others.length > 0) throw new UnsupportedSchema('A derived type names no base.');
        const [own, ...rest] = open(derived, ['base'], ['sequence', 'choice']);
        if (!own || rest.length > 0) throw new UnsupportedSchema('A derived type does not hold exactly one content model.');
        if (derived.kind === 'restriction') return this.particle(own);
        const { ns, local } = this.reference(base);
        const parent = ns === this.target ? this.typeNodes.get(local) : undefined;
        if (!parent || parent.kind !== 'complexType' || this.building.has(`base:${local}`)) {
            throw new UnsupportedSchema(`The base type ${base} is missing, or built on itself.`);
        }
        this.building.add(`base:${local}`);
        const inherited = this.content(parent, ['name']);
        this.building.delete(`base:${local}`);
        return { kind: 'sequence', min: 1, many: false, items: [inherited, this.particle(own)] };
    }

    private particle(node: Node): Particle {
        const min = node.attributes.get('minOccurs') ?? '1';
        const max = node.attributes.get('maxOccurs') ?? '1';
        if ((min !== '0' && min !== '1') || (max !== '1' && max !== 'unbounded')) {
            throw new UnsupportedSchema(`${node.kind} occurs ${min} to ${max} times, which is not known.`);
        }
        const occurs = { min: min === '0' ? 0 : 1, many: max === 'unbounded' } as const;
        if (node.kind !== 'element') {
            const items = open(node, ['minOccurs', 'maxOccurs'], ['element', 'sequence', 'choice']);
            return { ...occurs, kind: node.kind === 'choice' ? 'choice' : 'sequence', items: items.map((item) => this.particle(item)) };
        }
        const reference = node.attributes.get('ref');
        if (reference !== undefined) {
            open(node, ['ref', 'minOccurs', 'maxOccurs'], []);
            const { ns, local } = this.reference(reference);
            const element = ns === this.target ? this.globals.get(local) : undefined;
            if (!element) throw new UnsupportedSchema(`The element ${reference} is not declared.`);
            return { ...occurs, kind: 'element', element };
        }
        const name = node.attributes.get('name');
        if (!name) throw new UnsupportedSchema('An element has neither a name nor a reference.');
        const element: ElementDeclaration = { name, type: { kind: 'any' } };
        this.fillType(element, node, ['name', 'type', 'minOccurs', 'maxOccurs']);
        return { ...occurs, kind: 'element', element };
    }

    private simpleType(node: Node, allowed: readonly string[]): SimpleType {
        const [body, ...more] = open(node, allowed, ['restriction']);
        const base = body?.attributes.get('base');
        if (!body || !base || more.length > 0) throw new UnsupportedSchema('A simple type is not one restriction of a named type.');
        const parent = this.typeOf(base);
        if (parent.kind !== 'simple') throw new UnsupportedSchema(`A simple type restricts ${base}, which is not one.`);
        const { builtin } = parent;
        const facets = { ...NO_FACETS } as { -readonly [K in keyof Facets]: Facets[K] };
        const values = new Set<string>();
        const seen = new Set<string>();
        for (const facet of open(body, ['base'], Object.keys(NO_FACETS))) {
            open(facet, ['value'], []);
            const value = facet.attributes.get('value');
            if (value === undefined || (facet.kind !== 'enumeration' && seen.has(facet.kind))) {
                throw new UnsupportedSchema(`The facet ${facet.kind} has no value, or is given twice.`);
            }
            seen.add(facet.kind);
            const numeric = NUMBERS.has(builtin);
            switch (facet.kind) {
                case 'enumeration':
                    if (builtin !== 'string') throw new UnsupportedSchema(`A list of values on ${builtin} is not known.`);
                    values.add(value);
                    break;
                case 'pattern':
                    if (!SAFE_PATTERN.test(value)) throw new UnsupportedSchema(`The pattern ${value} is not known.`);
                    facets.pattern = new RegExp(`^(?:${value})$`);
                    break;
                case 'length':
                case 'maxLength':
                    if (builtin !== 'string' && builtin !== 'anyURI') throw new UnsupportedSchema(`A length on ${builtin} is not known.`);
                    facets[facet.kind] = wholeNumber(value, facet.kind);
                    break;
                case 'totalDigits':
                case 'fractionDigits':
                    if (!numeric) throw new UnsupportedSchema(`${facet.kind} on ${builtin} is not known.`);
                    facets[facet.kind] = wholeNumber(value, facet.kind);
                    break;
                case 'minInclusive':
                case 'maxInclusive':
                    if (!numeric || !/^-?[0-9]+(?:\.[0-9]+)?$/.test(value)) throw new UnsupportedSchema(`${facet.kind} ${value} is not known.`);
                    facets[facet.kind] = value;
                    break;
                default:
                    throw new UnsupportedSchema(`The facet ${facet.kind} is not known.`);
            }
        }
        if (values.size > 0) facets.enumeration = values;
        return { kind: 'simple', builtin, facets: [...parent.facets, facets] };
    }
}

/** Throws `UnsupportedSchema` rather than leave anything out. */
export function compileSchema(text: string): CompiledSchema {
    const { root, prefixes } = readSchema(text);
    return new Compiler(root, prefixes).compile();
}
