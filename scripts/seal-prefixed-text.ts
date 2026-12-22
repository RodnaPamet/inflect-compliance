/**
 * Encrypt the values that begin with an envelope prefix and are not envelopes.
 *
 * The field-encryption layer (`src/lib/db/encryption-middleware.ts`) seals
 * every value it writes. Before it did, it left a value that began with `v1:`
 * or `v2:` as it was, so a text that happens to start that way is stored in
 * clear. Nothing else changes such a row: the plaintext backfill
 * (`encrypt-existing-data.ts`) leaves out values that carry a prefix, and both
 * rotation sweeps count it as an error, so a rotation over it never finishes.
 *
 * ## What it finds
 *
 * Every column that layer encrypts: the manifest's fields, and on any other
 * model a text column that shares a manifest field's name. A value with a
 * prefix is one of three things:
 *
 *   - sealed: it opens under a key of its own row. Left alone, whatever it
 *     says. A value that opens is never written again.
 *   - text: it does not have the shape of an envelope, so nothing ever sealed
 *     it. `--confirm` encrypts it.
 *   - unreadable: it has the shape, and no key we hold opens it. It is a text
 *     that looks like an envelope, a damaged row, or a value under a key that
 *     is gone. A page that reads it is refused. It is listed, and encrypted
 *     only with `--include-unreadable`: if a key was taken away too early, put
 *     the key back instead. Encrypting it loses nothing, and the row then
 *     reads as the stored characters.
 *
 * ## How it writes
 *
 * As the application would: a tenant's row under the tenant's own key, a row
 * with no tenant under the master key. Each row is judged and written in one
 * transaction that holds the tenant row, so a key rotation waits for it and a
 * rotation already running finds the new value under the new key. The UPDATE
 * is conditional on the value that was judged.
 *
 * It refuses to run when `DATA_ENCRYPTION_KEY` does not open this database's
 * tenant keys: under the wrong key every value would look unreadable.
 *
 * Output is counts, model and field names and row ids. Never a value.
 *
 * ## Usage
 *   npx tsx scripts/seal-prefixed-text-main.ts                                 # dry run
 *   npx tsx scripts/seal-prefixed-text-main.ts --confirm                       # encrypt the text
 *   npx tsx scripts/seal-prefixed-text-main.ts --confirm --include-unreadable  # and the unreadable
 *   npx tsx scripts/seal-prefixed-text-main.ts --batch-size 100
 *
 * In the production image: `node dist/seal-prefixed-text.mjs`, same flags.
 */
