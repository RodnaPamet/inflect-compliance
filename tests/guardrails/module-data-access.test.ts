/**
 * A module touches only the Prisma models it may (Inflect Business).
 *
 * WHY THIS EXISTS
 * ───────────────
 * CRM and ERP each run alone, and a GRC-only workspace must never be served a
 * CRM or ERP row. The import rule (`local/module-boundaries`) stops a module
 * LOADING another module's code, but data is reached through the shared Prisma
 * client, which every file can import. So a CRM usecase could read
 * `db.journalEntry` or write `db.risk` with no import of ERP or GRC code at
 * all, and a GRC export could read `db.lead`. This guard reads every Prisma
 * delegate call and every table quoted in raw SQL under `src/`, and holds each
 * to the owner the ownership map gives the model:
 *
 *   - CRM / ERP code: its own module's and PLATFORM's models, read and write;
 *     a model another module SHARES with it (a `modelOverrides` entry with
 *     `shared`), read only. Raw SQL: own and PLATFORM tables only.
 *   - Legacy code (GRC, Audit, Platform): no CRM or ERP model, except a grant
 *     below, with its reason.
 *
 * Which module a file belongs to is the path rule in
 * `eslint-rules/module-boundaries.js`. The rules and what the scanner cannot
 * see are in `tests/helpers/module-boundaries.ts`.
 *
 * Today CRM and ERP own no model, so the live check holds of an empty set of
 * module files; the fixtures below are what prove it bites, and the
 * denominator checks prove the scanner reads the code it claims to.
 */
import { repoFiles, repoRelative } from '../helpers/repo-files';
import type { GrantedModuleId } from '@/lib/modules/gate';
import {
    judgeAccess,
    modelOwnership,
    moduleOfPath,
    readRepoFile,
    scanDataAccess,
    schemaLookups,
    type DataAccess,
    type LegacyDataGrant,
    type ModelOwnership,
} from '../helpers/module-boundaries';

/**
 * Legacy files that may touch a CRM or ERP model, with the reason. A platform
 * sweep that must (the tenant purge, a DSAR erasure) is the expected kind of
 * entry. Empty until one is decided.
 */
const LEGACY_DATA_GRANTS: readonly LegacyDataGrant[] = [];

const ownership = modelOwnership();
const { delegates, tables } = schemaLookups();
const files = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] }).map(repoRelative);

interface Scanned {
    file: string;
    module: GrantedModuleId | null;
    accesses: DataAccess[];
    rawSites: number;
}

const scanned: Scanned[] = files.map((file) => {
    const { accesses, rawSites } = scanDataAccess(readRepoFile(file), file, delegates, tables);
    return { file, module: moduleOfPath(file), accesses, rawSites };
});

describe('the population is real (an empty read would pass everything below)', () => {
    it('reads every source file under src/', () => {
        expect(scanned.length).toBeGreaterThan(3000);
    });

    it('finds the delegate reads and writes the code makes, and its raw SQL', () => {
        const count = (kind: DataAccess['kind']) => scanned.reduce((n, s) => n + s.accesses.filter((a) => a.kind === kind).length, 0);
        expect(count('read')).toBeGreaterThan(2000);
        expect(count('write')).toBeGreaterThan(800);
        expect(scanned.reduce((n, s) => n + s.rawSites, 0)).toBeGreaterThan(100);
        expect(count('raw')).toBeGreaterThan(30);
    });

    it('every model has an owner in the map', () => {
        expect(ownership.size).toBe(delegates.size);
        expect([...ownership.values()].filter((o) => o.owner === undefined)).toEqual([]);
    });
});

describe('every Prisma access under src/ is one its module may make', () => {
    it('no file crosses a module line through the database', () => {
        const problems = scanned.flatMap((s) =>
            s.accesses
                .map((a) => judgeAccess(s.module, a, ownership, s.file, LEGACY_DATA_GRANTS))
                .filter((p): p is string => p !== null),
        );
        expect(problems).toEqual([]);
    });

    it('every legacy grant names a file on disk, a CRM or ERP model, and a reason (no stale entries)', () => {
        const onDisk = new Set(files);
        const stale = LEGACY_DATA_GRANTS.filter((g) => {
            const owner = ownership.get(g.model)?.owner;
            return !onDisk.has(g.file) || (owner !== 'CRM' && owner !== 'ERP') || g.reason.trim().length < 10;
        });
        expect(stale).toEqual([]);
    });
});

