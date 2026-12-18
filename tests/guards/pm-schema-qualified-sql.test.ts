/**
 * THE PM MODULE'S SQL NAMES ITS SCHEMA (owner decision 808; the Islestone
 * module map, section 4, "Raw SQL names its schema").
 *
 * The module's tables, enums and functions live in the Postgres schema `pm`,
 * and no connection changes `search_path`: under PgBouncer's transaction mode
 * a `SET` would leak to the next client, and with `pm` first on the path an
 * unqualified `"WorkItemType"` in a Platform statement would resolve to the
 * module's table rather than the Task engine's enum. So:
 *
 *   1. In every file the path rule calls PM's (`modulesOfPath`), a quoted
 *      identifier that names a `pm` model or enum is written `pm."Name"` or
 *      `"pm"."Name"`, never bare.
 *   2. No source file sets `search_path` (a SECURITY DEFINER function's own
 *      `SET search_path` lives in a migration, not here).
 *
 * The `pm` names are read from the Prisma schema: every declaration whose
 * block says `@@schema("pm")`. Until the module's first model (A1) there are
 * none, and rule 1 checks nothing in the tree; the planted cases below prove it
 * would.
 */
import { readFileSync } from 'node:fs';
import { repoFiles, repoRelative } from '../helpers/repo-files';
import { codeOf } from '../helpers/source-blocks';
import { modulesOfPath } from '../helpers/module-boundaries';

/** The names of every model and enum declared in the `pm` schema. */
function pmSchemaNames(schemaFiles: readonly string[]): Set<string> {
    const names = new Set<string>();
    for (const text of schemaFiles) {
        const blocks = text.matchAll(/^(?:model|enum)\s+(\w+)\s*\{([\s\S]*?)^\}/gm);
        for (const [, name, body] of blocks) {
            if (/@@schema\(\s*"pm"\s*\)/.test(body)) names.add(name);
        }
    }
    return names;
}

/** Each bare quoted `pm` name in `code`, as `"Name"` at its offset. */
function unqualifiedPmNames(code: string, names: ReadonlySet<string>): string[] {
    const found: string[] = [];
    for (const m of code.matchAll(/"(\w+)"/g)) {
        if (!names.has(m[1])) continue;
        const before = code.slice(Math.max(0, m.index! - 5), m.index!);
        if (/(?:\bpm|"pm")\.$/.test(before)) continue;
        found.push(`"${m[1]}"@${m.index}`);
    }
    return found;
}

/** Whether `code` sets `search_path` on a connection. */
function setsSearchPath(code: string): boolean {
    return /\bset\s+(?:local\s+|session\s+)?search_path\b|set_config\(\s*'search_path'/i.test(code);
}

const schemaFiles = repoFiles({ under: 'prisma/schema', extensions: ['.prisma'] }).map((abs) => ({
    rel: repoRelative(abs),
    text: readFileSync(abs, 'utf8'),
}));
const schemaTexts = schemaFiles.map((f) => f.text);

/**
 * Each declaration whose schema does not follow its file: `pm` exactly in a
 * module schema file (`pm.prisma` or `pm-….prisma`, the path rule's), `public`
 * everywhere else, and none without one (Prisma requires it once the
 * datasource names two schemas, so a missing one fails `prisma validate` too).
 */
function misplacedDeclarations(files: readonly { rel: string; text: string }[]): string[] {
    const out: string[] = [];
    for (const { rel, text } of files) {
        const base = rel.split('/').pop()!.replace(/\.prisma$/, '');
        const expected = base === 'pm' || base.startsWith('pm-') ? 'pm' : 'public';
        for (const [, kind, name, body] of text.matchAll(/^(model|enum)\s+(\w+)\s*\{([\s\S]*?)^\}/gm)) {
            const declared = /@@schema\(\s*"(\w+)"\s*\)/.exec(body)?.[1] ?? null;
            if (declared !== expected) out.push(`${rel}: ${kind} ${name} says ${declared ?? 'nothing'}, its file is ${expected}'s`);
        }
    }
    return out;
}
const sources = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] }).map((abs) => ({
    rel: repoRelative(abs),
    code: codeOf(readFileSync(abs, 'utf8')),
}));

describe('the PM module names its schema in SQL', () => {
    const names = pmSchemaNames(schemaTexts);

    it('reads the schema files (the population is not empty)', () => {
        expect(schemaTexts.length).toBeGreaterThan(20);
        expect(sources.length).toBeGreaterThan(1000);
    });

    it('every quoted pm name in PM code is qualified with its schema', () => {
        const offenders = sources
            .filter((f) => modulesOfPath(f.rel).includes('PM'))
            .flatMap((f) => unqualifiedPmNames(f.code, names).map((at) => `${f.rel}: ${at}`));
        expect(offenders).toEqual([]);
    });

    it("every declaration is in its file's schema: pm in a module schema file, public elsewhere", () => {
        expect(misplacedDeclarations(schemaFiles)).toEqual([]);
    });

    it('no source file sets search_path', () => {
        expect(sources.filter((f) => setsSearchPath(f.code)).map((f) => f.rel)).toEqual([]);
    });
});

describe('the checks catch what they are for (planted cases)', () => {
    const schema = [
        'model WorkItem {\n  id String @id\n\n  @@schema("pm")\n}\n',
        'enum WorkItemType {\n  TASK\n\n  @@schema("public")\n}\n',
        'model Task {\n  id String @id\n\n  @@schema("public")\n}\n',
    ];
    const names = pmSchemaNames(schema);

    it('reads only the pm declarations', () => {
        expect([...names]).toEqual(['WorkItem']);
    });

    it('refuses a bare pm name and admits both qualified spellings', () => {
        expect(unqualifiedPmNames('SELECT 1 FROM "WorkItem" w', names)).toEqual(['"WorkItem"@14']);
        expect(unqualifiedPmNames('SELECT 1 FROM pm."WorkItem" w', names)).toEqual([]);
        expect(unqualifiedPmNames('SELECT 1 FROM "pm"."WorkItem" w', names)).toEqual([]);
        expect(unqualifiedPmNames('SELECT 1 FROM "Task" t', names)).toEqual([]);
    });

    it("refuses a declaration outside its file's schema", () => {
        expect(
            misplacedDeclarations([
                { rel: 'prisma/schema/pm-work.prisma', text: schema[0] + schema[2] },
                { rel: 'prisma/schema/tasks.prisma', text: schema[0] + 'enum E {\n  A\n}\n' },
            ]),
        ).toEqual([
            "prisma/schema/pm-work.prisma: model Task says public, its file is pm's",
            "prisma/schema/tasks.prisma: model WorkItem says pm, its file is public's",
            "prisma/schema/tasks.prisma: enum E says nothing, its file is public's",
        ]);
    });

    it('refuses a search_path change in any spelling', () => {
        expect(setsSearchPath("await tx.$executeRawUnsafe('SET search_path TO pm, public')")).toBe(true);
        expect(setsSearchPath('SET LOCAL search_path = pm')).toBe(true);
        expect(setsSearchPath("SELECT set_config('search_path', 'pm', true)")).toBe(true);
        expect(setsSearchPath("const searchPaths = ['a']")).toBe(false);
    });
});
