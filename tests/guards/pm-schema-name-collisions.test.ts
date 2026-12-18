/**
 * THE PM MODULE'S PRISMA NAMES NEVER COLLIDE WITH THE REST OF THE CLIENT
 * (Islestone; module map, section 4, "Unique names in one Prisma client"; F2).
 *
 * The module's models and enums live in the `pm` schema, but Prisma generates
 * ONE client, so a name is unique across every file whatever its schema. The
 * module keeps Islestone's names, and a name this repository already holds
 * takes the `Pm` prefix (`PmComment`, `PmInitiativeStatus`), with no
 * `@@map`. So:
 *
 *   1. no name declared in a module schema file (`pm.prisma`, `pm-….prisma`)
 *      is declared anywhere else (Prisma refuses an exact twin at generate;
 *      this names the file and the fix before anyone runs it);
 *   2. no module name differs from another declaration's only by case: two
 *      such names generate delegates (`db.comment`) that read alike and quoted
 *      tables a reader confuses;
 *   3. no module declaration carries `@@map` or `@map`-free renames of its
 *      table: the physical name equals the Prisma name (Islestone's ADR 0006
 *      rule 3), so the raw-SQL guard's `pm."Name"` is the table.
 *
 * Population: every `.prisma` file under `prisma/schema` from git. The
 * detectors prove themselves on planted text below.
 */
import { readFileSync } from 'node:fs';
import { repoFiles, repoRelative } from '../helpers/repo-files';

interface SchemaFile {
    rel: string;
    text: string;
}

interface Declaration {
    rel: string;
    kind: 'model' | 'enum';
    name: string;
    body: string;
    module: boolean;
}

function isModuleSchemaFile(rel: string): boolean {
    const base = rel.split('/').pop()!.replace(/\.prisma$/, '');
    return base === 'pm' || base.startsWith('pm-');
}

function declarationsOf(files: readonly SchemaFile[]): Declaration[] {
    const out: Declaration[] = [];
    for (const { rel, text } of files) {
        for (const [, kind, name, body] of text.matchAll(/^(model|enum)\s+(\w+)\s*\{([\s\S]*?)^\}/gm)) {
            out.push({ rel, kind: kind as 'model' | 'enum', name, body, module: isModuleSchemaFile(rel) });
        }
    }
    return out;
}

/** Each module declaration that another declaration names exactly or but for case. */
function collisions(files: readonly SchemaFile[]): string[] {
    const all = declarationsOf(files);
    const out: string[] = [];
    for (const d of all.filter((x) => x.module)) {
        for (const other of all) {
            if (other === d) continue;
            if (other.name === d.name) {
                out.push(`${d.rel}: ${d.kind} ${d.name} is also declared in ${other.rel}; take the Pm prefix`);
            } else if (other.name.toLowerCase() === d.name.toLowerCase()) {
                out.push(`${d.rel}: ${d.kind} ${d.name} differs only by case from ${other.name} in ${other.rel}`);
            }
        }
    }
    return out;
}

/** Each module declaration that maps its table or type to another name. */
function mappedModuleNames(files: readonly SchemaFile[]): string[] {
    return declarationsOf(files)
        .filter((d) => d.module && /@@map\(/.test(d.body))
        .map((d) => `${d.rel}: ${d.kind} ${d.name} carries @@map; its physical name must be its Prisma name`);
}

const schemaFiles: SchemaFile[] = repoFiles({ under: 'prisma/schema', extensions: ['.prisma'] }).map((abs) => ({
    rel: repoRelative(abs),
    text: readFileSync(abs, 'utf8'),
}));

describe("the PM module's Prisma names, in this repository", () => {
    it('reads the schema files (the population is not empty)', () => {
        expect(declarationsOf(schemaFiles).length).toBeGreaterThan(200);
    });

    it('no module name is declared elsewhere, or elsewhere but for case', () => {
        expect(collisions(schemaFiles)).toEqual([]);
    });

    it('no module declaration maps its name', () => {
        expect(mappedModuleNames(schemaFiles)).toEqual([]);
    });
});

describe('the detectors (planted schema text)', () => {
    const platform: SchemaFile = {
        rel: 'prisma/schema/comments.prisma',
        text: 'model Comment {\n  id String @id\n\n  @@schema("public")\n}\n',
    };

    it('refuses a module twin of a Platform name, and names the fix', () => {
        const pm: SchemaFile = { rel: 'prisma/schema/pm-work.prisma', text: 'model Comment {\n  id String @id\n\n  @@schema("pm")\n}\n' };
        expect(collisions([platform, pm])).toEqual([
            'prisma/schema/pm-work.prisma: model Comment is also declared in prisma/schema/comments.prisma; take the Pm prefix',
        ]);
    });

    it('refuses a module name that differs only by case', () => {
        const pm: SchemaFile = { rel: 'prisma/schema/pm.prisma', text: 'enum COMMENT {\n  A\n\n  @@schema("pm")\n}\n' };
        expect(collisions([platform, pm])).toEqual([
            'prisma/schema/pm.prisma: enum COMMENT differs only by case from Comment in prisma/schema/comments.prisma',
        ]);
    });

    it('admits the Pm prefix, and ignores a Platform file', () => {
        const pm: SchemaFile = { rel: 'prisma/schema/pm-work.prisma', text: 'model PmComment {\n  id String @id\n\n  @@schema("pm")\n}\n' };
        const crm: SchemaFile = { rel: 'prisma/schema/crm.prisma', text: 'model Comments {\n  id String @id\n}\n' };
        expect(collisions([platform, pm, crm])).toEqual([]);
    });

    it('refuses @@map on a module declaration only', () => {
        const pm: SchemaFile = { rel: 'prisma/schema/pm-work.prisma', text: 'model WorkItem {\n  id String @id\n\n  @@map("work_item")\n  @@schema("pm")\n}\n' };
        const legacy: SchemaFile = { rel: 'prisma/schema/enums.prisma', text: 'enum TaskStatus {\n  OPEN\n\n  @@map("WorkItemStatus")\n}\n' };
        expect(mappedModuleNames([pm, legacy])).toEqual([
            'prisma/schema/pm-work.prisma: model WorkItem carries @@map; its physical name must be its Prisma name',
        ]);
    });
});