describe('the rules bite (fixtures)', () => {
    const fixtureOwnership = new Map<string, ModelOwnership>([
        ['Lead', { owner: 'CRM', shared: [] }],
        ['JournalEntry', { owner: 'ERP', shared: [] }],
        ['Task', { owner: 'GRC', shared: ['AUDIT', 'CRM'] }],
        ['Risk', { owner: 'GRC', shared: [] }],
        ['User', { owner: 'PLATFORM', shared: [] }],
    ]);
    const fixtureDelegates = new Map([
        ['lead', 'Lead'], ['journalEntry', 'JournalEntry'], ['task', 'Task'], ['risk', 'Risk'], ['user', 'User'],
    ]);
    const fixtureTables = new Map([
        ['Lead', 'Lead'], ['JournalEntry', 'JournalEntry'], ['Task', 'Task'], ['Risk', 'Risk'], ['User', 'User'],
    ]);

    function problemsOf(file: string, text: string, grants: readonly LegacyDataGrant[] = []): string[] {
        const { accesses } = scanDataAccess(text, file, fixtureDelegates, fixtureTables);
        return accesses
            .map((a) => judgeAccess(moduleOfPath(file), a, fixtureOwnership, file, grants))
            .filter((p): p is string => p !== null);
    }

    const CRM_FILE = 'src/app-layer/usecases/crm/leads.ts';
    const ERP_FILE = 'src/app-layer/repositories/erp/JournalRepository.ts';
    const GRC_FILE = 'src/app-layer/usecases/report-export.ts';

    it('reads the delegate behind any receiver, a parenthesised or optional one included, and no comment', () => {
        const { accesses } = scanDataAccess(
            [
                `await db.lead.findMany({});`,
                `await tx.lead.update({ where: { id } });`,
                `await (await client()).lead.count();`,
                `await this.prisma?.lead.deleteMany({});`,
                `await db['lead'].create({ data });`,
                `// db.journalEntry.findMany() in a comment is not a read`,
                `const lead = { findMany() {} }; lead.findMany();`,
            ].join('\n'),
            CRM_FILE,
            fixtureDelegates,
            fixtureTables,
        );
        expect(accesses.map((a) => `${a.via}:${a.kind}`)).toEqual([
            'findMany:read', 'update:write', 'count:read', 'deleteMany:write', 'create:write',
        ]);
    });

    it('CRM code reads and writes its own and Platform models', () => {
        expect(problemsOf(CRM_FILE, `db.lead.create({}); db.lead.findMany({}); db.user.findUnique({}); db.user.update({});`)).toEqual([]);
    });

    it('CRM code reads a model GRC shares with it, and may not write it', () => {
        expect(problemsOf(CRM_FILE, `db.task.findMany({});`)).toEqual([]);
        expect(problemsOf(CRM_FILE, `db.task.create({ data });`)).toHaveLength(1);
    });

    it('CRM code touches no ERP model, and no GRC model not shared with it', () => {
        expect(problemsOf(CRM_FILE, `db.journalEntry.findMany({}); db.risk.count();`)).toHaveLength(2);
        expect(problemsOf(ERP_FILE, `db.lead.findFirst({});`)).toHaveLength(1);
    });

    it('legacy code touches no CRM or ERP model, unless granted', () => {
        expect(problemsOf(GRC_FILE, `db.lead.findMany({}); db.journalEntry.groupBy({}); db.risk.findMany({});`)).toHaveLength(2);
        const grant = { file: GRC_FILE, model: 'Lead', reason: 'a fixture grant, for the test' };
        expect(problemsOf(GRC_FILE, `db.lead.findMany({});`, [grant])).toEqual([]);
    });

    it('raw SQL is read for quoted tables, through every raw call', () => {
        expect(problemsOf(CRM_FILE, `await db.$queryRaw\`SELECT * FROM "JournalEntry" WHERE "tenantId" = \${t}\`;`)).toHaveLength(1);
        expect(problemsOf(CRM_FILE, `await db.$executeRawUnsafe('DELETE FROM "Risk"');`)).toHaveLength(1);
        expect(problemsOf(GRC_FILE, `const q = Prisma.sql\`SELECT 1 FROM "Lead"\`;`)).toHaveLength(1);
        // A shared model is read through its delegate, never by raw SQL.
        expect(problemsOf(CRM_FILE, `await db.$queryRaw\`SELECT * FROM "Task"\`;`)).toHaveLength(1);
        expect(problemsOf(CRM_FILE, `await db.$queryRaw\`SELECT * FROM "Lead" JOIN "User" ON true\`;`)).toEqual([]);
    });
});
