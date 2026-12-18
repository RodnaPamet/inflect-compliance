/**
 * Enhanced test database helpers.
 *
 * Extends the existing db-helper.ts with:
 * - migrateTestDb(): run prisma migrate deploy against test DB
 * - resetDatabase(): truncate all tables for clean state
 * - prismaTestClient(): get a connected PrismaClient for tests
 * - getTestDatabaseUrl(): resolve the test database URL
 *
 * Usage (integration tests):
 *   import { DB_AVAILABLE } from './db-helper';
 *   import { prismaTestClient, resetDatabase } from '../helpers/db';
 *   if (!DB_AVAILABLE) { test.skip('DB not available', () => {}); return; }
 *   const prisma = prismaTestClient();
 *   afterAll(() => prisma.$disconnect());
 *   beforeEach(() => resetDatabase(prisma));
 */
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import * as path from 'path';
import * as fs from 'fs';
import * as crypto from 'crypto';
import { execSync } from 'child_process';
// Relative, not `@/`: Jest's globalSetup loads this file outside the module
// mapper, where the alias does not resolve.
import { TENANT_TX_OPTIONS } from '../../src/lib/db/concurrency-limits';

/**
 * The base/template test database URL.
 * Priority: DATABASE_URL_TEST env > .env.test > test container default > .env > fallback.
 */
export function getBaseTestDatabaseUrl(): string {
    // 1. Explicit test env var (set by CI scripts or jest.setup.js)
    if (process.env.DATABASE_URL_TEST) return process.env.DATABASE_URL_TEST;

    // 2. .env.test file
    const envTestPath = path.resolve(__dirname, '../../.env.test');
    try {
        const content = fs.readFileSync(envTestPath, 'utf8');
        const match = content.match(/^DATABASE_URL_TEST=["']?([^"'\n]*)["']?$/m)
            || content.match(/^DATABASE_URL=["']?([^"'\n]*)["']?$/m);
        if (match?.[1]) return match[1];
    } catch { /* no .env.test */ }

    // 3. Test container default (docker-compose.test.yml → port 5434)
    const testContainerUrl = 'postgresql://test:test@127.0.0.1:5434/inflect_test?schema=public';

    // 4. Parse from .env (dev database)
    const envPath = path.resolve(__dirname, '../../.env');
    try {
        const content = fs.readFileSync(envPath, 'utf8');
        const match = content.match(/^DATABASE_URL="(.*)"/m);
        if (match?.[1]) return match[1];
    } catch { /* no .env */ }

    // Return test container URL as preferred fallback over hard-coded dummy
    return testContainerUrl;
}

// ─── Per-worker DB isolation (flake fix 2026-06) ──────────────────────
//
// Integration tests share one DB and TRUNCATE in beforeEach — safe only
// serially (`test:ci --runInBand`). Run in PARALLEL (`jest`), workers
// truncate each other's data mid-test → deadlocks + data races. Fix:
// when Jest runs >1 worker, globalSetup TEMPLATE-clones the migrated
// base DB into one DB per worker and writes a marker; each worker then
// targets its own DB. Serial runs (CI) skip this and stay on the shared
// base DB — that path is unchanged.
//
// ─── Why the name carries a checkout tag (2026-08-19) ─────────────────
//
// The worker name used to be `<base>_w<id>` — a pure function of the
// database name in the URL. Two CHECKOUTS of this repo on one machine
// pointing at one Postgres therefore derive identical names, and
// globalSetup drops them with:
//
//     DROP DATABASE IF EXISTS "<name>" WITH (FORCE)
//
// `FORCE` calls pg_terminate_backend on every attached session first. So
// the second run to start does not race the first — it hangs up on it,
// mid-transaction. The symptom is "Test suite failed to run" with ZERO
// failed tests, in whichever DB-backed suite happened to be holding a
// connection: a suite that never got to speak, in a file unrelated to
// whatever either checkout was changing.
//
// Each checkout's marker then recorded the same names as its own, so two
// records claimed one set of databases. (Whether the marker itself is per
// checkout turned out to be a separate question; see the next section.)
//
// The tag is derived from the REPO ROOT, deliberately, and not from the
// URL: two checkouts can reach the same database by different routes
// (one via `.env.test`, another via this file's own default), so any
// scheme keyed on the connection string can agree by accident. The repo
// root cannot.
//
// One checkout behaves exactly as before — the tag is stable per path.
//
// RESIDUAL, on purpose: the shared BASE/template DB is still terminated
// before cloning (CREATE DATABASE ... TEMPLATE requires the template
// idle). That can still interrupt a SERIAL run (`--runInBand`) in another
// checkout, which stays on the base DB. Parallel-vs-parallel — the case
// that actually bites, since `npm test` is parallel — is fully isolated.

// ─── Why the marker's FILE NAME carries the tag too (2026-10-30) ──────
//
// The per-worker marker is the cross-process record globalSetup writes: the DB
// mode and the exact names it created. Workers read it to find their
// database, and teardown reads it to know what to drop. It lives under
// `node_modules/.cache/`, and it used to have one fixed name.
//
// Worktrees on the dev machine SYMLINK `node_modules` to the main
// checkout's, so that fixed name was one file for every worktree. Two
// worktrees running Jest at once: the later globalSetup overwrote the
// record, the earlier run's tests then connected to the OTHER checkout's
// databases, and the earlier run's teardown dropped the other run's
// databases `WITH (FORCE)` mid-run. The tag above kept the database NAMES
// apart and did nothing while the record carrying them was shared. Now the
// tag is in the marker's file name, so each checkout has its own record even
// in a shared directory.
//
// It is not in os.tmpdir(): a predictable name in the world-writable temp
// dir is a symlink-race vector (CodeQL js/insecure-temporary-file).
//
// ONE DEFINITION. The tag, the checkout root and the marker's naming live in
// `./test-db-checkout.js`, plain CommonJS, so that `jest.setup.js` (which
// must not load this file) requires the very same code. They are re-exported
// here so every existing importer keeps its spelling.
//
// And one marker per RUN, not per checkout (#4610): two runs in one checkout
// pointed at different base databases (the lock admits that) shared the
// checkout's file, and the later globalSetup overwrote the earlier run's
// record. globalSetup now names its run's marker in the environment its
// workers inherit, and every reader takes the path from there
// (`currentRunMarker`). The module's header has the rest.
import {
    CHECKOUT_ROOT,
    tagForRoot,
    checkoutTag,
    RUN_MARKER_ENV,
    runMarkerPath,
    newRunMarkerPath,
    publishRunMarker,
    currentRunMarker,
    reapDeadRunMarkers,
} from './test-db-checkout';

