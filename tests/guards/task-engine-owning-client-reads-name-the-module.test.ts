/**
 * A READ OF THE TASK ENGINE THROUGH THE OWNING CLIENT NAMES THE MODULE
 * (Inflect Business P02.3).
 *
 * The task engine's row policy `module_visibility` hides a module's task from
 * a transaction that does not hold the module, but only a transaction bound by
 * `runInTenantContext` is under it. The owning client (`prisma` / `prismaRead`
 * from `@/lib/prisma`) is not, so a job that reads `Task` or one of its
 * children through it sees every module's tasks, in every workspace, whatever
 * the workspace holds.
 *
 * So every such read outside the repositories layer, through the client's own
 * names or a parameter typed `PrismaClient`, must say which module's rows it
 * means: a `sourceModule` term in its argument, either a where clause
 * (`sourceModule: null` for legacy work) or a selected column that the caller
 * then filters with `keepRowsOfHeldModules`. A read of a child table names the
 * module through its task (`task: { sourceModule: … }`). There is no
 * allowlist: a new read names the module or moves inside a tenant transaction.
 */
import fs from 'node:fs';
import path from 'node:path';

import { repoFiles, repoRelative } from '../helpers/repo-files';
import { owningClientReadsNamingNoModule } from '../helpers/owning-client-module-reads';

const ROOT = path.resolve(__dirname, '../..');
const DELEGATES = ['task', 'taskLink', 'taskComment', 'taskWatcher', 'taskReminder'];

const files = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] })
    .map(repoRelative)
    .filter((rel) => !rel.startsWith('src/app-layer/repositories/'));

function offenders(rel: string, src: string): string[] {
    return owningClientReadsNamingNoModule(rel, src, DELEGATES);
}

describe('task-engine reads through the owning client name the module', () => {
    it('scanned the source tree', () => {
        expect(files.length).toBeGreaterThan(1000);
    });

    it('every read names `sourceModule`', () => {
        const found = files.flatMap((rel) => offenders(rel, fs.readFileSync(path.join(ROOT, rel), 'utf8')));
        expect(found).toEqual([]);
    });

    it('the detector flags a read that names no module, and passes one that does', () => {
        expect(offenders('x.ts', `await prisma.task.findMany({ where: { tenantId } });`)).toEqual([
            'x.ts: prisma.task.findMany(…)',
        ]);
        expect(offenders('x.ts', `await prisma.task.findFirst({ where: { tenantId, sourceModule: null } });`)).toEqual(
            [],
        );
        expect(
            offenders('x.ts', `await prismaRead.taskComment.count({ where: { task: { sourceModule: null } } });`),
        ).toEqual([]);
        // A job handed the owning client as a parameter is held to the same rule.
        expect(
            offenders('x.ts', `async function scan(db: PrismaClient) { return db.task.findMany({ where: {} }); }`),
        ).toEqual(['x.ts: db.task.findMany(…)']);
        // So is one handed it under a local alias that admits it.
        expect(
            offenders(
                'x.ts',
                `type Db = PrismaClient | Record<string, unknown>;\nasync function scan(db: Db) { return db.task.findFirst({ where: {} }); }`,
            ),
        ).toEqual(['x.ts: db.task.findFirst(…)']);
        // A tenant transaction is not the owning client.
        expect(
            offenders('x.ts', `async function scan(db: PrismaTx) { return db.task.findMany({ where: {} }); }`),
        ).toEqual([]);
        // A comment that names the column does not count.
        expect(offenders('x.ts', `await prisma.task.findMany({ /* sourceModule */ where: { tenantId } });`)).toEqual([
            'x.ts: prisma.task.findMany(…)',
        ]);
    });
});
