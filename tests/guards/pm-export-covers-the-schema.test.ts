/**
 * Islestone module 8.3a: every table and every column of the PM module is either in the
 * module's export or named, with the reason, in `src/lib/pm/export/left-out.ts`.
 *
 * An export that quietly misses a table is found by the one person who needed it, after
 * the workspace is gone. So a new model, or a new column of a model that is exported,
 * fails here until somebody has decided about it.
 *
 * The export reads with the selects of `src/lib/pm/export/shapes.ts`, so the selects are
 * what is walked, relation by relation, against the schema's files.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import { PM_EXPORT_KINDS } from '@/lib/modules/pm/exports';
import { COLUMNS_LEFT_OUT, COLUMNS_LEFT_OUT_EVERYWHERE, MODELS_LEFT_OUT } from '@/lib/pm/export/left-out';
import * as shapes from '@/lib/pm/export/shapes';

const SCHEMA_DIR = 'prisma/schema';
const SHAPES = 'src/lib/pm/export/shapes.ts';
const READER = 'src/app-layer/usecases/pm/owner-export.ts';

interface Column {
    readonly type: string;
    readonly dateOnly: boolean;
}
interface Model {
    readonly pm: boolean;
    readonly columns: Map<string, Column>;
    /** Relation field → the model it leads to. */
    readonly relations: Map<string, string>;
}

function readSchema(): Map<string, Model> {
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
            return [name, { pm: /@@schema\("pm"\)/.test(body), columns, relations }];
        }),
    );
}

const schema = readSchema();
const pmModels = [...schema].filter(([, m]) => m.pm).map(([name]) => name);

/** `export const TEAM = {…} satisfies Prisma.TeamSelect`: the shape and the model it is of. */
const shapesSource = fs.readFileSync(SHAPES, 'utf8');
const roots = [...shapesSource.matchAll(/^export const (\w+) = \{[\s\S]*?\} satisfies Prisma\.(\w+)Select;/gm)].map((m) => ({ shape: m[1]!, model: m[2]! }));

/** What the selects read of each model. */
function exportedColumns(): Map<string, Set<string>> {
    const out = new Map<string, Set<string>>();
    const walk = (model: string, select: Record<string, unknown>): void => {
        const read = out.get(model) ?? new Set<string>();
        out.set(model, read);
        for (const [field, value] of Object.entries(select)) {
            const to = schema.get(model)!.relations.get(field);
            if (to) walk(to, (value as { select: Record<string, unknown> }).select);
            else read.add(field);
        }
    };
    for (const { shape, model } of roots) walk(model, (shapes as unknown as Record<string, Record<string, unknown>>)[shape]!);
    return out;
}
const exported = exportedColumns();

describe('the PM module export against the schema', () => {
    it('finds the schema, the shapes and what they read', () => {
        expect(pmModels.length).toBeGreaterThan(100);
        expect(roots.length).toBeGreaterThan(45);
        expect(exported.get('WorkItem')!.has('description')).toBe(true);
        expect(exported.get('ChecklistCheck')!.has('guidanceText')).toBe(true);
    });

    it('has every model of the module in the export or left out with a reason, never both', () => {
        const undecided = pmModels.filter((m) => !exported.has(m) && !(m in MODELS_LEFT_OUT));
        const both = pmModels.filter((m) => exported.has(m) && m in MODELS_LEFT_OUT);
        const gone = Object.keys(MODELS_LEFT_OUT).filter((m) => !pmModels.includes(m));
        expect({ undecided, both, gone }).toEqual({ undecided: [], both: [], gone: [] });
        for (const reason of Object.values(MODELS_LEFT_OUT)) expect(reason.length).toBeGreaterThan(15);
    });

    it('has every column of an exported model in the export or left out with a reason, never both', () => {
        const undecided: string[] = [];
        const both: string[] = [];
        const gone: string[] = [];
        for (const model of pmModels.filter((m) => exported.has(m))) {
            const read = exported.get(model)!;
            const left = COLUMNS_LEFT_OUT[model] ?? {};
            for (const column of schema.get(model)!.columns.keys()) {
                if (COLUMNS_LEFT_OUT_EVERYWHERE.includes(column)) {
                    if (read.has(column)) both.push(`${model}.${column}`);
                } else if (read.has(column) && column in left) both.push(`${model}.${column}`);
                else if (!read.has(column) && !(column in left)) undecided.push(`${model}.${column}`);
            }
            gone.push(...Object.keys(left).filter((c) => !schema.get(model)!.columns.has(c)).map((c) => `${model}.${c}`));
        }
        gone.push(...Object.keys(COLUMNS_LEFT_OUT).filter((m) => !exported.has(m)));
        expect({ undecided, both, gone }).toEqual({ undecided: [], both: [], gone: [] });
    });

    it('exports no column that holds a secret, a token or a key of the store', () => {
        const secret = /token(?!Budget)|secret|credential|storageKey|previewKey|thumbnailKey|yjsState|addressHash|dedupeHash|keyHash|publicId/i;
        const found = [...exported].flatMap(([model, columns]) => [...columns].filter((c) => secret.test(c)).map((c) => `${model}.${c}`));
        // A figure, not a token.
        expect(found.filter((c) => c !== 'Project.agentMonthlyTokenBudget')).toEqual([]);
    });

    it('writes a date without a time as a date, whichever model it is in', () => {
        const wrong: string[] = [];
        for (const [model, read] of exported) {
            for (const [column, { type, dateOnly }] of schema.get(model)!.columns) {
                if (type === 'DateTime' && read.has(column) && shapes.DATE_ONLY.has(column) !== dateOnly) wrong.push(`${model}.${column}`);
            }
        }
        expect(wrong).toEqual([]);
    });

    it('reads every shape, and only through the shapes', () => {
        const reader = fs.readFileSync(READER, 'utf8');
        expect(roots.map((r) => r.shape).filter((shape) => !reader.includes(`shapes.${shape}`))).toEqual([]);
        expect(new Set(PM_EXPORT_KINDS).size).toBe(PM_EXPORT_KINDS.length);
    });
});
