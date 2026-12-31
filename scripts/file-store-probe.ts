/**
 * Does the files bucket work, from this image, with these settings?
 *
 * It asks for everything the product does with a stored file and everything a
 * browser will do when it uploads straight to the bucket, and checks each answer
 * by its content: write, read, part of a file, list, an upload in two parts, an
 * abandoned upload, a signed upload address that takes exactly the length it was
 * signed for, delete, and what the bucket tells a browser on each of our sites
 * (CORS). It reads the `S3_*` settings whatever `STORAGE_PROVIDER` says, so it
 * runs while production still stores its files on the server.
 *
 * It writes only under `PROBE_PREFIX`, and removes everything there at the end,
 * what an interrupted run left included. A database is never opened.
 *
 * It is run by the `VM check` action `file-store`, whose log is public: every
 * line it means to print starts `[file-store-probe] ` and carries a step's name,
 * PASS or FAIL, an error's CODE and counts. Never a key, an address or an
 * error's message.
 *
 * ## Usage
 *   node dist/file-store-probe.mjs
 * Exit 0: every step passed, or the bucket is not configured yet. 1: a step failed.
 */
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import {
    AbortMultipartUploadCommand,
    CompleteMultipartUploadCommand,
    CreateMultipartUploadCommand,
    HeadBucketCommand,
    ListObjectsV2Command,
    ListPartsCommand,
    UploadPartCommand,
    type S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { env } from '@/env';
import { parseAuditEditionHosts } from '@/lib/edition/brand';
import { parseAppHosts } from '@/lib/http/own-hosts';
import { getS3Client, S3StorageProvider } from '@/lib/storage/s3-provider';

/** Outside `tenants/`, `statutory/` and `avatars/`: nothing of the product's can be under it. */
export const PROBE_PREFIX = 'inflect-probe/';
/** One byte more than a part, so the product's own upload goes up in two. */
const TWO_PARTS = 8 * 1024 * 1024 + 1;

/** The settings with no value, by name. */
export function missingSettings(): string[] {
    return (['S3_BUCKET', 'S3_ENDPOINT', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY'] as const).filter((name) => !env[name]);
}

/** The sites a browser uploads from: the product's own addresses, and Infleqt Audit's. */
export function uploadingSites(): string[] {
    const address = env.APP_URL || env.NEXTAUTH_URL || env.AUTH_URL;
    const app = address ? [new URL(address).origin] : [];
    const listed = [...parseAppHosts(env.APP_HOSTS), ...parseAuditEditionHosts(env.AUDIT_EDITION_HOSTS)];
    return [...new Set([...app, ...listed.map((host) => `https://${host}`)])];
}

/** An error reduced to its class and status: a message can quote an address or a key id. */
function codeOf(err: unknown): string {
    if (err instanceof Unexpected) return err.message;
    const { name, $metadata } = err as { name?: string; $metadata?: { httpStatusCode?: number } };
    return `${/^[A-Za-z0-9]{1,60}$/.test(name ?? '') ? name : 'Error'}${$metadata?.httpStatusCode ? ` (${$metadata.httpStatusCode})` : ''}`;
}

/** An answer that is not the one asked for. Its text is this file's own. */
class Unexpected extends Error {}
function expect(holds: boolean, otherwise: string): void {
    if (!holds) throw new Unexpected(otherwise);
}

async function bytesOf(stream: Readable): Promise<Buffer> {
    const held: Buffer[] = [];
    for await (const chunk of stream) held.push(chunk as Buffer);
    return Buffer.concat(held);
}

/** An address a browser may PUT one part to, of exactly this many bytes. */
async function signedPart(client: S3Client, target: { Bucket: string; Key: string; UploadId: string }, length: number): Promise<string> {
    return getSignedUrl(client, new UploadPartCommand({ ...target, PartNumber: 1, ContentLength: length }), { expiresIn: 300 });
}

export async function run(out: (line: string) => void = (line) => console.info(line)): Promise<number> {
    const say = (line: string) => out(`[file-store-probe] ${line}`);
    const missing = missingSettings();
    if (missing.length > 0) {
        say(`NOT CONFIGURED: ${missing.join(', ')} not set. Nothing was sent. docs/runbooks/files-bucket.md`);
        return 0;
    }

    const store = new S3StorageProvider();
    const client = getS3Client();
    const Bucket = env.S3_BUCKET!;
    const own = `${PROBE_PREFIX}${crypto.randomUUID()}/`;
    const small = crypto.randomBytes(4096);
    let passed = 0;
    let failed = 0;
    const step = async (name: string, work: () => Promise<void>): Promise<void> => {
        try {
            await work();
            passed += 1;
            say(`PASS ${name}`);
        } catch (err) {
            failed += 1;
            say(`FAIL ${name}: ${codeOf(err)}`);
        }
    };
    /** An upload in pieces, ended whatever happens to it. */
    const upload = async (Key: string, work: (target: { Bucket: string; Key: string; UploadId: string }) => Promise<void>): Promise<void> => {
        const { UploadId } = await client.send(new CreateMultipartUploadCommand({ Bucket, Key }));
        const target = { Bucket, Key, UploadId: UploadId! };
        try {
            await work(target);
        } finally {
            await client.send(new AbortMultipartUploadCommand(target)).catch(() => undefined);
        }
    };
    const listed = async (Prefix: string): Promise<string[]> => {
        const keys: string[] = [];
        let ContinuationToken: string | undefined;
        do {
            const page = await client.send(new ListObjectsV2Command({ Bucket, Prefix, ContinuationToken }));
            keys.push(...(page.Contents ?? []).flatMap((o) => (o.Key?.startsWith(Prefix) ? [o.Key] : [])));
            ContinuationToken = page.IsTruncated ? page.NextContinuationToken : undefined;
        } while (ContinuationToken);
        return keys;
    };

    await step('reach the bucket', async () => {
        await client.send(new HeadBucketCommand({ Bucket }));
    });
    await step('write', async () => {
        const { sizeBytes } = await store.write(`${own}small`, small);
        expect(sizeBytes === small.length, 'WRONG_SIZE');
    });
    await step('read', async () => {
        expect((await bytesOf(store.readStream(`${own}small`))).equals(small), 'OTHER_BYTES');
    });
    await step('read part of a file', async () => {
        const part = await bytesOf(store.readStream(`${own}small`, { start: 1000, end: 1999 }));
        expect(part.equals(small.subarray(1000, 2000)), 'OTHER_BYTES');
    });
    await step('open by signed address', async () => {
        const answer = await fetch(await store.createSignedDownloadUrl(`${own}small`, { expiresIn: 300, downloadFilename: 'probe.bin' }));
        expect(answer.ok, `HTTP_${answer.status}`);
        expect(Buffer.from(await answer.arrayBuffer()).equals(small), 'OTHER_BYTES');
        expect(answer.headers.get('content-disposition')?.includes('probe.bin') ?? false, 'NO_FILE_NAME');
    });
    await step('write in two parts', async () => {
        const large = crypto.randomBytes(TWO_PARTS);
        await store.write(`${own}large`, Readable.from([large]), { maxSizeBytes: TWO_PARTS });
        expect((await store.head(`${own}large`)).sizeBytes === TWO_PARTS, 'WRONG_SIZE');
        const back = crypto.createHash('sha256');
        for await (const chunk of store.readStream(`${own}large`)) back.update(chunk as Buffer);
        expect(back.digest('hex') === crypto.createHash('sha256').update(large).digest('hex'), 'OTHER_BYTES');
    });
    await step('list', async () => {
        expect((await listed(own)).sort().join() === [`${own}large`, `${own}small`].join(), 'OTHER_KEYS');
    });
    await step('abandon an upload', async () => {
        await upload(`${own}abandoned`, async (target) => {
            await client.send(new UploadPartCommand({ ...target, PartNumber: 1, Body: small, ContentMD5: crypto.createHash('md5').update(small).digest('base64') }));
            await client.send(new AbortMultipartUploadCommand(target));
            const left = await client.send(new ListPartsCommand(target)).then((r) => r.Parts?.length ?? 0, () => 0);
            expect(left === 0, 'PARTS_LEFT');
        });
        expect(!(await listed(own)).includes(`${own}abandoned`), 'STILL_LISTED');
    });
    await step('signed upload takes its exact length', async () => {
        await upload(`${own}signed`, async (target) => {
            const sent = await fetch(await signedPart(client, target, small.length), { method: 'PUT', body: new Uint8Array(small) });
            expect(sent.ok, `HTTP_${sent.status}`);
            const { Parts } = await client.send(new ListPartsCommand(target));
            expect(Parts?.length === 1 && Parts[0].Size === small.length, 'WRONG_SIZE');
            await client.send(new CompleteMultipartUploadCommand({ ...target, MultipartUpload: { Parts: [{ PartNumber: 1, ETag: Parts![0].ETag }] } }));
            expect((await bytesOf(store.readStream(target.Key))).equals(small), 'OTHER_BYTES');
        });
    });
    await step('signed upload refuses another length', async () => {
        await upload(`${own}refused`, async (target) => {
            for (const length of [small.length - 1, small.length + 1]) {
                const sent = await fetch(await signedPart(client, target, small.length), { method: 'PUT', body: new Uint8Array(length) });
                await sent.arrayBuffer();
                expect(sent.status === 403, `HTTP_${sent.status}`);
            }
        });
    });
    const preflight = async (origin: string): Promise<{ origin: string | null; methods: string }> => {
        const answer = await fetch(`${env.S3_ENDPOINT!.replace(/\/$/, '')}/${Bucket}/${own}cors`, {
            method: 'OPTIONS',
            headers: { Origin: origin, 'Access-Control-Request-Method': 'PUT', 'Access-Control-Request-Headers': 'content-type' },
        });
        await answer.arrayBuffer();
        return { origin: answer.headers.get('access-control-allow-origin'), methods: answer.headers.get('access-control-allow-methods') ?? '' };
    };
    for (const site of uploadingSites()) {
        await step(`a browser on ${site} may upload`, async () => {
            const answer = await preflight(site);
            expect(answer.origin === site, answer.origin === null ? 'NOT_ALLOWED' : 'ANY_SITE_ALLOWED');
            expect(/\bPUT\b/.test(answer.methods), 'PUT_NOT_ALLOWED');
        });
    }
    await step('a browser on another site may not', async () => {
        expect((await preflight('https://example.com')).origin === null, 'ALLOWED');
    });
    await step('delete', async () => {
        await store.delete(`${own}small`);
        expect(!(await listed(own)).includes(`${own}small`), 'STILL_LISTED');
    });
    // Google answers 404 for this where AWS answers 204, and the product deletes a
    // file from every store it may be in.
    await step('delete a file that is not there', async () => {
        await store.delete(`${own}small`);
    });
    await step('remove everything the check wrote', async () => {
        for (const key of await listed(PROBE_PREFIX)) await store.delete(key);
        expect((await listed(PROBE_PREFIX)).length === 0, 'OBJECTS_LEFT');
    });

    say(failed === 0 ? `RESULT: the bucket works (${passed} of ${passed} steps)` : `RESULT: ${failed} of ${passed + failed} steps FAILED`);
    return failed === 0 ? 0 : 1;
}

export async function main(): Promise<number> {
    try {
        return await run();
    } catch (err) {
        console.error(`[file-store-probe] FAILED ${codeOf(err)}`);
        return 1;
    }
}
