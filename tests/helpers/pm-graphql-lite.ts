/**
 * Just enough GraphQL to answer the queries the Linear reader writes by hand, and
 * to count what they cost (Islestone module A40a): a parser of one query, an
 * executor over plain records, and Linear's published complexity rule. A field the
 * records do not hold is an error, as it would be at Linear.
 */
export interface Field {
    name: string;
    args: Record<string, unknown>;
    fields: Field[];
}

/** Parse one `query Name(...) { … }`, its variables put in. */
export function parseQuery(text: string, variables: Record<string, unknown> = {}): Field[] {
    const tokens = text.match(/[A-Za-z_]\w*|\$\w+|\d+|"[^"]*"|[{}():,!\[\]]/g) ?? [];
    let i = 0;
    const take = (want?: string): string => {
        const t = tokens[i++];
        if (t === undefined || (want !== undefined && t !== want)) throw new Error(`Syntax error: expected ${want ?? 'a token'}, found ${t}`);
        return t;
    };
    const value = (): unknown => {
        const t = take();
        if (t.startsWith('$')) return variables[t.slice(1)];
        if (t === '{') {
            const out: Record<string, unknown> = {};
            while (tokens[i] !== '}') {
                const key = take();
                take(':');
                out[key] = value();
                if (tokens[i] === ',') i++;
            }
            take('}');
            return out;
        }
        if (t === 'true' || t === 'false') return t === 'true';
        return /^\d+$/.test(t) ? Number(t) : t.replaceAll('"', '');
    };
    const selection = (): Field[] => {
        take('{');
        const out: Field[] = [];
        while (tokens[i] !== '}') {
            const field: Field = { name: take(), args: {}, fields: [] };
            if (tokens[i] === '(') {
                take('(');
                while (tokens[i] !== ')') {
                    const key = take();
                    take(':');
                    field.args[key] = value();
                    if (tokens[i] === ',') i++;
                }
                take(')');
            }
            if (tokens[i] === '{') field.fields = selection();
            out.push(field);
        }
        take('}');
        return out;
    };
    take('query');
    while (tokens[i] !== '{') i++;
    return selection();
}

type Row = Record<string, unknown>;

/** Answer a selection from records: a connection (a selection with `nodes`) paged from its array, anything else as it stands. */
export function answer(record: Row, fields: readonly Field[]): Row {
    const out: Row = {};
    for (const f of fields) {
        if (!(f.name in record)) throw new Error(`Cannot query field "${f.name}"`);
        const held = record[f.name];
        const rows = typeof held === 'function' ? (held as (args: Record<string, unknown>) => unknown)(f.args) : held;
        if (f.fields.length === 0) {
            if (rows !== null && typeof rows === 'object' && !Array.isArray(rows)) throw new Error(`Field "${f.name}" must have a selection of subfields`);
            out[f.name] = rows;
        } else if (rows === null) out[f.name] = null;
        else if (Array.isArray(rows)) {
            const nodes = f.fields.find((x) => x.name === 'nodes');
            if (!nodes) {
                out[f.name] = rows.map((r) => answer(r as Row, f.fields));
                continue;
            }
            const first = Number(f.args.first ?? 50);
            if (first > 250) throw new Error('Argument Validation Error');
            const from = f.args.after ? Number(String(f.args.after).slice(1)) : 0;
            const to = from + first;
            out[f.name] = { nodes: rows.slice(from, to).map((r) => answer(r as Row, nodes.fields)), pageInfo: { hasNextPage: to < rows.length, endCursor: `c${Math.min(to, rows.length)}` } };
        } else out[f.name] = answer(rows as Row, f.fields);
    }
    return out;
}

/** What a query costs: 0.1 a property, 1 an object, a connection's children times its page, rounded up. */
export function complexityOf(fields: readonly Field[]): number {
    const cost = (list: readonly Field[]): number =>
        list.reduce((sum, f) => {
            if (f.fields.length === 0) return sum + 0.1;
            if (f.fields.some((x) => x.name === 'nodes')) return sum + 1 + Number(f.args.first ?? 50) * cost(f.fields.filter((x) => x.name === 'nodes')) + cost(f.fields.filter((x) => x.name !== 'nodes'));
            return sum + 1 + cost(f.fields);
        }, 0);
    return Math.ceil(cost(fields));
}
