/**
 * Every value a Prisma enum declares exists in its physical Postgres type.
 *
 * ═══ THE FAILURE THIS EXISTS FOR (#3903) ═══
 *
 * `prisma/migrations/20261011090000_grant_expiry_verification` adds
 * `GRANT_EXPIRY` to `WorkItemSource` with
 * `ALTER TYPE … ADD VALUE IF NOT EXISTS`. On the shared test database that
 * migration was RECORDED as applied — `_prisma_migrations.finished_at` not
 * null — and its DDL was not there. A peer's freshly-deployed database proved
 * the statement itself is fine, which leaves `prisma migrate resolve` (or an
 * equivalent) marking a row without running anything.
 *
 * It surfaced as `invalid input value for enum "WorkItemSource": "GRANT_EXPIRY"`
 * from a `prisma.task.create` deep inside an unrelated feature suite, which is
 * exactly the shape `tests/setup/globalSetup.ts` says it exists to prevent:
 * "the one that cost hours (#2640)".
 *
 * ═══ WHY THREE EXISTING CHECKS MISSED IT ═══
 *
 *   · `globalSetup` compares the migration TABLE to the migrations DIRECTORY
 *     and reported "379 applied, all 379 present". A migration ROW is evidence
 *     that a migration was RECORDED, not that its DDL took effect.
 *   · `tests/unit/test-db-migration-drift.test.ts` passes 12/12, for the same
 *     reason: it compares lists.
 *   · `tests/integration/task-enum-db-mapping.test.ts` comes closest and is
 *     the sibling of this file. It pins `Task.source` to the physical type
 *     `WorkItemSource` through `pg_attribute`/`pg_type` — the type's IDENTITY,
 *     never its CONTENTS — and its query-time test binds ONE value,
 *     `TaskSource.RISK_MONITOR`, which existed. Binding the newest value
 *     would have caught this.
 *
 * So: **a check on a type's identity is not a check on its contents, and one
 * that binds a single value only proves that value exists.** This file checks
 * contents, for every enum.
 *
 * ═══ DERIVED, WHICH IS THE WHOLE POINT ═══
 *
 * Both halves come from the product, not from a list written here:
 *
 *   · the VALUES from the generated client (`Prisma`'s exported enum objects),
 *     which is what application code will actually send;
 *   · the PHYSICAL TYPE NAME from the schema's `@@map`, defaulting to the
 *     enum's own name.
 *
 * A hand-written list would have omitted `GRANT_EXPIRY` for the same reason
 * the migration's effect was missing — it is a second thing to remember, and
 * the first one had already been forgotten.
 *
 * `Prisma.dmmf.datamodel.enums` is empty in this client build, which is why
 * the mapping is read from the schema rather than from runtime metadata.
 */
import { PrismaClient } from '@prisma/client';
import * as PrismaClientModule from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { DB_URL, DB_AVAILABLE } from './db-helper';
import { TENANT_TX_OPTIONS } from '@/lib/db/concurrency-limits';
import { codeOf } from '../helpers/source-blocks';

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: DB_URL }), transactionOptions: TENANT_TX_OPTIONS });
const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(60_000);

const SCHEMA_DIR = path.join(process.cwd(), 'prisma/schema');

/**
 * Schema source with comments removed.
 *
 * Load-bearing, and found the hard way while building this: a `///` doc
 * comment inside `SuggestionItemStatus` reads
 * "the `@@map("WorkItem*")` pins record", and an extractor that does not strip
 * comments reads `WorkItem*` as that enum's physical type name. It then looks
 * for a type that cannot exist and reports a missing one — a false finding, in
 * the file whose job is reporting real ones.
 */
export function stripComments(src: string): string {
    return codeOf(src);
}

function schemaSource(): string {
    let out = '';
    for (const f of readdirSync(SCHEMA_DIR)) {
        if (!f.endsWith('.prisma')) continue;
        out += `${readFileSync(path.join(SCHEMA_DIR, f), 'utf8')}\n`;
    }
    return stripComments(out);
}