import { Prisma, PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import {
    decryptField,
    decryptWithKeyOrPrevious,
    encryptField,
    encryptWithKey,
    getCiphertextVersion,
    isSealedEnvelope,
} from '@/lib/security/encryption';
import {
    ALL_ENCRYPTED_FIELD_NAMES,
    ENCRYPTED_FIELDS,
    isEncryptedModel,
} from '@/lib/security/encrypted-fields';
import { unwrapDek } from '@/lib/security/tenant-keys';
import { modelTable } from '@/lib/db/model-table';
import { assertNoUnknownArgs, readValueFlag } from './lib/value-flag';

export interface SealOptions {
    /** False (the default) reports and writes nothing. */
    confirm: boolean;
    /** Also encrypt values that look like an envelope and open under no key. */
    includeUnreadable: boolean;
    batchSize: number;
}

/** What one column held. `sealed` is healthy; the rest is what the run is about. */
export interface ColumnResult {
    model: string;
    field: string;
    sealed: number;
    text: number;
    unreadable: number;
    /** Encrypted by this run, or in a dry run what `--confirm` would encrypt. */
    encrypted: number;
    /** Rows of a tenant that has no key, so nothing can be judged or written. */
    noKey: number;
    /** Rows that were rewritten or removed while the run looked at them. */
    changed: number;
    errors: number;
}

export interface SealDeps {
    prisma: Pick<PrismaClient, '$queryRawUnsafe' | '$transaction'>;
    log: (line: string) => void;
}

export interface Column {
    model: string;
    field: string;
    hasTenant: boolean;
}

interface TenantKeys {
    primary: Buffer;
    previous: Buffer | null;
}

/** A stop of our own making, whose message names no stored value. */
class Refusal extends Error {}

type Verdict = 'sealed' | 'text' | 'unreadable' | 'noKey';
type Outcome = Verdict | 'encrypted' | 'changed';

const hasPrefix = (field: string) => `("${field}" LIKE 'v1:%' OR "${field}" LIKE 'v2:%')`;

/** Every (model, field) the encryption layer writes, as it decides it. */
export function encryptedColumns(): Column[] {
    return Prisma.dmmf.datamodel.models.flatMap((m) => {
        const fields = isEncryptedModel(m.name)
            ? ENCRYPTED_FIELDS[m.name]
            : m.fields.filter((f) => f.type === 'String' && ALL_ENCRYPTED_FIELD_NAMES.has(f.name)).map((f) => f.name);
        const hasTenant = m.fields.some((f) => f.name === 'tenantId');
        return fields.map((field) => ({ model: m.name, field, hasTenant }));
    });
}

function opens(open: () => unknown): boolean {
    try {
        open();
        return true;
    } catch {
        return false;
    }
}

function judge(value: string, keys: TenantKeys | null): Verdict {
    if (!isSealedEnvelope(value)) return 'text';
    const open = getCiphertextVersion(value) === 'v1'
        ? () => decryptField(value)
        : () => {
            if (!keys) throw new Error('no tenant key');
            return decryptWithKeyOrPrevious(keys.primary, keys.previous, value);
        };
    return opens(open) ? 'sealed' : 'unreadable';
}

type RawClient = Pick<PrismaClient, '$queryRawUnsafe'>;

/** The tenant's keys, or null when it has none. Throws when they do not unwrap. */
async function readTenantKeys(db: RawClient, tenantId: string, lock: '' | 'FOR SHARE'): Promise<TenantKeys | null> {
    const [row] = await db.$queryRawUnsafe<Array<{ encryptedDek: string | null; previousEncryptedDek: string | null }>>(
        `SELECT "encryptedDek", "previousEncryptedDek" FROM "Tenant" WHERE id = $1 ${lock}`,
        tenantId,
    );
    if (!row?.encryptedDek) return null;
    try {
        return {
            primary: unwrapDek(row.encryptedDek),
            previous: row.previousEncryptedDek ? unwrapDek(row.previousEncryptedDek) : null,
        };
    } catch {
        throw new Refusal('the key of this tenant does not open under DATA_ENCRYPTION_KEY');
    }
}

/** Refuse a run whose master key opens none of the tenant keys it can try. */
async function assertMasterKeyFits(db: RawClient): Promise<void> {
    const tenants = await db.$queryRawUnsafe<Array<{ encryptedDek: string }>>(
        `SELECT "encryptedDek" FROM "Tenant" WHERE "encryptedDek" IS NOT NULL ORDER BY id LIMIT 20`,
    );
    const fits = tenants.some((t) => opens(() => unwrapDek(t.encryptedDek)));
    if (tenants.length > 0 && !fits) {
        throw new Refusal('DATA_ENCRYPTION_KEY does not open the tenant keys of this database. Nothing was read or written.');
    }
}

/** Judge one row again under the tenant row's lock, and encrypt it if asked to. */
async function settle(
    deps: SealDeps,
    column: Column,
    row: { id: string; tenantId: string | null },
    options: SealOptions,
): Promise<{ verdict: Verdict | 'changed'; outcome: Outcome }> {
    const table = modelTable(column.model);
    return deps.prisma.$transaction(async (tx) => {
        const keys = row.tenantId ? await readTenantKeys(tx, row.tenantId, 'FOR SHARE') : null;
        const [current] = await tx.$queryRawUnsafe<Array<{ value: string }>>(
            `SELECT "${column.field}" AS value FROM ${table} WHERE id::text = $1 AND ${hasPrefix(column.field)}`,
            row.id,
        );
        if (!current) return { verdict: 'changed' as const, outcome: 'changed' as const };
        if (row.tenantId && !keys) return { verdict: 'noKey' as const, outcome: 'noKey' as const };

        const verdict = judge(current.value, keys);
        const wanted = verdict === 'text' || (verdict === 'unreadable' && options.includeUnreadable);
        if (!wanted) return { verdict, outcome: verdict };
        if (!options.confirm) return { verdict, outcome: 'encrypted' as const };

        const sealed = keys ? encryptWithKey(keys.primary, current.value) : encryptField(current.value);
        const updated = await tx.$executeRawUnsafe(
            `UPDATE ${table} SET "${column.field}" = $1 WHERE id::text = $2 AND "${column.field}" = $3`,
            sealed,
            row.id,
            current.value,
        );
        return { verdict, outcome: updated > 0 ? ('encrypted' as const) : ('changed' as const) };
    });
}

/** Why something failed. A database message can quote the row, so only its code is shown. */
function reasonOf(err: unknown): string {
    if (err instanceof Refusal) return err.message;
    if (!(err instanceof Prisma.PrismaClientKnownRequestError)) return err instanceof Error ? err.name : 'unknown';
    const code = (err.meta as { code?: unknown } | undefined)?.code;
    return typeof code === 'string' ? `${err.code} ${code}` : err.code;
}

async function sealColumn(
    deps: SealDeps,
    column: Column,
    options: SealOptions,
    keysOf: (tenantId: string) => Promise<TenantKeys | null>,
): Promise<ColumnResult> {
    const { model, field, hasTenant } = column;
    const out: ColumnResult = {
        model, field, sealed: 0, text: 0, unreadable: 0, encrypted: 0, noKey: 0, changed: 0, errors: 0,
    };
    // Keyset on id: a sealed value keeps its prefix, so the filter alone would
    // hand back the first page for ever. As text, because the domain tables
    // number their rows.
    let lastId = '';
    for (;;) {
        const rows = await deps.prisma.$queryRawUnsafe<Array<{ id: string; tenantId: string | null; value: string }>>(
            `SELECT id::text AS id, ${hasTenant ? '"tenantId"' : 'NULL::text AS "tenantId"'}, "${field}" AS value
             FROM ${modelTable(model)}
             WHERE ${hasPrefix(field)} AND id::text > $1
             ORDER BY id::text LIMIT $2`,
            lastId,
            options.batchSize,
        );
        for (const row of rows) {
            try {
                if (judge(row.value, row.tenantId ? await keysOf(row.tenantId) : null) === 'sealed') {
                    out.sealed++;
                    continue;
                }
                const { verdict, outcome } = await settle(deps, column, row, options);
                out[verdict]++;
                if (outcome === 'encrypted') out.encrypted++;
                else if (outcome === 'changed' && verdict !== 'changed') out.changed++;
                if (verdict !== 'sealed') {
                    deps.log(`${model}.${field} ${row.id} tenant=${row.tenantId ?? '-'} ${verdict} -> ${outcome === 'encrypted' && !options.confirm ? 'would encrypt' : outcome}`);
                }
            } catch (err) {
                out.errors++;
                deps.log(`${model}.${field} ${row.id} tenant=${row.tenantId ?? '-'} failed: ${reasonOf(err)}`);
            }
        }
        if (rows.length < options.batchSize) return out;
        lastId = rows[rows.length - 1].id;
    }
}

export async function sealPrefixedText(
    deps: SealDeps,
    options: SealOptions,
    columns: readonly Column[] = encryptedColumns(),
): Promise<ColumnResult[]> {
    await assertMasterKeyFits(deps.prisma);
    // A first look only: whatever it does not call sealed is read again under
    // the lock, so a key that moved during the run cannot decide anything.
    const cache = new Map<string, Promise<TenantKeys | null>>();
    const keysOf = (tenantId: string) => {
        const known = cache.get(tenantId) ?? readTenantKeys(deps.prisma, tenantId, '');
        cache.set(tenantId, known);
        return known;
    };
    const results: ColumnResult[] = [];
    for (const column of columns) results.push(await sealColumn(deps, column, options, keysOf));
    return results;
}

export function parseSealArgs(args: readonly string[]): SealOptions {
    assertNoUnknownArgs(args, ['confirm', 'include-unreadable'], ['batch-size']);
    const batchSize = Number(readValueFlag(args, 'batch-size') ?? '500');
    if (!Number.isInteger(batchSize) || batchSize < 1) throw new Error('--batch-size must be a whole number above 0');
    return {
        confirm: args.includes('--confirm'),
        includeUnreadable: args.includes('--include-unreadable'),
        batchSize,
    };
}

function printReport(results: readonly ColumnResult[], options: SealOptions): void {
    const total = (key: 'sealed' | 'text' | 'unreadable' | 'encrypted' | 'noKey' | 'changed' | 'errors') =>
        results.reduce((n, r) => n + r[key], 0);
    console.log(`\nValues with an envelope prefix, ${options.confirm ? 'CONFIRMED RUN' : 'DRY RUN, nothing written'}`);
    console.log(`  columns read:           ${results.length}`);
    console.log(`  sealed, left alone:     ${total('sealed')}`);
    console.log(`  text:                   ${total('text')}`);
    console.log(`  unreadable:             ${total('unreadable')}`);
    console.log(`  ${options.confirm ? 'encrypted:              ' : 'would encrypt:          '}${total('encrypted')}`);
    console.log(`  tenant has no key:      ${total('noKey')}`);
    console.log(`  changed meanwhile:      ${total('changed')}`);
    console.log(`  errors:                 ${total('errors')}`);
}

/** Exit codes: 0 done, 1 some row failed, 2 the run was refused or stopped. */
export async function main(argv: readonly string[]): Promise<number> {
    let options: SealOptions;
    try {
        options = parseSealArgs(argv);
    } catch (err) {
        console.error(err instanceof Error ? err.message : 'The arguments could not be read.');
        return 2;
    }
    const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL ?? '' }) });
    try {
        const results = await sealPrefixedText({ prisma, log: (line) => console.log(line) }, options);
        printReport(results, options);
        return results.some((r) => r.errors > 0) ? 1 : 0;
    } catch (err) {
        console.error(`Stopped: ${reasonOf(err)}`);
        return 2;
    } finally {
        await prisma.$disconnect();
    }
}