export {
    CHECKOUT_ROOT,
    tagForRoot,
    checkoutTag,
    RUN_MARKER_ENV,
    runMarkerPath,
    newRunMarkerPath,
    publishRunMarker,
    currentRunMarker,
    reapDeadRunMarkers,
};

export interface PerWorkerInfo {
    perWorker: boolean;
    count: number;
    baseName: string;
    baseUrl: string;
    /**
     * The exact per-worker database names globalSetup created. Teardown
     * drops THESE rather than recomputing them, so a future change to the
     * naming scheme can never orphan a set of databases that a running
     * teardown no longer knows how to name. Absent on markers written
     * before 2026-08-19; readers fall back to recomputing.
     */
    workerDbs?: string[];
}

/**
 * The database name for one worker. The single place the scheme is
 * spelled — globalSetup (create), teardown (drop) and getTestDatabaseUrl
 * (connect) must agree, and three hand-rolled copies is how they stop
 * agreeing.
 *
 * Postgres truncates identifiers at 63 bytes, silently. `inflect_test` +
 * tag + suffix is ~24, but a long base name could reach the limit and
 * two workers would then collapse onto ONE database — the exact bug this
 * function exists to prevent, wearing a different hat. So it refuses
 * instead of truncating.
 */
export function perWorkerDbName(baseName: string, workerId: string | number): string {
    const name = `${baseName}_${checkoutTag()}_w${workerId}`;
    if (Buffer.byteLength(name) > 63) {
        throw new Error(
            `Per-worker DB name exceeds Postgres' 63-byte identifier limit: ${name}. ` +
                `Postgres would truncate it silently and two workers could share one database. ` +
                `Shorten the base database name in the test DATABASE_URL.`,
        );
    }
    return name;
}

/**
 * One row of `pg_database` as the reaper needs to see it.
 */
export interface WorkerDbRow {
    readonly datname: string;
    /** Live backends attached, from `pg_stat_activity`. */
    readonly conns: number;
}

/**
 * Which per-worker databases is it SAFE for this run to drop? (#3356)
 *
 * A pure function because the selection is the whole danger and the
 * `DROP` loop around it is mechanical. Measured on the shared dev
 * Postgres: 215 per-worker databases, 8.7 GB, across 39 checkout tags —
 * residue from runs that were killed before `globalTeardown` could drop
 * what they created, which is what a timeout on a long local suite does.
 *
 * ─── Why the tag, and not liveness, is the safety property ──────────
 *
 * The obvious rule — "drop any per-worker database with no live
 * connection that is not ours" — is unsafe here, and the measurement
 * says so: **all 39 tags read `conns = 0`**, including 12 whose
 * checkout still exists on disk. A checkout BETWEEN test runs is
 * indistinguishable from an abandoned one by connection count, so that
 * rule would have deleted 11 live worktrees' databases out from under
 * them. Most of those are agent worktrees nested under
 * `.claude/worktrees/`, which a casual enumeration does not even see:
 * scanning one directory level found 2 live checkouts, and enumerating
 * properly (112 roots) found 12.
 *
 * So this selects ONLY databases bearing the caller's own
 * `checkoutTag()`. That is sound rather than merely cautious, because
 * the concurrent-run lock is per (checkout, base database) and is held
 * for the whole run: while we hold it, nothing else can be using a
 * database with our tag. Cross-tag residue is left to a human running
 * `npm run db:test:reap`.
 *
 * `conns === 0` is still required, as insurance for the case the lock
 * could not be taken and for anything this reasoning has not foreseen.
 *
 * @param rows   candidate rows, typically `datname LIKE '<base>%'`
 * @param baseName the base test database name
 * @param tag    THIS checkout's tag — never another's
 * @param keep   names the current run created and is about to use
 */
export function selectReapableWorkerDbs(
    rows: readonly WorkerDbRow[],
    baseName: string,
    tag: string,
    keep: readonly string[],
): string[] {
    // Built from the same two inputs `perWorkerDbName` composes, so a
    // change to the naming scheme cannot leave this matching the old one.
    const mine = new RegExp(
        `^${baseName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}_${tag}_w\\d+$`,
    );
    const kept = new Set(keep);
    return rows
        .filter((r) => mine.test(r.datname) && !kept.has(r.datname) && r.conns === 0)
        .map((r) => r.datname);
}

/** Swap the database name in a Postgres URL, preserving everything else. */
export function withDbName(url: string, dbName: string): string {
    const u = new URL(url);
    u.pathname = '/' + dbName;
    return u.toString();
}

