/**
 * A module's owner export against the schema: which models and columns its shapes read
 * (Islestone module 8.3a, shared with ERP's by #6956).
 *
 * An export that quietly misses a table is found by the one person who needed it, after the
 * workspace is gone. So a new model, or a new column of an exported model, has to be in a
 * shape or left out with a reason. The export reads with the selects of its shapes file, so
 * the selects are what is walked, relation by relation, against the schema's files.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

const SCHEMA_DIR = 'prisma/schema';

interface Column {
    readonly type: string;
    readonly dateOnly: boolean;
}
export interface SchemaModel {
    readonly name: string;
    /** `@@schema("…")`. */
    readonly database: string;
    readonly columns: Map<string, Column>;
    /** Relation field → the model it leads to. */
    readonly relations: Map<string, string>;
}

export function readSchemaModels(): Map<string, SchemaModel> {
    const files = fs.readdirSync(SCHEMA_DIR).filter((f) => f.endsWith('.prisma'));
    const blocks = files.flatMap((file) => [...fs.readFileSync(path.join(SCHEMA_DIR, file), 'utf8').matchAll(/^model (\w+) \{\n([\s\S]*?)^\}/gm)].map((m) => ({ name: m[1]!, body: m[2]! })));
    const names = new Set(blocks.map((b) => b.name));
    return new Map(
        blocks.map(({ name, body }) => {
            const columns = new Map<string, Column>();
            const relations = new Map<string, string>();
            for (const line of body.split('\n').map((l) => l.trim())) {
                if (line === '' || line.startsWith('//') || line.startsWith('@@')) continue;
                const [field, type] = line.split(/\s+/) as [string, string];
                const bare = type.replace(/[?[\]]/g, '');
                if (names.has(bare)) relations.set(field, bare);
                else columns.set(field, { type: bare, dateOnly: line.includes('@db.Date') });
            }
            return [name, { name, database: /@@schema\("(\w+)"\)/.exec(body)?.[1] ?? '', columns, relations }];
        }),
    );
}

export interface LeftOut {
    readonly models: Readonly<Record<string, string>>;
    readonly columnsEverywhere: readonly string[];
    readonly columns: Readonly<Record<string, Readonly<Record<string, string>>>>;
}

interface CoverageOf {
    /** The file with `export const TEAM = {…} satisfies Prisma.TeamSelect;`, and what it exports. */
    readonly shapesFile: string;
    readonly shapes: object;
    /** Whether a model is the module's own. */
    readonly own: (model: SchemaModel) => boolean;
    readonly leftOut: LeftOut;
}

export function exportCoverage({ shapesFile, shapes, own, leftOut }: CoverageOf) {
    const schema = readSchemaModels();
    const models = [...schema.values()].filter(own).map((m) => m.name);
    const roots = [...fs.readFileSync(shapesFile, 'utf8').matchAll(/^export const (\w+) = \{[\s\S]*?\} satisfies Prisma\.(\w+)Select;/gm)].map((m) => ({ shape: m[1]!, model: m[2]! }));

    /** Every column a select reads: of which model, and inside which relation. */
    const reads: { readonly model: string; readonly column: string; readonly within: string }[] = [];
    /** Every relation a select follows, `<Model>.<relation>`, and the model it leads to. */
    const under = new Map<string, string>();
    const walk = (model: string, select: Record<string, unknown>, within: string): void => {
        for (const [field, value] of Object.entries(select)) {
            const to = schema.get(model)!.relations.get(field);
            if (to) {
                under.set(`${model}.${field}`, to);
                walk(to, (value as { select: Record<string, unknown> }).select, field);
            } else reads.push({ model, column: field, within });
        }
    };
    for (const { shape, model } of roots) walk(model, (shapes as Record<string, Record<string, unknown>>)[shape]!, '');
    const exported = new Map<string, Set<string>>();
    for (const { model, column } of reads) exported.set(model, (exported.get(model) ?? new Set()).add(column));

    return {
        models,
        roots,
        exported,
        under,
        /** Models in neither list, in both, and names of no model any more. */
        modelFaults: () => ({
            undecided: models.filter((m) => !exported.has(m) && !(m in leftOut.models)),
            both: models.filter((m) => exported.has(m) && m in leftOut.models),
            gone: Object.keys(leftOut.models).filter((m) => !models.includes(m)),
        }),
        /** The same of the columns of every exported model. */
        columnFaults: () => {
            const undecided: string[] = [];
            const both: string[] = [];
            const gone = Object.keys(leftOut.columns).filter((m) => !exported.has(m));
            for (const model of models.filter((m) => exported.has(m))) {
                const read = exported.get(model)!;
                const left = leftOut.columns[model] ?? {};
                const columns = schema.get(model)!.columns;
                for (const column of columns.keys()) {
                    const isLeft = leftOut.columnsEverywhere.includes(column) || column in left;
                    if (read.has(column) && isLeft) both.push(`${model}.${column}`);
                    if (!read.has(column) && !isLeft) undecided.push(`${model}.${column}`);
                }
                gone.push(...Object.keys(left).filter((c) => !columns.has(c)).map((c) => `${model}.${c}`));
            }
            return { undecided, both, gone };
        },
        /** Dates that would be written with a time, and instants without one. */
        dateFaults: (dateOnly: ReadonlySet<string>, instants: ReadonlySet<string> = new Set()) =>
            reads
                .filter(({ model, column, within }) => {
                    const of = schema.get(model)!.columns.get(column);
                    return of?.type === 'DateTime' && (dateOnly.has(column) && !instants.has(`${within}.${column}`)) !== of.dateOnly;
                })
                .map(({ model, column, within }) => `${model}.${column} in ${within || 'its own row'}`),
        columnsLike: (pattern: RegExp) => [...exported].flatMap(([model, columns]) => [...columns].filter((c) => pattern.test(c)).map((c) => `${model}.${c}`)),
        typeOf: (model: string, column: string) => schema.get(model)?.columns.get(column)?.type,
    };
}
