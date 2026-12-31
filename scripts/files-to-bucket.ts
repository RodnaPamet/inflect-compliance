/**
 * Move stored files from the server's disk to the files bucket, in three steps
 * that each run alone, are safe to repeat and safe to interrupt.
 *
 *   copy          put every file on the disk into the bucket, if it is not there
 *   rows          point each record at the bucket, once its copy is proved
 *   remove-local  delete the disk's copy of each file the bucket holds
 *
 * Without `--confirm` a step only reports, and changes nothing anywhere.
 *
 * **copy** walks the disk, not the database: some files are known by their key
 * alone (a person's photo, a generated report or export) or by a record another
 * table keeps. It creates only what is missing and never overwrites. Each new
 * object is read back and its SHA-256 compared with what was read from the disk;
 * then, while time is left, the ones that were already there are compared too.
 * The one thing it deletes is a copy it has just made of a file that was deleted
 * or changed on the disk meanwhile, or that did not read back the same.
 *
 * **rows** covers every table that names a store (`MOVED`, held to the schema by
 * `tests/unit/files-to-bucket.test.ts`). A row is changed only when the bucket's
 * object has the size AND the SHA-256 the row records, and only if the row still
 * says what it said when it was read. It refuses while new files still go to the
 * disk. A row with no file in either place lost it before this and is counted.
 *
 * **remove-local** refuses while new files go to the disk, while any record
 * whose file is on the disk still names it, and while any file on the disk is
 * younger than 30 days: nothing has been written there since the switch, so the
 * youngest file says how long ago that was. It then deletes a file only after
 * reading both copies and finding them the same.
 *
 * It runs as the database's own role, not as a workspace: every table here has a
 * policy for that (`superuser_bypass`), and no workspace could see them all.
 *
 * It prints counts and sizes only, never a key, a name or an id, because the log
 * of the `VM apply` actions that run it is public (`deploy/vm-apply/remote.sh`,
 * which keeps only lines starting `[files-to-bucket] `).
 *
 *   node dist/files-to-bucket.mjs copy|rows|remove-local [--confirm]
 *
 * Exit 0: the step did all of its work, or the report found nothing in its way.
 * Exit 1 otherwise, and the last line says why.
 */
import crypto from 'crypto';
import { createReadStream, type Stats } from 'fs';
import fs from 'fs/promises';
import path from 'path';
import type { Readable } from 'stream';

import { env } from '@/env';
import { prisma } from '@/lib/prisma';
import { localStorageRoot } from '@/lib/storage/local-provider';
import { S3StorageProvider } from '@/lib/storage/s3-provider';
import type { HeadResult } from '@/lib/storage/types';

/** The tables whose rows this program points at the bucket, and their store column. */
export const MOVED = { FileRecord: 'storageProvider', StoredFile: 'provider' } as const;

/** Tables that name a store and are left as they are, each with its reason. */
export const NOT_MOVED: Readonly<Record<string, string>> = {
    StoredFileRemoval: 'the queue of deletions still to do; a deletion reaches every store',
    StoredUpload: 'an upload still arriving; it ends within days, in the store it began in',
};

/** How long the disk keeps its copy after the switch (owner decision, 2026-12-26). */
export const KEEP_LOCAL_DAYS = 30;

/** A run stops starting new work after this, well inside the workflow's own limit. */
const RUN_MINUTES = 15;
const AT_ONCE = 4;
const PAGE = 200;
const DAY_MS = 86_400_000;

export interface Options {
    readonly confirm: boolean;
    readonly out?: (line: string) => void;
    readonly now?: () => number;
    readonly minutes?: number;
}

interface LocalFile {
    readonly key: string;
    readonly file: string;
    readonly stat: Stats;
}

class Tally {
    count = 0;
    bytes = 0;
    add(bytes = 0): void {
        this.count += 1;
        this.bytes += bytes;
    }
    toString(): string {
        return `${this.count} (${(this.bytes / 1024 ** 2).toFixed(1)} MB)`;
    }
}