/** The database name from a Postgres URL (`inflect_test`). */
export function getDbName(url: string): string {
    return new URL(url).pathname.replace(/^\//, '');
}

/** Admin connection string (to the `postgres` DB, no Prisma-only params). */
export function adminConnectionString(): string {
    const u = new URL(getBaseTestDatabaseUrl());
    u.pathname = '/postgres';
    u.search = '';
    return u.toString();
}

// --- One Jest run at a time, per (checkout, base database) (2026-09-06) ---
//
// The tag above keeps two CHECKOUTS apart. It does nothing for two
// CONCURRENT RUNS in ONE checkout: both derive the same tag, the same base
// name, and therefore the same `_w1` / `_w2` databases. globalSetup then
// DROPs those `WITH (FORCE)` and TEMPLATE-clones them, while
// `resetDatabase()` TRUNCATEs CASCADE inside the other run's `beforeEach`.
// Neither run is told anything. What surfaces is a deadlock, an FK
// violation, or a suite whose population vanished between its setup and its
// assertion -- failures that read as PRODUCT bugs, in files neither run
// touched, in whichever suite happened to be mid-transaction. That is not
// hypothetical: two agents sharing one worktree hit exactly this, and the
// time went into the product code before anyone suspected the harness.
//
// WHY A REFUSAL RATHER THAN A PER-RUN DATABASE NAME
//
// Folding a per-run discriminator (a pid, say) into the name would let both
// runs proceed -- but only for as long as teardown is reliable, and it
// demonstrably is not. globalTeardown does not run when a run is hard-killed
// (Ctrl-C, the OOM killer, an agent harness stopping a task), and the
// databases that run created outlive it. The cluster this was written
// against was already carrying nine such orphans, named for checkouts that
// no longer exist on the machine. A per-run discriminator multiplies that
// leak by every abandoned run, and the cost is paid later by somebody with
// no way to tell which orphan is still in use.
//
// A SESSION advisory lock has the opposite property: it is held by a
// connection, so the kernel releases it when the process dies. There is no
// state to clean up and nothing to orphan -- a killed run frees the lock on
// its way out. The price is that a second concurrent run is refused, which
// is the trade this repo takes elsewhere too: a loud stop beats a silent
// corruption.
//
// WHY THE KEY IS THE PAIR AND NOT EITHER HALF
//
// The key is (checkout tag, base database name) -- exactly the pair the
// database names are built from, so the lock is contended precisely when the
// names would collide.
//   - NOT the tag alone: a second run pointed at another base via
//     DATABASE_URL_TEST collides with no DATABASE, and refusing it would make
//     the escape hatch the refusal message offers a lie. Such a run used to
//     share this checkout's per-worker MARKER too, and overwrote the first
//     run's record. Each run now has a marker of its own, named in the
//     environment its workers inherit (#4610; `test-db-checkout.js`).
//   - NOT the base alone: separate git worktrees derive different tags and
//     therefore different databases. They are the workflow this repo actually
//     uses to run agents in parallel, and refusing them would be a
//     regression. (Two worktrees still share the BASE/template database for
//     the brief pg_terminate_backend + TEMPLATE clone -- the residual
//     documented at the top of this section, unchanged and out of scope.)
//
// The lock is taken on the `postgres` database (`adminConnectionString()`),
// because Postgres advisory locks are scoped per database and every run has
// to contend in the same one.

/** The `(int4, int4)` pair `pg_try_advisory_lock` is called with. */
export type TestDbRunLockKey = readonly [number, number];

/** Who is holding the lock, as far as `pg_stat_activity` can say. */
export interface TestDbRunLockHolder {
    /** The other run's `application_name` -- `inflect-jest-run:<its OS pid>`. */
    applicationName: string;
    /** The POSTGRES backend pid, not the other run's process id. */
    backendPid: number;
    /** ISO timestamp of when that connection opened. */
    backendStart: string;
    /** Null for a unix-socket or loopback-local connection. */
    clientAddr: string | null;
}

export type TestDbRunLockOutcome =
    | { status: 'acquired'; key: TestDbRunLockKey; release: () => Promise<void> }
    | {
          status: 'conflict';
          key: TestDbRunLockKey;
          holder: TestDbRunLockHolder | null;
          message: string;
      }
    /**
     * The check could not be made -- no reachable Postgres, or an unusable
     * URL. Its own state on purpose: "did not check" and "checked, found
     * nothing" are the same silence otherwise, and this repo has been bitten
     * by that shape before. Callers must SAY so rather than proceed quietly.
     */
    | { status: 'unchecked'; key: TestDbRunLockKey; reason: string };

/** Prefix of the `application_name` every run advertises itself under. */
export const RUN_LOCK_LABEL_PREFIX = 'inflect-jest-run:';

/**
 * The lock key for a (checkout, base database) pair.
 *
 * Pure, and takes both inputs explicitly, so the property that matters --
 * different pairs never collide -- is testable without a repo on disk. It
 * deliberately does NOT mention `JEST_WORKER_ID`: the lock is per RUN, and
 * the workers of one run are covered by the run that took it.
 *
 * Two signed int4s rather than one bigint: `pg_try_advisory_lock` accepts
 * both, and the int4 pair keeps the key out of JS `BigInt` entirely.
 */
export function testDbRunLockKey(repoRoot: string, baseName: string): TestDbRunLockKey {
    return testDbRunLockKeyForTag(tagForRoot(repoRoot), baseName);
}

/**
 * The same key from a checkout TAG rather than its root. A per-worker
 * database name carries the tag and not the root, so this is the form
 * `scripts/reap-test-databases.ts` needs to ask whether a run of the checkout
 * that owns `<base>_<tag>_w<N>` is live, including a checkout it could not
 * find on disk. The string hashed is unchanged, so every checkout, on any
 * branch, derives the same key for the same pair.
 */
export function testDbRunLockKeyForTag(tag: string, baseName: string): TestDbRunLockKey {
    const digest = crypto
        .createHash('sha256')
        .update(`inflect-test-db-run-lock ${tag} ${baseName}`)
        .digest();
    return [digest.readInt32BE(0), digest.readInt32BE(4)];
}

/** `testDbRunLockKey` for THIS checkout and the base DB it would use. */
export function currentTestDbRunLockKey(): TestDbRunLockKey {
    return testDbRunLockKey(CHECKOUT_ROOT, currentBaseNameOrUnknown());
}

function currentBaseNameOrUnknown(): string {
    try {
        return getDbName(getBaseTestDatabaseUrl());
    } catch {
        // An unusable URL still needs a key, so the caller reaches the
        // 'unchecked' branch below with a reason rather than crashing here.
        return '<unresolved>';
    }
}

function describeError(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
}

/**
 * The refusal text. Split out from the acquisition so it can be read and
 * asserted on without a database, and so the operator advice sits next to
 * the reasoning that produced it rather than inside a query handler.
 */
export function runLockConflictMessage(
    key: TestDbRunLockKey,
    holder: TestDbRunLockHolder | null,
    scope: string,
): string {
    const who = holder
        ? [
              `  holder:    ${holder.applicationName}  (the digits are that run's process id)`,
              `             postgres backend pid ${holder.backendPid}, connected ${holder.backendStart}` +
                  (holder.clientAddr ? `, from ${holder.clientAddr}` : ''),
          ]
        : [
              '  holder:    a session holds the lock but pg_stat_activity did not name it',
              '             (it ended mid-query, or this role cannot see other backends).',
          ];
    return [
        "Refusing to start: another Jest run already holds this checkout's test databases.",
        '',
        `  this run:  ${RUN_LOCK_LABEL_PREFIX}${process.pid}`,
        ...who,
        `  lock:      key ${key[0]}/${key[1]} -- ${scope}`,
        '',
        'Both runs derive the SAME per-worker database names, and both are',
        'destructive to them: globalSetup DROPs them WITH (FORCE) and TEMPLATE-clones',
        'them, and resetDatabase() TRUNCATEs CASCADE in every beforeEach. Continuing',
        'would demolish the other run mid-test, and the damage would surface as',
        'deadlocks, FK violations and empty tables in suites neither run changed --',
        'i.e. as product bugs that are not there.',
        '',
        'Do one of these instead:',
        '  - wait for the other run to finish. The lock is released when its process',
        '    exits, including when it is killed, so nothing has to be cleaned up;',
        '  - give this run its own database:',
        '        CREATE DATABASE inflect_test_scratch TEMPLATE inflect_test;',
        '        DATABASE_URL_TEST=postgresql://test:test@127.0.0.1:5434/inflect_test_scratch \\',
        '            node_modules/.bin/jest <paths>',
        '  - or run it from a separate git worktree, which derives its own tag.',
    ].join('\n');
}

/**
 * Try to take the run lock. Never throws: every failure is a named outcome,
 * because the caller (globalSetup) has to distinguish "somebody else is
 * running" from "there is no database here at all" and act differently.
 */
export async function acquireTestDbRunLock(
    opts: { key?: TestDbRunLockKey; adminUrl?: string; label?: string } = {},
): Promise<TestDbRunLockOutcome> {
    const key = opts.key ?? currentTestDbRunLockKey();
    const scope = `checkout ${checkoutTag()}, base "${currentBaseNameOrUnknown()}"`;

    let connectionString: string;
    try {
        connectionString = opts.adminUrl ?? adminConnectionString();
    } catch (err) {
        return {
            status: 'unchecked',
            key,
            reason: `test database URL is unusable: ${describeError(err)}`,
        };
    }

    // Lazy require, mirroring the pii-middleware require below: this module is
    // imported by every integration suite, and `pg` is only needed here.
    const { Client }: typeof import('pg') = require('pg');
    // The label is how the OTHER run gets named in the refusal. Postgres
    // truncates application_name at NAMEDATALEN-1, so keep it short.
    const applicationName = (opts.label ?? `${RUN_LOCK_LABEL_PREFIX}${process.pid}`).slice(0, 63);
    const client = new Client({ connectionString, application_name: applicationName });

    try {
        await client.connect();
    } catch (err) {
        await client.end().catch(() => {});
        return { status: 'unchecked', key, reason: `cannot reach Postgres (${describeError(err)})` };
    }

    try {
        const got = await client.query<{ locked: boolean }>(
            'SELECT pg_try_advisory_lock($1::int4, $2::int4) AS locked',
            [key[0], key[1]],
        );
        if (got.rows[0]?.locked === true) {
            return {
                status: 'acquired',
                key,
                release: async () => {
                    // Both are best-effort. Ending the connection releases a
                    // SESSION lock on its own, which is the property this
                    // design stands on -- the explicit unlock is only so a
                    // pooled or reused connection would also be correct.
                    await client
                        .query('SELECT pg_advisory_unlock($1::int4, $2::int4)', [key[0], key[1]])
                        .catch(() => {});
                    await client.end().catch(() => {});
                },
            };
        }
        const holder = await describeRunLockHolder(client, key);
        await client.end().catch(() => {});
        return {
            status: 'conflict',
            key,
            holder,
            message: runLockConflictMessage(key, holder, scope),
        };
    } catch (err) {
        await client.end().catch(() => {});
        return {
            status: 'unchecked',
            key,
            reason: `advisory-lock query failed (${describeError(err)})`,
        };
    }
}

async function describeRunLockHolder(
    client: import('pg').Client,
    key: TestDbRunLockKey,
): Promise<TestDbRunLockHolder | null> {
    try {
        // classid/objid are `oid` (unsigned); the key halves are signed int4.
        // Widen both sides to bigint rather than casting a negative int4 to
        // oid and relying on the wrap.
        const res = await client.query<{
            application_name: string | null;
            pid: number;
            backend_start: Date | string | null;
            client_addr: string | null;
        }>(
            `SELECT a.application_name, a.pid, a.backend_start, host(a.client_addr) AS client_addr
               FROM pg_locks l
               JOIN pg_stat_activity a ON a.pid = l.pid
              WHERE l.locktype = 'advisory'
                AND l.granted
                AND l.classid::bigint = $1
                AND l.objid::bigint = $2
              LIMIT 1`,
            [key[0] >>> 0, key[1] >>> 0],
        );
        const row = res.rows[0];
        if (!row) return null;
        return {
            applicationName: row.application_name || '(unnamed session)',
            backendPid: row.pid,
            backendStart: row.backend_start
                ? new Date(row.backend_start).toISOString()
                : '(unknown)',
            clientAddr: row.client_addr,
        };
    } catch {
        // Naming the holder is a nicety; refusing is the guarantee.
        return null;
    }
}

/**
 * globalSetup takes the lock and globalTeardown releases it, and they are two
 * separately-required modules -- so the handle is parked on `globalThis`
 * (the idiom teardown.ts already uses) rather than in module state. Both
 * halves live here so the key is spelled in exactly one place.
 */
type RunLockGlobals = typeof globalThis & {
    __inflectTestDbRunLock?: { release: () => Promise<void> };
};

export function rememberTestDbRunLock(outcome: TestDbRunLockOutcome): void {
    if (outcome.status !== 'acquired') return;
    (globalThis as RunLockGlobals).__inflectTestDbRunLock = { release: outcome.release };
}

export async function releaseTestDbRunLock(): Promise<void> {
    const g = globalThis as RunLockGlobals;
    const held = g.__inflectTestDbRunLock;
    if (!held) return;
    delete g.__inflectTestDbRunLock;
    await held.release().catch(() => {});
}

let _perWorker: PerWorkerInfo | undefined;
function readPerWorker(): PerWorkerInfo {
    if (_perWorker !== undefined) return _perWorker;
    // This run's marker, named by globalSetup. None named means globalSetup
    // did not start this process, and so created no per-worker databases.
    const marker = currentRunMarker();
    try {
        if (!marker) throw new Error('no run marker named');
        _perWorker = JSON.parse(fs.readFileSync(marker, 'utf8')) as PerWorkerInfo;
    } catch {
        _perWorker = { perWorker: false, count: 1, baseName: '', baseUrl: '' };
    }
    return _perWorker;
}

/**
 * True when Jest is running >1 worker (per-worker DB isolation active).
 * Timing-sensitive perf tests use this to skip under CPU contention —
 * their latency budgets are only meaningful in a serial run (CI uses
 * `--runInBand`, where this is false).
 */
export function isParallelRun(): boolean {
    return readPerWorker().perWorker;
}

/**
 * The test database URL for THIS worker. Falls back to the shared base
 * URL when per-worker isolation is off (serial runs / CI).
 */
export function getTestDatabaseUrl(): string {
    const info = readPerWorker();
    // Derive from the marker's base URL when per-worker isolation is on,
    // so the test client + jest.setup.js + globalSetup all agree on the
    // exact base (host/creds/dbname) before appending the worker suffix.
    if (!info.perWorker) return getBaseTestDatabaseUrl();
    const workerId = process.env.JEST_WORKER_ID || '1';
    const base = info.baseUrl || getBaseTestDatabaseUrl();
    return withDbName(base, perWorkerDbName(getDbName(base), workerId));
}

/**
 * Run prisma migrate deploy against the test database.
 * Should be called in globalSetup or once before all integration tests.
 */
export function migrateTestDb(): void {
    // Always migrate the BASE/template DB — globalSetup TEMPLATE-clones
    // it into per-worker DBs, so the migration only needs to run once.
    const url = getBaseTestDatabaseUrl();
    try {
        execSync('npx prisma migrate deploy', {
            cwd: path.resolve(__dirname, '../..'),
            env: { ...process.env, DATABASE_URL: url },
            stdio: 'pipe',
            timeout: 60_000,
        });
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(`[test-db] Migration failed (DB may not be running): ${msg.slice(0, 200)}`);
    }
}

// ─── "The shared DB is N migrations behind this branch" (#2640) ────────
//
// `globalSetup` skips `prisma migrate deploy` whenever CI=1, and the repo
// convention is that EVERY local run sets CI=1 — because a migrate from a
// worktree lands on a database several parallel sessions share. That guard
// is correct and stays.
//
// Its consequence is structural: the only code path that advances the
// shared test database is the `else` branch nobody is supposed to take, so
// the database falls behind `main` and NOTHING owns catching it up. It did,
// for two days, by one migration — and the symptom was not "your database
// is stale". It was
//
//     invalid input value for enum "NotificationType": "AGENT_RISK_ASSESSMENT_STALE"
//
// in four tests of a feature that was fine. One session diagnosed it as a
// product defect. The cost was hours and a cross-session exchange.
//
// So this is the alarm that guard needs. Three properties matter, and they
// are why the shape below is an OUTCOME rather than a boolean:
//
//  1. BEHIND FAILS THE RUN. A warning printed into Jest's startup noise is
//     only marginally better than silence — it scrolls past, and the failure
//     it predicted still arrives later wearing a product defect's clothes.
//     globalSetup throws on `behind`, so the run exits non-zero naming the
//     real cause at the moment it is cheapest to fix.
//  2. UNKNOWN IS NOT "UP TO DATE". An unreachable database, a database with
//     no migration history (one built by `prisma db push` keeps none), a
//     query that threw: each means the check DID NOT RUN. Calling any of
//     them "behind" would break the DB-free CI job and every offline run;
//     folding them into "current" would let the alarm go quiet, which is the
//     defect itself. They get their own status and say so out loud.
//  3. AHEAD IS NOT BEHIND. A database holding a migration this branch does
//     not carry is the normal state of a machine running several branches,
//     and that class is already owned by `npm run db:check-migration-drift`.
//     It is reported, never refused.
//
// Cost, since this runs on EVERY Jest boot: one short-lived connection and
// one read of ~300 rows. No transaction, no lock, no write.

/** Where `prisma migrate` writes `<name>/migration.sql`. */
export const MIGRATIONS_DIR = path.resolve(__dirname, '../../prisma/migrations');

export interface MigrationDriftReport {
    /** Migration directories on this branch. */
    onDisk: number;
    /** Rows in `_prisma_migrations` describing a migration actually run. */
    applied: number;
    /** On disk, never applied to this database — it is BEHIND by these. */
    behind: string[];
    /** Applied to this database, absent from this branch — informational. */
    ahead: string[];
}

export type TestDbMigrationDriftOutcome =
    | { status: 'current'; report: MigrationDriftReport; database: string }
    | { status: 'behind'; report: MigrationDriftReport; database: string; message: string }
    | { status: 'unknown'; reason: string };

/**
 * The comparison, as a pure function of two name lists — so the decision can
 * be exercised without a Postgres, and so the live path below is nothing but
 * I/O around it.
 */
export function compareMigrations(
    onDisk: readonly string[],
    applied: readonly string[],
): MigrationDriftReport {
    const appliedSet = new Set(applied);
    const diskSet = new Set(onDisk);
    return {
        onDisk: diskSet.size,
        applied: appliedSet.size,
        // Prisma's directory names are timestamp-prefixed, so lexicographic
        // order is chronological: the first name printed is the oldest one
        // this database is missing.
        behind: [...diskSet].filter((m) => !appliedSet.has(m)).sort(),
        ahead: [...appliedSet].filter((m) => !diskSet.has(m)).sort(),
    };
}

/** Migration directory names on this branch, oldest first. */
export function migrationsOnDisk(dir: string = MIGRATIONS_DIR): string[] {
    return fs
        .readdirSync(dir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort();
}

/** Password out, everything else intact — this string gets printed. */
function redactDbUrl(url: string): string {
    return url.replace(/:[^:@/]*@/, ':***@');
}

/**
 * The refusal. It has to survive being read in a scroll of Jest output by
 * somebody who believes they are looking at a product failure, so it names
 * the database, the exact missing migrations, and the one command that fixes
 * it.
 */
export function migrationDriftRefusal(report: MigrationDriftReport, database: string): string {
    const n = report.behind.length;
    return [
        `[test-setup] REFUSING TO RUN: the shared test database is ${n} migration${n === 1 ? '' : 's'} behind this branch.`,
        '',
        `[test-setup]   database: ${database}`,
        `[test-setup]   applied there: ${report.applied} of the ${report.onDisk} migrations on this branch`,
        '',
        '[test-setup]   Missing, oldest first:',
        ...report.behind.map((m) => `[test-setup]     - ${m}`),
        '',
        '[test-setup]   Catch it up — forward-only, applies exactly the migrations above:',
        '[test-setup]',
        '[test-setup]       npm run db:test:catchup',
        '[test-setup]',
        '[test-setup]   Why this REFUSES rather than warns: the schema this run would test',
        '[test-setup]   against is not the schema on this branch. Carrying on fails later, in',
        '[test-setup]   whichever suite first touches the new column or enum, as something that',
        '[test-setup]   reads like a product defect — `invalid input value for enum ...` is the',
        '[test-setup]   one that cost hours (#2640). CI=1 correctly skips migrate on a shared',
        '[test-setup]   database; this is the alarm that guard needs.',
    ].join('\n');
}

/**
 * Is the database this run is about to test against missing any migration on
 * this branch?
 *
 * Never throws for an expected condition: an unreachable database, one with
 * no migration history, or a query that failed are all `unknown` — a result
 * rather than a crash, and explicitly NOT "up to date".
 */
export async function checkTestDbMigrationDrift(
    opts: { url?: string; migrationsDir?: string } = {},
): Promise<TestDbMigrationDriftOutcome> {
    let url: string;
    try {
        url = opts.url ?? getBaseTestDatabaseUrl();
    } catch (err) {
        return { status: 'unknown', reason: `test database URL is unusable: ${describeError(err)}` };
    }

    let onDisk: string[];
    try {
        onDisk = migrationsOnDisk(opts.migrationsDir ?? MIGRATIONS_DIR);
    } catch (err) {
        return {
            status: 'unknown',
            reason: `cannot read prisma/migrations (${describeError(err)})`,
        };
    }
    if (onDisk.length === 0) {
        return { status: 'unknown', reason: 'prisma/migrations holds no migrations to compare' };
    }

    // Prisma-only query parameters (`?schema=`) are not `pg` connection
    // parameters; `adminConnectionString()` drops them for the same reason.
    let connectionString: string;
    try {
        const u = new URL(url);
        u.search = '';
        connectionString = u.toString();
    } catch (err) {
        return {
            status: 'unknown',
            reason: `test database URL is unparseable (${describeError(err)})`,
        };
    }

    // Lazy require, mirroring acquireTestDbRunLock above: this module is
    // imported by every integration suite and `pg` is only needed here.
    const { Client }: typeof import('pg') = require('pg');
    const client = new Client({
        connectionString,
        application_name: 'inflect-jest-drift-check',
        // Bounded on both sides: this runs before every suite, including the
        // DB-free CI job where nothing is listening.
        connectionTimeoutMillis: 5_000,
        query_timeout: 5_000,
    });

    try {
        await client.connect();
    } catch (err) {
        await client.end().catch(() => {});
        return {
            status: 'unknown',
            reason: `cannot reach the test database (${describeError(err)})`,
        };
    }

    const database = redactDbUrl(connectionString);
    try {
        // Only rows describing a migration this database actually RAN.
        // Rolled-back and unfinished rows describe an attempt; counting them
        // as applied would hide a real gap.
        const res = await client.query<{ migration_name: string }>(
            `SELECT migration_name
               FROM _prisma_migrations
              WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`,
        );
        const report = compareMigrations(
            onDisk,
            res.rows.map((r) => r.migration_name),
        );
        if (report.applied === 0) {
            // An empty history is not "behind by everything": a database built
            // with `prisma db push` keeps no history at all, and refusing it
            // would block a setup that works.
            return {
                status: 'unknown',
                reason:
                    `${database} has an empty migration history — nothing to compare ` +
                    `(a \`prisma db push\` database keeps none)`,
            };
        }
        if (report.behind.length > 0) {
            return {
                status: 'behind',
                report,
                database,
                message: migrationDriftRefusal(report, database),
            };
        }
        return { status: 'current', report, database };
    } catch (err) {
        return {
            status: 'unknown',
            reason:
                `could not read _prisma_migrations on ${database} (${describeError(err)}) — ` +
                `that is "NOT CHECKED", not "no drift"`,
        };
    } finally {
        await client.end().catch(() => {});
    }
}

/**
 * Create and return a PrismaClient connected to the test database.
 *
 * Prisma 7 — connections go through the adapter pattern instead of
 * `datasources: { db: { url } }`. The PII encryption middleware is
 * wired via `$extends` (was `$use` in v5). Both adapters take the
 * same env-derived URL.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let _client: any = null;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function prismaTestClient(): any {
    if (!_client) {
        const url = getTestDatabaseUrl();
        const adapter = new PrismaPg({ connectionString: url });
        const base = new PrismaClient({ adapter, transactionOptions: TENANT_TX_OPTIONS });
        // GAP-21: wire the same PII middleware production uses so
        // integration tests that write to encrypted-only models
        // (User, UserIdentityLink) auto-populate the
        // *Hash columns. Tests that need to bypass the middleware
        // (e.g. rls-isolation.test.ts) construct their own raw
        // PrismaClient and provide emailHash explicitly.
        //
        // Lazy require keeps this file importable from jest's
        // globalSetup context (which doesn't apply the moduleNameMapper
        // for the `@/` alias).

        const { withPiiEncryptionExtension } = require('../../src/lib/security/pii-middleware');
        _client = withPiiEncryptionExtension(base);
    }
    return _client;
}

/**
 * The tables `resetDatabase` names explicitly. Everything reachable from
 * one of these by a foreign key is cleared too, by CASCADE — measured at
 * 105 of the 221 public base tables on 2026-09-07 against the migrated
 * `inflect_test` schema. So this list is a set of ROOTS, not an
 * inventory: a new child table of `Control` needs no entry here.
 *
 * Every name must exist. `resolveResetTables` refuses the whole reset if
 * one does not — see the note on that function for why silence was worse.
 *
 * ── Six names were removed on 2026-09-07
 * They had stopped naming tables and were failing into a bare `catch {}`
 * on every single call. Five of the six cost nothing: they had simply
 * been renamed, and each successor is reached anyway as the child of a
 * root that IS listed (verified against the cascade closure above):
 *
 *     ControlRiskLink   → RiskControl              (child of Control, Risk)
 *     ControlAssetLink  → ControlAsset             (child of Control, Asset)
 *     TestPlan          → ControlTestPlan          (child of Control)
 *     TestRun           → ControlTestRun           (child of ControlTestPlan)
 *     TestRunEvidence   → ControlTestEvidenceLink  (child of ControlTestRun)
 *
 * The sixth is not like the others and is worth knowing about:
 * `Membership` → `TenantMembership`, whose parents are `Tenant` and
 * `User` — NEITHER of which is a root here. So it was NOT in the cascade
 * closure, and this helper silently did not clear memberships from the
 * rename until 2026-10-15.
 *
 * ── WHY IT IS A ROOT NOW (#3597) ──────────────────────────────────────
 *
 * The note here used to say this was "left as-is deliberately", because
 * adding it "would change what every `beforeEach(() => resetDatabase(...))`
 * in the suite sees — memberships would vanish while their tenants and
 * users survived" — and closed by hoping the next reader would not be the
 * third to rediscover it. They were. The hazard was real and the
 * population was never measured; measured, it is EMPTY:
 *
 *     test files total                               2322
 *     files using resetDatabase                        69
 *       · inside beforeAll                             53
 *       · top level / a helper                         10
 *       · inside afterAll                               6
 *       · inside beforeEach                             3
 *     of those 3, creating a membership in beforeAll    0
 *
 * No suite resets between tests while depending on a membership made
 * once. So the behavioural change the note was protecting against has
 * nobody to affect, and leaving it out had a cost that was being paid:
 * 158 suites clean up a `User`/`Tenant` fixture by hand and about 90 of
 * them delete the USER first, which a surviving membership turns into
 * `Foreign key constraint violated on TenantMembership_userId_fkey` —
 * failing every test in the file on something none of them is about.
 * That is what #3597 was: 35 failures in `external-write-policy`, all of
 * them this.
 *
 * `TRUNCATE ... CASCADE` on it reaches nothing further: nothing in the
 * schema holds a foreign key INTO `TenantMembership`. The references to
 * it (`User.memberships`, `Organization.provisionedTenantMemberships`,
 * `TenantCustomRole.memberships`) are all parent sides, where the child
 * holds the key.
 */
export const RESET_TABLES: readonly string[] = [
    // ── Tenant-scoped roots whose PARENT is deliberately not one ─────────
    //
    // `Tenant` and `User` survive a reset so fixtures can, which means every
    // table hanging off them alone is outside the cascade closure. Two of
    // those were being left behind and both turned a hand-rolled fixture
    // cleanup into a whole-file failure (#3597):
    //
    //   TenantMembership       blocks `user.deleteMany`   (userId_fkey)
    //   IntegrationConnection  blocks `tenant.deleteMany` (tenantId_fkey)
    //
    // Added together because the second only became visible once the first was
    // fixed — the suite moved from one FK wall straight to the next, which is
    // what a leak of this shape looks like from inside a `beforeAll`.
    //
    // Both are safe for the same measured reason: of 69 files using this
    // helper, only 3 reset inside `beforeEach`, and none of those creates a
    // membership or a connection in `beforeAll`. See the docblock above.
    'TenantMembership',
    'IntegrationConnection',
    //
    // `Employee` is the same shape and was found the same way (#3801). Its only
    // relations are `tenant` and a self-relation (`manager`/`reports`), so it
    // hangs off `Tenant` alone and survived every reset.
    //
    // What that cost: `tests/integration/legacy-adjudication.test.ts` passes on
    // a clean table and fails on a re-run — 14 pass leaving 2 `Employee` rows
    // behind, then the second run fails all 14 on
    // `Employee_tenantId_workEmail_key`, because the suite's fixtures use a
    // FIXED `workEmail`.
    //
    // Why CI stayed green is NOT that it was immune. The Test shards run
    // `jest --runInBand`, and the per-worker cloning below gates on
    // `maxWorkers > 1`, so CI is on the shared base DB: a row left by one
    // suite is still there for the next one in the same shard. What saved it
    // is only that no two suites collide on the same `(tenantId, workEmail)` —
    // and `--shard=K/N` re-groups files as they are added, so that is luck
    // with a moving denominator, not a property. A new database per CI run is
    // what stops it ACCUMULATING; locally the database persists, which is why
    // re-running one suite fires it immediately and is how it was found.
    //
    // Safe for the same measured reason as the two above, re-measured for this
    // table on 2026-10-20: of 88 files using this helper, 3 reset inside
    // `beforeEach`, and none of those creates an `Employee` in `beforeAll`.
    // 15 suites create one; all of them create it after the reset.
    'Employee',
    //
    // ── The other nineteen, added together (#3804) ───────────────────────
    //
    // Same shape as the three above, found by deriving the population rather
    // than by being bitten: a model outside the cascade closure that a
    // `resetDatabase`-calling suite creates. That is 22 models; these are the
    // 19 that were still unlisted after #3801.
    //
    // ONE safety argument covers all of them, which is why they go in
    // together rather than one ticket at a time. The argument is #3597's,
    // re-measured on 2026-10-20: of the 88 files using this helper, 3 reset
    // inside `beforeEach` — `task-due-notification`, `task-key-sequence` and
    // `wave-features-rls` — and NONE of the three creates any of these 19 in
    // `beforeAll`. So no suite can lose a fixture it made once and expected to
    // survive a reset between tests.
    //
    // NONE of the 19 was a live defect when they were added, and saying so is
    // the honest framing: this is hardening, not a bug fix. Two things were
    // holding them up, neither of them this list. Nearly every suite
    // hand-deletes what it creates (`AiSystem`: 27 creators, 28 cleaners), and
    // the ones that do not use a per-run tenant id, so last run's row belongs
    // to a tenant this run never queries.
    //
    // That second mechanism is worth recording because it falsified a
    // prediction. `TenantInvite` looked like the next `Employee` — created by
    // a resetting suite, keyed `(tenantId, email)`, with no cleanup of its own,
    // and `owner-custom-role` asserts `tenantInvite.count(...) === 0` BEFORE
    // creating one. Run twice on one database it passes, because `a.tenantId`
    // is fresh each run and the stale invite hangs off the previous tenant.
    // `Employee` was reachable precisely because `legacy-adjudication` pins
    // `TENANT = 'adj-tenant'` and fixed `workEmail`s.
    //
    // So what this buys is the removal of a standing requirement that every
    // author of every future fixture remember to hand-clean, in a list whose
    // whole purpose is to make that unnecessary.
    //
    // Verified by running the 50 suites that create any of them TWICE against
    // one database, before and after — a single green run is what hid #3801.
    'AgentKillSwitch',
    'AgentKillSwitchDrill',
    'AiSystem',
    'AuditWorkpaper',
    'ExternalToolParameterSet',
    'ExternalToolPriorStateRead',
    'IdentityDepartmentGroupRule',
    'McpToolManifestPin',
    'PreHire',
    'ProcessMap',
    'ReportTemplate',
    'RiskSuggestionSession',
    'ScannerRun',
    'TenantCustomRole',
    'TenantInvite',
    'TenantNotificationSettings',
    'TenantSecuritySettings',
    'TrainingCourse',
    'UserCalendarConnection',
    //
    // ── The host-consumer tables (#3861) ─────────────────────────────────
    //
    // Added because the guard from #3804 demanded them the moment a suite
    // first created a row — `reset-tables-covers-fixture-written-orphans`
    // named both and the file that writes them. Which is the point of it: the
    // three incidents before it (#3597 twice, #3801) were all found by a
    // failing suite instead.
    //
    // Both are parented by `Tenant` alone. `HostConsumerMessage` deliberately
    // holds NO foreign key to `HostConsumer` — the evidence has to outlive the
    // principal — which is exactly what puts it outside the cascade closure.
    //
    // Being TRUNCATEd here does not contradict their being RETAINED by the
    // tenant purge: that purge skips them when deleting a tenant's data in
    // production, and this list clears a test database between suites. Two
    // different mechanisms, one of which is not production at all.
    'HostConsumerMessage',
    'HostConsumerKillSwitch',
    // A workspace's module opt-out (Inflect Business P02.1a), parented by
    // `Tenant` alone. Added when the restricted-access suite first wrote one
    // (P02.2b) and the guard named it.
    'TenantModuleOptOut',
    // A module's outbox event (P02.3b), parented by `Tenant` alone.
    'ModuleOutboxEvent',
    'AuditLog', 'TaskLink', 'TaskComment', 'TaskWatcher', 'Task',
    'EvidenceReview', 'Evidence', 'FileRecord',
    'ControlRequirementLink',
    'Control', 'Risk', 'Asset',
    'AuditPackItem', 'AuditPack', 'AuditCycle',
    'PolicyVersion', 'Policy',
    'VendorDocument', 'VendorAssessment', 'VendorContact', 'Vendor',
    'Framework', 'FrameworkRequirement',
];

/**
 * Check every name in `tables` against `information_schema` and return
 * them, or throw naming the ones that are not there.
 *
 * ## Why this exists
 * The truncate loop this replaced wrapped each statement in a bare
 * `catch {}` commented "Table may not exist in schema — skip silently".
 * A renamed or mistyped table therefore became a no-op that nothing
 * reported: the reset quietly stopped resetting that table and every
 * suite stayed green until one of them saw a row it did not create.
 * Six of the twenty-nine names in the old list were in exactly that
 * state, and had been for long enough that nobody could say when.
 *
 * An absence has to be distinguishable from a success, so this refuses
 * loudly instead. Split out from `resetDatabase` so the refusal is
 * reachable from a test with a name that does not exist — proving the
 * check can fail is the only way to know it can also pass for a reason.
 */
/**
 * Every application table in the two Postgres schemas (owner decision 808:
 * `public`, and the PM module's `pm`), by name, with its schema. Prisma keeps
 * model names unique across schemas, so a name names one table.
 */
async function presentTables(prisma: PrismaClient): Promise<Map<string, string>> {
    // No parameters and no interpolation: the whole table list comes back
    // and the comparison happens in JS.
    const rows = await prisma.$queryRawUnsafe<{ table_name: string; table_schema: string }[]>(
        `SELECT table_name, table_schema FROM information_schema.tables
          WHERE table_schema IN ('public', 'pm') AND table_type = 'BASE TABLE'`,
    );
    return new Map(rows.map((r) => [r.table_name, r.table_schema]));
}

export async function resolveResetTables(
    prisma: PrismaClient,
    tables: readonly string[] = RESET_TABLES,
): Promise<string[]> {
    return (await resolveResetTargets(prisma, tables)).map((t) => t.name);
}

/**
 * The listed tables that exist, each with the schema it was found in, from
 * ONE catalogue read: the reset is one query and one statement whatever the
 * list's length (`tests/integration/reset-database-truncates-what-it-names.test.ts`).
 */
async function resolveResetTargets(
    prisma: PrismaClient,
    tables: readonly string[],
): Promise<{ name: string; schema: string }[]> {
    const present = await presentTables(prisma);
    const missing = tables.filter((t) => !present.has(t));
    if (missing.length > 0) {
        throw new Error(
            `[test-db] resetDatabase cannot run: ${missing.length} of ${tables.length} ` +
                `listed table(s) do not exist in the test database — ${missing.join(', ')}. ` +
                `A name here that names nothing is a table that silently stops being reset. ` +
                `Either the migration that renamed or dropped it needs the same edit in ` +
                `RESET_TABLES (tests/helpers/db.ts), or the test database is behind ` +
                `\`prisma migrate deploy\`.`,
        );
    }
    // Returned in the caller's order, so concurrent resets request the
    // same locks in the same sequence and cannot deadlock against
    // each other.
    return tables.filter((t) => present.has(t)).map((name) => ({ name, schema: present.get(name) as string }));
}

/**
 * Truncate the application tables in the test database.
 * Preserves system tables (_prisma_migrations, etc).
 *
 * ## One statement, on purpose
 * This used to issue one `TRUNCATE TABLE x CASCADE` per table in a loop
 * — twenty-nine statements (six of which always threw and were
 * swallowed), each its own round trip, each taking and then releasing
 * its own ACCESS EXCLUSIVE lock. On an idle machine that is merely
 * wasteful. Under concurrent load each acquisition queues behind
 * whatever else is touching that table, and the total is bounded by
 * nothing the caller controls: the reported symptom was
 * `tests/integration/agent-registry-isolation.test.ts` failing its
 * `beforeAll` with "Exceeded timeout of 30000 ms for a hook" while
 * passing on an idle box (#2350).
 *
 * Postgres takes a list, so all of it is one statement: one round trip,
 * one lock-acquisition phase, and the locks held together for a single
 * transaction rather than taken and dropped twenty-nine times.
 *
 * Measured 2026-09-07 on an isolated clone of the migrated test schema,
 * all tables empty, on the shared dev box (8 cores, Postgres on
 * 127.0.0.1:5434), per-reset medians:
 *
 *   one client, load average ~4 :  10.5s → 4.7s
 *   four clients on one DB,
 *   load average ~5             :  31.6s → 9.6s   (worst sample 38.4s → 20.6s)
 *
 * The second row is the one that matters: the old median alone exceeded
 * the 30s hook budget. These are wall-clock figures from one machine
 * under a stated load — they are here to show the SHAPE of the change,
 * and nothing asserts them.
 */
export async function resetDatabase(prisma: PrismaClient): Promise<void> {
    const targets = await resolveResetTargets(prisma, RESET_TABLES);
    if (targets.length === 0) return;
    // Safe to interpolate: every name survived the information_schema
    // check above, so each is a real identifier in this database, and each
    // is qualified by the schema it was found in (`public` or `pm`).
    const list = targets.map((t) => `"${t.schema}"."${t.name}"`).join(', ');
    await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${list} CASCADE`);
}

/**
 * Disconnect the singleton test client.
 */
export async function disconnectTestClient(): Promise<void> {
    if (_client) {
        await _client.$disconnect();
        _client = null;
    }
}