interface SchemaEnum {
    /** The Prisma-side name, which is what the client exports. */
    readonly name: string;
    /** The physical Postgres type: `@@map` when present, else the name. */
    readonly pgType: string;
    readonly mapped: boolean;
}

function schemaEnums(): SchemaEnum[] {
    const out: SchemaEnum[] = [];
    for (const m of schemaSource().matchAll(/enum\s+(\w+)\s*\{([\s\S]*?)\n\}/g)) {
        const mapped = /@@map\("([^"]+)"\)/.exec(m[2]);
        // The Postgres schema the type lives in (owner decision 808: the
        // Islestone module's are in `pm`), named `pm.<type>` beside the bare
        // names of `public`: a module enum may share a name with a `public`
        // type (`WorkItemPriority` is also Task's `@@map`ped priority).
        const schema = /@@schema\("([^"]+)"\)/.exec(m[2])?.[1] ?? 'public';
        const type = mapped === null ? m[1] : mapped[1];
        out.push({
            name: m[1],
            pgType: schema === 'public' ? type : `${schema}.${type}`,
            mapped: mapped !== null,
        });
    }
    return out;
}

/** The values the generated client will send for one enum, or null if absent. */
function clientValues(name: string): string[] | null {
    const mod = PrismaClientModule as unknown as Record<string, unknown>;
    const e = mod[name];
    if (e === undefined || e === null || typeof e !== 'object') return null;
    return Object.keys(e as Record<string, string>);
}

/**
 * The values an enum DECLARES that its physical type does not accept.
 *
 * ═══ WHY THIS IS A PURE FUNCTION AND NOT A LOOP INSIDE THE TEST ═══
 *
 * Found by mutation-proving this file: with the loop inline, deleting its
 * `missing.push(...)` left all seven tests green. The live database currently
 * has zero missing values, so `missing` is empty whether the comparison works
 * or not — the assertion that matters was passing for the wrong reason and
 * could not fail.
 *
 * The `NO_SUCH_SOURCE_VALUE` control proves the SET LOOKUP works. It does not
 * prove the LOOP pairs each enum's client values with the right type's set,
 * which is the part a mapping error would break.
 *
 * Pulled out, it can be driven with inputs that DO have a missing value, so
 * the comparison is falsifiable without waiting for a real migration to fail.
 */
export function missingValues(
    enums: readonly SchemaEnum[],
    db: ReadonlyMap<string, ReadonlySet<string>>,
    valuesOf: (name: string) => string[] | null,
): string[] {
    const missing: string[] = [];
    for (const e of enums) {
        const have = db.get(e.pgType);
        // A type that does not exist at all is a different condition, reported
        // by its own test. Folding it in here would report every one of its
        // values as missing and bury the real finding under the noise.
        if (have === undefined) continue;
        for (const v of valuesOf(e.name) ?? []) {
            if (!have.has(v)) missing.push(`${e.pgType}.${v}`);
        }
    }
    return missing;
}

/**
 * Every enum type in `public` and `pm`, with its values: `public`'s by their
 * bare names, `pm`'s as `pm.<type>` (see `schemaEnums`). ONE query, not 163.
 */
async function pgEnums(): Promise<Map<string, Set<string>>> {
    const rows = await prisma.$queryRaw<Array<{ nspname: string; typname: string; enumlabel: string }>>`
        SELECT n.nspname, t.typname, e.enumlabel
        FROM pg_type t
        JOIN pg_enum e ON e.enumtypid = t.oid
        JOIN pg_namespace n ON n.oid = t.typnamespace
        WHERE n.nspname IN ('public', 'pm')
    `;
    const out = new Map<string, Set<string>>();
    for (const r of rows) {
        const key = r.nspname === 'public' ? r.typname : `${r.nspname}.${r.typname}`;
        const set = out.get(key) ?? new Set<string>();
        set.add(r.enumlabel);
        out.set(key, set);
    }
    return out;
}