async function sha256Of(stream: Readable): Promise<string> {
    const hash = crypto.createHash('sha256');
    for await (const chunk of stream) hash.update(chunk as Buffer);
    return hash.digest('hex');
}

const statOf = (file: string): Promise<Stats | null> =>
    fs.stat(file).catch((err: NodeJS.ErrnoException) => {
        if (err.code === 'ENOENT') return null;
        throw err;
    });

/** Run `work` over `items`, a few at a time. The first throw ends it. */
async function pool<T>(items: AsyncIterable<T> | Iterable<T>, work: (item: T) => Promise<void>): Promise<void> {
    const running = new Set<Promise<void>>();
    let broke: { err: unknown } | undefined;
    for await (const item of items) {
        const one = work(item).catch((err: unknown) => { broke ??= { err }; }).finally(() => running.delete(one));
        running.add(one);
        if (running.size >= AT_ONCE) await Promise.race(running);
        if (broke) break;
    }
    await Promise.all(running);
    if (broke) throw broke.err;
}

export async function filesToBucket(step: 'copy' | 'rows' | 'remove-local', options: Options): Promise<number> {
    const { confirm, out = (line: string) => console.info(line), now = Date.now, minutes = RUN_MINUTES } = options;
    const say = (line: string) => out(`[files-to-bucket] ${line}`);
    const end = (done: boolean, line: string): number => {
        say(`RESULT: ${line}`);
        return done ? 0 : 1;
    };
    const refuse = (why: string): number => end(false, `refused, nothing was changed: ${why}`);
    if (!env.S3_BUCKET || !env.S3_ACCESS_KEY_ID || !env.S3_SECRET_ACCESS_KEY) return refuse('the bucket is not configured');
    if (step !== 'copy' && env.STORAGE_PROVIDER !== 's3') return refuse('new files still go to the disk');

    const root = localStorageRoot();
    const bucket = new S3StorageProvider();
    const deadline = now() + minutes * 60_000;
    const timeIsUp = () => now() >= deadline;
    const errors = new Map<string, number>();
    /** Something that went wrong with one file: counted by its kind, and the run goes on. */
    const failed = (err: unknown): void => {
        const { name, code, $metadata } = (err ?? {}) as { name?: string; code?: string; $metadata?: { httpStatusCode?: number } };
        const kind = [name ?? 'Error', $metadata?.httpStatusCode ?? code].filter(Boolean).join(' ');
        errors.set(kind, (errors.get(kind) ?? 0) + 1);
    };
    const sayErrors = (): number => {
        for (const [kind, count] of errors) say(`failed: ${count} x ${kind}`);
        return [...errors.values()].reduce((a, b) => a + b, 0);
    };

    const inBucket = async (key: string): Promise<HeadResult | null> => {
        try {
            return await bucket.head(key);
        } catch (err) {
            const { name, $metadata } = err as { name?: string; $metadata?: { httpStatusCode?: number } };
            if (name === 'NotFound' || name === 'NoSuchKey' || $metadata?.httpStatusCode === 404) return null;
            throw err;
        }
    };
    const onDisk = (key: string): Promise<Stats | null> => statOf(path.join(root, key));

    // What waits on the disk to become a file is not one: the project module's
    // staging, a store's own working folder (a dot), a write in progress.
    const staging = env.PM_FILE_UPLOAD_STAGING_PATH ? path.resolve(env.PM_FILE_UPLOAD_STAGING_PATH) : null;
    async function* filesUnder(dir: string): AsyncGenerator<LocalFile> {
        // A folder of a workspace purged meanwhile is gone, with its files.
        const entries = await fs.opendir(dir).catch((err: NodeJS.ErrnoException) => {
            if (err.code === 'ENOENT' && dir !== root) return [];
            throw err;
        });
        for await (const entry of entries) {
            const file = path.join(dir, entry.name);
            if (entry.name.startsWith('.') || file === staging) continue;
            if (entry.isDirectory()) yield* filesUnder(file);
            else if (entry.isFile() && !/\.tmp\.[0-9a-f-]{36}$/.test(entry.name)) {
                const stat = await statOf(file);
                if (stat) yield { key: path.relative(root, file).split(path.sep).join('/'), file, stat };
            }
        }
    }

    // ─── copy ───

    /** The type a file is served with: a signed address answers the object's own. */
    const typeOf = async (key: string): Promise<string | undefined> => {
        if (key.startsWith('avatars/')) return 'image/webp';
        const [row] = await prisma.$queryRaw<Array<{ type: string | null }>>`
            SELECT "mimeType" AS "type" FROM "public"."FileRecord" WHERE "pathKey" = ${key}
            UNION ALL
            SELECT CASE WHEN "storageKey" = ${key} THEN "contentType" ELSE 'image/webp' END FROM "pm"."StoredFile"
             WHERE "tenantId" = ${key.split('/')[1] ?? ''} AND ${key} IN ("storageKey", "thumbnailKey", "previewKey")
            LIMIT 1`;
        return row?.type ?? undefined;
    };

    async function copy(): Promise<number> {
        const seen = new Tally();
        const created = new Tally();
        const missing = new Tally();
        const compared = new Tally();
        const different = new Tally();
        const undone = new Tally();
        const already: LocalFile[] = [];
        let stopped = false;

        const create = async ({ key, file, stat }: LocalFile): Promise<void> => {
            const written = await bucket.write(key, createReadStream(file), { mimeType: await typeOf(key), maxSizeBytes: Math.max(stat.size, 1) });
            const back = await sha256Of(bucket.readStream(key));
            const after = await statOf(file);
            if (back === written.sha256 && after && after.size === written.sizeBytes && after.mtimeMs === stat.mtimeMs) {
                created.add(stat.size);
                return;
            }
            await bucket.delete(key);
            undone.add(stat.size);
        };
        await pool(filesUnder(root), async (local) => {
            seen.add(local.stat.size);
            if (stopped) return;
            try {
                const object = await inBucket(local.key);
                if (object) {
                    if (object.sizeBytes === local.stat.size) already.push(local);
                    else different.add(local.stat.size);
                } else if (confirm && !timeIsUp()) {
                    await create(local);
                } else {
                    stopped ||= confirm;
                    missing.add(local.stat.size);
                }
            } catch (err) {
                failed(err);
            }
        });
        if (confirm) {
            await pool(already, async ({ key, file, stat }) => {
                if (timeIsUp()) return;
                try {
                    if ((await sha256Of(createReadStream(file))) === (await sha256Of(bucket.readStream(key)))) compared.add(stat.size);
                    else if (await statOf(file)) different.add(stat.size);
                } catch (err) {
                    failed(err);
                }
            });
        }

        say(`on the disk: ${seen}`);
        say(`in the bucket already, same size: ${already.length}${confirm ? `; compared byte for byte: ${compared}` : ''}`);
        if (confirm) say(`copied now and read back the same: ${created}`);
        if (undone.count) say(`copied and taken back, because the file changed or was deleted meanwhile: ${undone}`);
        if (different.count) say(`in the bucket with OTHER content: ${different}. Nothing was overwritten.`);
        const bad = sayErrors();
        if (stopped) return end(false, 'NOT FINISHED: the time for one run is up. Run it again, it goes on from here.');
        if (bad || different.count || undone.count) return end(false, `${bad + different.count + undone.count} file(s) need another look; the others are in the bucket`);
        if (missing.count) return end(true, `${missing} would be copied. Nothing was changed.`);
        if (seen.count === 0) return end(true, 'there is no stored file on the disk');
        return end(true, 'every file on the disk is in the bucket');
    }

    // ─── rows ───

    interface Row {
        readonly id: string;
        /** The file itself: its key, and what the row says of it. */
        readonly key: string | null;
        readonly sizeBytes: number;
        readonly sha256: string | null;
        /** Copies derived from it, whose content no row records. */
        readonly derived: ReadonlyArray<string | null>;
    }
    interface Table {
        readonly name: keyof typeof MOVED;
        readonly page: (after: string) => Promise<Row[]>;
        readonly move: (row: Row) => Promise<number>;
    }
    const tables: readonly Table[] = [
        {
            name: 'FileRecord',
            page: async (after) =>
                (await prisma.$queryRaw<Array<Omit<Row, 'derived'>>>`
                    SELECT "id", "pathKey" AS "key", "sizeBytes", "sha256" FROM "public"."FileRecord"
                     WHERE "storageProvider" <> 's3' AND "id" > ${after} ORDER BY "id" LIMIT ${PAGE}`).map((r) => ({ ...r, derived: [] })),
            move: (row) => prisma.$executeRaw`
                UPDATE "public"."FileRecord" SET "storageProvider" = 's3', "bucket" = ${env.S3_BUCKET}
                 WHERE "id" = ${row.id} AND "storageProvider" <> 's3' AND "pathKey" = ${row.key} AND "sha256" = ${row.sha256}`,
        },
        {
            name: 'StoredFile',
            page: async (after) =>
                (await prisma.$queryRaw<Array<Omit<Row, 'derived'> & { thumbnailKey: string | null; previewKey: string | null }>>`
                    SELECT "id", "storageKey" AS "key", "byteCount"::double precision AS "sizeBytes", "sha256", "thumbnailKey", "previewKey" FROM "pm"."StoredFile"
                     WHERE "provider" = 'LOCAL' AND "id" > ${after} ORDER BY "id" LIMIT ${PAGE}`).map(({ thumbnailKey, previewKey, ...r }) => ({ ...r, derived: [thumbnailKey, previewKey] })),
            move: (row) => prisma.$executeRaw`
                UPDATE "pm"."StoredFile" SET "provider" = 'S3'
                 WHERE "id" = ${row.id} AND "provider" = 'LOCAL' AND "storageKey" = ${row.key} AND "sha256" = ${row.sha256}
                   AND "thumbnailKey" IS NOT DISTINCT FROM ${row.derived[0]} AND "previewKey" IS NOT DISTINCT FROM ${row.derived[1]}`,
        },
    ];
    async function* rowsOf(table: Table): AsyncGenerator<Row> {
        let after = '';
        for (;;) {
            // guardrail-allow: n+1 — a keyset walk: one bounded page per pass.
            const page = await table.page(after);
            yield* page;
            if (page.length < PAGE) return;
            after = page[page.length - 1].id;
        }
    }

    /** The copy derived from a file is in the bucket, the same as the disk's while the disk has one. */
    const derivedIsThere = async (key: string): Promise<boolean> => {
        if (!(await inBucket(key))) return false;
        return !(await onDisk(key)) || (await sha256Of(createReadStream(path.join(root, key)))) === (await sha256Of(bucket.readStream(key)));
    };

    async function rows(): Promise<number> {
        let absent = 0;
        let left = 0;
        let stopped = false;
        for (const table of tables) {
            const found = { ready: 0, moved: 0, absent: 0, different: 0, lost: 0, changed: 0 };
            await pool(rowsOf(table), async (row) => {
                if (stopped) return;
                if (confirm && timeIsUp()) {
                    stopped = true;
                    return;
                }
                try {
                    const object = row.key === null ? null : await inBucket(row.key);
                    if (row.key === null || !object) {
                        // No key yet is a file still being checked.
                        if (row.key === null || (await onDisk(row.key))) found.absent += 1;
                        else found.lost += 1;
                    } else if (object.sizeBytes !== row.sizeBytes) {
                        found.different += 1;
                    } else if (!confirm) {
                        found.ready += 1;
                    } else if ((await sha256Of(bucket.readStream(row.key))) !== row.sha256?.toLowerCase()) {
                        found.different += 1;
                    } else if (!(await Promise.all(row.derived.map((key) => key === null || derivedIsThere(key)))).every(Boolean)) {
                        found.absent += 1;
                    } else if ((await table.move(row)) === 1) {
                        found.moved += 1;
                    } else {
                        found.changed += 1;
                    }
                } catch (err) {
                    failed(err);
                }
            });
            say(`${table.name}: ${confirm ? `${found.moved} now read from the bucket` : `${found.ready} can be moved (same size in the bucket)`}; ${found.absent} not in the bucket yet; ${found.different} differ from the bucket; ${found.lost} with no file in either place`);
            if (found.changed) say(`${table.name}: ${found.changed} changed meanwhile and left for the next run`);
            absent += found.absent;
            left += found.different + found.changed;
        }
        const bad = sayErrors();
        if (stopped) return end(false, 'NOT FINISHED: the time for one run is up. Run it again, it goes on from here.');
        if (!confirm) {
            const first = absent ? ` ${absent} have to be copied first, which the write does.` : '';
            return end(bad + left === 0, bad + left ? `${bad + left} record(s) could not be moved. Nothing was changed.${first}` : `nothing stands in the way. Nothing was changed.${first}`);
        }
        const still = bad + left + absent;
        return end(still === 0, still ? `${still} record(s) still name the disk; they are read from it as before` : 'no record with a file names the disk any more');
    }

    // ─── remove-local ───

    async function removeLocal(): Promise<number> {
        let named = 0;
        for (const table of tables) {
            await pool(rowsOf(table), async (row) => {
                if (row.key === null || (await onDisk(row.key))) named += 1;
            });
        }
        if (named > 0) return refuse(`${named} record(s) still name the disk`);
        let youngest = 0;
        for await (const { stat } of filesUnder(root)) youngest = Math.max(youngest, stat.mtimeMs);
        const age = (now() - youngest) / DAY_MS;
        if (youngest > 0 && age < KEEP_LOCAL_DAYS) return refuse(`the newest file on the disk is ${Math.floor(age)} day(s) old, and the disk keeps its copy for ${KEEP_LOCAL_DAYS} days`);

        const removed = new Tally();
        const kept = new Tally();
        let stopped = false;
        await pool(filesUnder(root), async ({ key, file, stat }) => {
            if (stopped) return;
            if (confirm && timeIsUp()) {
                stopped = true;
                return;
            }
            try {
                const object = await inBucket(key);
                const same = object?.sizeBytes === stat.size
                    && (!confirm || (await sha256Of(createReadStream(file))) === (await sha256Of(bucket.readStream(key))));
                if (!same) {
                    kept.add(stat.size);
                    return;
                }
                if (confirm) await fs.unlink(file);
                removed.add(stat.size);
            } catch (err) {
                failed(err);
            }
        });
        say(`${confirm ? 'removed from the disk, after comparing both copies' : 'on the disk and in the bucket with the same size'}: ${removed}`);
        if (kept.count) say(`kept on the disk, because the bucket does not hold the same: ${kept}`);
        const bad = sayErrors();
        if (stopped) return end(false, 'NOT FINISHED: the time for one run is up. Run it again, it goes on from here.');
        if (bad || kept.count) return end(false, `${bad + kept.count} file(s) stay on the disk and need a look`);
        return end(true, confirm ? 'the disk holds no stored file any more' : `${removed} would be removed. Nothing was changed.`);
    }

    say(`${step}${confirm ? '' : ' (report only)'}`);
    return step === 'copy' ? copy() : step === 'rows' ? rows() : removeLocal();
}

export async function main(argv: string[]): Promise<number> {
    const [step, ...flags] = argv;
    if ((step !== 'copy' && step !== 'rows' && step !== 'remove-local') || flags.some((f) => f !== '--confirm')) {
        console.info('[files-to-bucket] RESULT: refused: copy, rows or remove-local, then --confirm or nothing');
        return 2;
    }
    try {
        return await filesToBucket(step, { confirm: flags.length > 0 });
    } catch (err) {
        // An error's own text can carry an address, a key or a row.
        console.info(`[files-to-bucket] RESULT: FAILED ${err instanceof Error ? err.name : 'Error'}. What was done stays done; run it again.`);
        return 1;
    } finally {
        await prisma.$disconnect().catch(() => undefined);
    }
}
