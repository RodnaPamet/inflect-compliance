/**
 * Every table a module reaches outside its own is on a reviewed list
 * (Inflect Business, microservice enabler E1).
 *
 * WHY THIS EXISTS
 * ───────────────
 * `module-data-access` holds a module to its own, PLATFORM's and explicitly
 * shared models. That is the boundary for running in one process. A module
 * that may one day run as its own service needs one more thing: every place it
 * reaches into a table it does not own is a call that service would have to
 * make over the network instead, so the list must be short, known and grow
 * only on purpose. This census is that list, per module, per model, with the
 * kind of access (read, write, raw SQL) and a reason, in
 * `docs/inflect-business/module-shared-tables.json`.
 *
 * A new reach (a model, or a new kind on a listed one) fails here until the
 * census lists it with a reason; a reach that went away fails as stale. To
 * record what the code does now, keeping the reasons already written:
 *   UPDATE_MODULE_SHARED_TABLES=1 npx jest tests/guardrails/module-shared-table-census.test.ts
 * then write a reason for every new entry (an empty one fails).
 *
 * Reaching a table through a Platform usecase (the task engine, `logEvent`) is
 * not a direct reach and is not counted: those are already calls through a
 * contract. The scanner, its population and what it cannot see are
 * `tests/helpers/module-boundaries.ts`'s.
 */
import fs from 'node:fs';
import path from 'node:path';
import { repoFiles, repoRelative } from '../helpers/repo-files';
import {
    PATH_MODULES,
    modelOwnership,
    moduleOfPath,
    readRepoFile,
    scanDataAccess,
    schemaLookups,
    type DataAccess,
} from '../helpers/module-boundaries';

const CENSUS_PATH = 'docs/inflect-business/module-shared-tables.json';
const ROOT = path.resolve(__dirname, '../..');

type Kind = DataAccess['kind'];
interface Entry {
    kinds: Kind[];
    reason: string;
}
type Census = Record<string, Record<string, Entry>>;

const KIND_ORDER: readonly Kind[] = ['read', 'write', 'raw'];
const ownership = modelOwnership();
const { delegates, tables } = schemaLookups();

/** What the code reaches now: module → model → kinds, sorted. */
function observed(): { reach: Record<string, Record<string, Kind[]>>; moduleFiles: number; accesses: number } {
    const reach: Record<string, Record<string, Set<Kind>>> = Object.fromEntries(PATH_MODULES.map((m) => [m, {}]));
    let moduleFiles = 0;
    let accesses = 0;
    for (const file of repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] }).map(repoRelative)) {
        const owner = moduleOfPath(file);
        if (owner === null) continue;
        moduleFiles += 1;
        for (const a of scanDataAccess(readRepoFile(file), file, delegates, tables).accesses) {
            accesses += 1;
            if (ownership.get(a.model)?.owner === owner) continue;
            (reach[owner][a.model] ??= new Set()).add(a.kind);
        }
    }
    const sorted = Object.fromEntries(
        Object.entries(reach).map(([m, models]) => [
            m,
            Object.fromEntries(
                Object.keys(models)
                    .sort()
                    .map((model) => [model, KIND_ORDER.filter((k) => models[model].has(k))]),
            ),
        ]),
    );
    return { reach: sorted, moduleFiles, accesses };
}

function readCensus(): Census {
    return JSON.parse(fs.readFileSync(path.join(ROOT, CENSUS_PATH), 'utf8')) as Census;
}

const now = observed();

if (process.env.UPDATE_MODULE_SHARED_TABLES === '1') {
    const before = fs.existsSync(path.join(ROOT, CENSUS_PATH)) ? readCensus() : {};
    const next: Census = Object.fromEntries(
        Object.entries(now.reach).map(([m, models]) => [
            m,
            Object.fromEntries(
                Object.entries(models).map(([model, kinds]) => [model, { kinds, reason: before[m]?.[model]?.reason ?? '' }]),
            ),
        ]),
    );
    fs.writeFileSync(path.join(ROOT, CENSUS_PATH), `${JSON.stringify(next, null, 2)}\n`);
}

describe('the population is real (an empty read would pass everything below)', () => {
    it('reads the module files and their data access', () => {
        expect(now.moduleFiles).toBeGreaterThan(200);
        expect(now.accesses).toBeGreaterThan(600);
    });
});

describe('the census is what the code reaches', () => {
    const census = readCensus();

    it('lists every path module, and no other', () => {
        expect(Object.keys(census).sort()).toEqual([...PATH_MODULES].sort());
    });

    it.each([...PATH_MODULES])('%s: every table it reaches outside its own is listed with the kinds of access', (m) => {
        const listed = Object.fromEntries(Object.entries(census[m] ?? {}).map(([model, e]) => [model, e.kinds]));
        // An unlisted reach, a new kind, or a stale entry each shows here by model name.
        expect(listed).toEqual(now.reach[m]);
    });

    it('every entry carries a reason (why the module reaches it, and what a split would call instead)', () => {
        const missing = Object.entries(census).flatMap(([m, models]) =>
            Object.entries(models)
                .filter(([, e]) => typeof e.reason !== 'string' || e.reason.trim().length < 40)
                .map(([model]) => `${m} ${model}`),
        );
        expect(missing).toEqual([]);
    });

    it('names each table once in a module: a second entry would take the place of the first, reason and all', () => {
        expect(fs.readFileSync(path.join(ROOT, CENSUS_PATH), 'utf8')).toBe(`${JSON.stringify(census, null, 2)}\n`);
    });

    it('lists only Platform models and models shared with the module (module-data-access refuses the rest)', () => {
        const foreign = Object.entries(census).flatMap(([m, models]) =>
            Object.keys(models).filter((model) => {
                const o = ownership.get(model);
                return !(o?.owner === 'PLATFORM' || (o?.shared ?? []).includes(m as never));
            }).map((model) => `${m} ${model}`),
        );
        expect(foreign).toEqual([]);
    });
});
