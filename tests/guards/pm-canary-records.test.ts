/**
 * EVERY RECORD OF A PROJECT IS IN THE CANARY (Islestone module 8.4a; Islestone's
 * roadmap 8.4, same licensor).
 *
 * `tests/integration/pm-project-canary.test.ts` builds a project whose every record
 * says one word and asks every read for it. It can only miss what the project does
 * not hold, so every model of the module's schema is in exactly one list of
 * `tests/helpers/pm-canary-records.ts`: with a marked row, or as belonging to no
 * project. A model that reaches a project, by a foreign key at any distance or by a
 * column named for a project's record, cannot be put in the second list, but the
 * few of {@link THROUGH_A_LIST_OF_THE_WORKSPACE}.
 *
 * Population: the Prisma schema's models of the `pm` schema.
 */
import { CANARY_RECORDS, CANARY_RECORDS_BY_ID, OF_NO_PROJECT } from '../helpers/pm-canary-records';
import { readPrismaSchema } from '../helpers/prisma-schema';

/** They reach a project only through a recipient list, and may name none but the workspace's own (`TimesheetRepository`, `work-item-review-defaults.ts`). */
const THROUGH_A_LIST_OF_THE_WORKSPACE = ['TenantTimeSettings', 'WorkItemTypeReviewStepReviewer'];
/** It lists the projects a key may see, for whoever manages the workspace's keys. */
const NAMES_PROJECTS_FOR_A_KEY = ['ApiKeyProjectLimit'];

interface Model {
    name: string;
    /** The models its foreign keys point at. */
    to: string[];
    columns: string[];
}

/** The models of the `pm` schema, with their foreign keys and columns. */
function modelsOf(schema: string): Model[] {
    return [...schema.matchAll(/^model (\w+) \{\n([\s\S]*?)^\}/gm)]
        .filter(([, , body]) => /@@schema\("pm"\)/.test(body!))
        .map(([, name, body]) => {
            const fields = body!.split('\n').flatMap((line) => {
                const field = /^\s+(\w+)\s+(\w+)(\[\]|\?)?(.*)$/.exec(line);
                return field ? [{ name: field[1]!, type: field[2]!, key: /@relation\([^)]*fields:/.test(field[4]!) }] : [];
            });
            return { name: name!, to: fields.filter((f) => f.key).map((f) => f.type), columns: fields.map((f) => f.name) };
        });
}

/** The models with a foreign key to a project at any distance, or a column that names a project or an item. */
function reachingAProject(models: readonly Model[]): Set<string> {
    const reach = new Set(['Project', ...models.filter((m) => m.columns.some((c) => /^(projectId|projectIds|workItemId|pageId|milestoneId)$/.test(c))).map((m) => m.name)]);
    for (let before = -1; before !== reach.size; ) {
        before = reach.size;
        for (const m of models) if (m.to.some((t) => reach.has(t))) reach.add(m.name);
    }
    return reach;
}

const models = modelsOf(readPrismaSchema());
const inWorld = [...Object.keys(CANARY_RECORDS), ...Object.keys(CANARY_RECORDS_BY_ID)];

describe("the canary's records", () => {
    it('reads the schema (the population is real)', () => {
        expect(models.length).toBeGreaterThan(100);
        expect(models.find((m) => m.name === 'WorkItemReviewer')?.to).toContain('WorkItemReviewStep');
    });

    it('every model of the module is in exactly one list, and no list names another', () => {
        const listed = [...inWorld, ...Object.keys(OF_NO_PROJECT)];
        expect(listed.filter((name, i) => listed.indexOf(name) !== i)).toEqual([]);
        expect(models.map((m) => m.name).filter((name) => !listed.includes(name))).toEqual([]);
        expect(listed.filter((name) => !models.some((m) => m.name === name))).toEqual([]);
    });

    it('a model that reaches a project has a marked record', () => {
        const excused = [...THROUGH_A_LIST_OF_THE_WORKSPACE, ...NAMES_PROJECTS_FOR_A_KEY].sort();
        expect([...reachingAProject(models)].filter((name) => name in OF_NO_PROJECT).sort()).toEqual(excused);
    });

    it('finds a planted model that reaches one, by a key at a distance and by a column', () => {
        const planted = modelsOf(`model Project {\n  id String @id\n  @@schema("pm")\n}\nmodel Near {\n  id String @id\n  p Project @relation(fields: [pId], references: [id])\n  @@schema("pm")\n}\nmodel Far {\n  id String\n  near Near? @relation(fields: [nId], references: [id])\n  @@schema("pm")\n}\nmodel Named {\n  projectId String\n  @@schema("pm")\n}\nmodel Apart {\n  id String\n  far Far[]\n  @@schema("pm")\n}\nmodel Else {\n  projectId String\n  @@schema("public")\n}\n`);
        expect([...reachingAProject(planted)].sort()).toEqual(['Far', 'Named', 'Near', 'Project']);
    });
});