describeFn('every Prisma enum value exists in its physical Postgres type', () => {
    afterAll(async () => {
        await prisma.$disconnect();
    });

    it('the extraction can see the population it claims to cover', () => {
        // The denominator. An extractor that silently matched nothing would
        // make every assertion below pass over an empty set — which is the
        // failure mode of the three checks that already missed #3903.
        const enums = schemaEnums();
        expect(enums.length).toBeGreaterThanOrEqual(150);

        // Every schema enum must be findable in the client, or the pairing
        // skips it and the skip is invisible.
        const unpaired = enums.filter((e) => clientValues(e.name) === null).map((e) => e.name);
        expect(unpaired).toEqual([]);

        const values = enums.reduce((n, e) => n + (clientValues(e.name)?.length ?? 0), 0);
        expect(values).toBeGreaterThanOrEqual(700);

        // And the `@@map`ed ones specifically, because an identity-mapped enum
        // cannot catch a MAPPING error — only a contents error.
        expect(enums.filter((e) => e.mapped).length).toBeGreaterThanOrEqual(5);
    });

    it('comments are stripped, so a quoted @@map in prose is not read as a mapping', () => {
        // Pins the bug this file's own extractor had. `SuggestionItemStatus`
        // has NO `@@map`; its doc comment merely mentions one.
        const sis = schemaEnums().find((e) => e.name === 'SuggestionItemStatus');
        expect(sis).toBeDefined();
        expect(sis?.mapped).toBe(false);
        expect(sis?.pgType).toBe('SuggestionItemStatus');

    });

    it('the stripper itself removes a quoted @@map from prose', () => {
        // Driven with a FIXTURE rather than asserted against the real schema
        // text, for two reasons.
        //
        // It can express the failing input. The real file happens to contain
        // that prose today; if the sentence is ever reworded the assertion
        // would pass by finding nothing, which is the shape of a control that
        // cannot fail. A fixture always contains it.
        //
        // And `Class D — un-analysable whole-file reads` ratchets exactly the
        // pattern the first version used: `expect(readFileSync(...))` with a
        // string needle. Raising that baseline for a test that had a better
        // form available would have been the ratchet running backwards.
        const fixture = [
            'enum Decoy {',
            '  A',
            '  /// prose that mentions @@map("Fake") in passing',
            '  B',
            '}',
        ].join('\n');

        expect(fixture).toContain('@@map("Fake")');
        expect(stripComments(fixture)).not.toContain('@@map("Fake")');
        // And the values survive the strip — a stripper that ate the body
        // would make every enum look empty and every comparison vacuous.
        expect(stripComments(fixture)).toContain('A');
        expect(stripComments(fixture)).toContain('B');
    });

    it('every declared enum has a physical type', async () => {
        const db = await pgEnums();
        const missing = schemaEnums()
            .filter((e) => !db.has(e.pgType))
            .map((e) => `${e.name} -> ${e.pgType}`);
        expect(missing).toEqual([]);
    });

    it('every client value exists in its physical type', async () => {
        // THE ASSERTION. A failure names `Type.VALUE` for each one, so the
        // message says which migration did not take rather than leaving a
        // reader to find it from a feature suite's stack trace.
        const db = await pgEnums();
        expect(missingValues(schemaEnums(), db, clientValues)).toEqual([]);
    });

    it('pins the #3903 instance specifically', async () => {
        // The general check above would catch it, but naming it means a future
        // reader of this file learns what it is FOR, and a regression here
        // fails with a message that cites the issue.
        const db = await pgEnums();
        expect(db.get('WorkItemSource')).toBeDefined();
        expect([...(db.get('WorkItemSource') ?? [])]).toContain('GRANT_EXPIRY');
        expect(clientValues('TaskSource')).toContain('GRANT_EXPIRY');
    });

    it('the COMPARISON reports a missing value — driven, not waited for', () => {
        // #3903 reproduced as inputs: a mapped enum whose client declares a
        // value the physical type does not have. With the loop inline this
        // could not be expressed, so deleting the loop body changed nothing.
        const enums: SchemaEnum[] = [
            { name: 'TaskSource', pgType: 'WorkItemSource', mapped: true },
        ];
        const db = new Map<string, ReadonlySet<string>>([
            ['WorkItemSource', new Set(['MANUAL', 'RISK_MONITOR'])],
        ]);
        const got = missingValues(enums, db, () => ['MANUAL', 'RISK_MONITOR', 'GRANT_EXPIRY']);
        expect(got).toEqual(['WorkItemSource.GRANT_EXPIRY']);
    });

    it('the comparison follows @@map, not the Prisma name', () => {
        // The mapping half, which an identity-mapped enum cannot exercise. If
        // the lookup used `name` instead of `pgType` it would miss
        // `WorkItemSource` entirely, find no set, and report NOTHING — a
        // mapping error reading as agreement.
        const enums: SchemaEnum[] = [
            { name: 'TaskSource', pgType: 'WorkItemSource', mapped: true },
        ];
        const dbByPgName = new Map<string, ReadonlySet<string>>([
            ['WorkItemSource', new Set(['MANUAL'])],
        ]);
        expect(missingValues(enums, dbByPgName, () => ['MANUAL', 'GRANT_EXPIRY'])).toEqual([
            'WorkItemSource.GRANT_EXPIRY',
        ]);

        // Keyed by the PRISMA name instead: the type is absent, so this is the
        // missing-type condition and the value check stays silent by design.
        const dbByPrismaName = new Map<string, ReadonlySet<string>>([
            ['TaskSource', new Set(['MANUAL'])],
        ]);
        expect(missingValues(enums, dbByPrismaName, () => ['MANUAL', 'GRANT_EXPIRY'])).toEqual([]);
    });

    it('reports a CLEAN pair as clean, so it is not simply always failing', () => {
        const enums: SchemaEnum[] = [
            { name: 'TaskSource', pgType: 'WorkItemSource', mapped: true },
        ];
        const db = new Map<string, ReadonlySet<string>>([
            ['WorkItemSource', new Set(['MANUAL', 'GRANT_EXPIRY'])],
        ]);
        expect(missingValues(enums, db, () => ['MANUAL', 'GRANT_EXPIRY'])).toEqual([]);
    });

    it('the comparison can fail — a value the type lacks is detected', async () => {
        // Positive control. Without it, a bug that compared a set against
        // itself, or against an empty one, would be indistinguishable from
        // agreement.
        const db = await pgEnums();
        const have = db.get('WorkItemSource');
        expect(have).toBeDefined();
        expect(have?.has('GRANT_EXPIRY')).toBe(true);
        expect(have?.has('NO_SUCH_SOURCE_VALUE')).toBe(false);
    });

    it('is a SUBSET check, and says why equality would be wrong', async () => {
        // Postgres cannot drop an enum value. A value removed from the schema
        // therefore stays in the type for ever, so the database legitimately
        // holds values the client no longer declares — after a rename, always.
        // Asserting equality would fail on correct history.
        //
        // The direction that matters is the one checked above: a value the
        // CLIENT will send that the TYPE does not accept is a runtime error on
        // the next write. The reverse is dead weight.
        const db = await pgEnums();
        const declared = new Set(
            schemaEnums().flatMap((e) =>
                (clientValues(e.name) ?? []).map((v) => `${e.pgType}.${v}`),
            ),
        );
        const inDb: string[] = [];
        for (const [t, vs] of db) for (const v of vs) inDb.push(`${t}.${v}`);

        // Not an assertion about the count — an assertion that this file does
        // not depend on the counts being equal.
        expect(inDb.length).toBeGreaterThanOrEqual(declared.size);
    });
});
