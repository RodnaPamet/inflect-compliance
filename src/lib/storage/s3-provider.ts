/**
 * S3-Compatible Storage Provider
 *
 * Works with AWS S3, Google Cloud Storage (HMAC key), Cloudflare R2, MinIO, and any S3-compatible endpoint.
 * Uses @aws-sdk/client-s3 for operations and @aws-sdk/s3-request-presigner for signed URLs.
 */
import crypto from 'crypto';
import { addAbortSignal, Readable } from 'stream';
import {
    S3Client,
    PutObjectCommand,
    GetObjectCommand,
    HeadObjectCommand,
    DeleteObjectCommand,
    CopyObjectCommand,
    ListObjectsV2Command,
    CreateMultipartUploadCommand,
    UploadPartCommand,
    CompleteMultipartUploadCommand,
    AbortMultipartUploadCommand,
    ListPartsCommand,
    type CompletedPart,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { env } from '@/env';
import { InternalError } from '@/lib/errors/types';
import { contentDispositionHeader, contentDispositionHeaderWithLetters } from '@/lib/http/content-disposition';
import { PartsGoneError } from './types';
import type {
    StorageProvider,
    WriteResult,
    WriteOptions,
    HeadResult,
    PrefixDeleteResult,
    ReadRange,
    DownloadUrlOptions,
    UploadUrlOptions,
    SignedUploadTarget,
    PartsRef,
    PartSpec,
} from './types';
import { multipartPartSize } from './part-size';
import { assertTenantPrefix } from './tenant-prefix';

const DEFAULT_MAX_SIZE = 50 * 1024 * 1024; // 50MB

/**
 * A body and the MD5 the store checks it against before it keeps it. Not one of
 * the `x-amz-checksum-*` headers: Google Cloud Storage documents `Content-MD5`,
 * which every S3-compatible store checks too. It guards the transfer only; what
 * Inflect records and compares is the SHA-256.
 */
function withMd5(body: Buffer): { Body: Buffer; ContentMD5: string } {
    return { Body: body, ContentMD5: crypto.createHash('md5').update(body).digest('base64') };
}

/** Deletes in flight at once during a prefix delete. */
const PREFIX_DELETE_CONCURRENCY = 10;

/** The one configuration every request to the bucket is made with (the bucket check signs with it too). */
export function getS3Client(): S3Client {
    const config: ConstructorParameters<typeof S3Client>[0] = {
        region: env.S3_REGION || 'us-east-1',
        // The SDK's default adds a CRC32 of its own to every upload, and to a
        // presigned one the CRC32 of an EMPTY body, and asks for one on reads.
        // Google Cloud Storage knows neither.
        requestChecksumCalculation: 'WHEN_REQUIRED',
        responseChecksumValidation: 'WHEN_REQUIRED',
    };

    // Custom endpoint (R2, MinIO, LocalStack, etc.)
    if (env.S3_ENDPOINT) {
        config.endpoint = env.S3_ENDPOINT;
        config.forcePathStyle = true; // Required for non-AWS endpoints
    }

    // Explicit credentials (optional — falls back to IAM role/instance profile)
    if (env.S3_ACCESS_KEY_ID && env.S3_SECRET_ACCESS_KEY) {
        config.credentials = {
            accessKeyId: env.S3_ACCESS_KEY_ID,
            secretAccessKey: env.S3_SECRET_ACCESS_KEY,
        };
    }

    return new S3Client(config);
}

function getBucket(): string {
    const bucket = env.S3_BUCKET;
    if (!bucket) {
        throw new Error('S3_BUCKET environment variable is required when STORAGE_PROVIDER=s3');
    }
    return bucket;
}

export class S3StorageProvider implements StorageProvider {
    readonly name = 's3' as const;
    private client: S3Client;
    private bucket: string;

    constructor() {
        this.client = getS3Client();
        this.bucket = getBucket();
    }

    /**
     * One request for a buffer or a stream of at most one part; a larger stream
     * goes up in parts, so one part at a time is in memory and an object may
     * pass the 5 GB one request can carry.
     */
    async write(pathKey: string, source: Readable | Buffer, opts?: WriteOptions): Promise<WriteResult> {
        const maxSize = opts?.maxSizeBytes ?? DEFAULT_MAX_SIZE;
        const target = { Bucket: this.bucket, Key: pathKey };
        const typed = { ...target, ContentType: opts?.mimeType || 'application/octet-stream' };
        const hash = crypto.createHash('sha256');
        let sizeBytes = 0;
        const take = (buf: Buffer): void => {
            sizeBytes += buf.length;
            if (sizeBytes > maxSize) {
                throw new Error(`File size exceeds maximum allowed (${maxSize} bytes)`);
            }
            hash.update(buf);
        };

        if (Buffer.isBuffer(source)) {
            take(source);
            await this.client.send(new PutObjectCommand({ ...typed, ...withMd5(source) }));
            return { sha256: hash.digest('hex'), sizeBytes };
        }

        const partSize = multipartPartSize(maxSize);
        const parts: CompletedPart[] = [];
        let uploadId: string | undefined;
        const sendPart = async (body: Buffer): Promise<void> => {
            uploadId ??= (await this.client.send(new CreateMultipartUploadCommand(typed))).UploadId;
            const PartNumber = parts.length + 1;
            const sent = await this.client.send(new UploadPartCommand({ ...target, UploadId: uploadId, PartNumber, ...withMd5(body) }));
            parts.push({ PartNumber, ETag: sent.ETag });
        };

        try {
            let held: Buffer[] = [];
            let heldBytes = 0;
            for await (const chunk of source) {
                const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
                take(buf);
                held.push(buf);
                heldBytes += buf.length;
                // Past one part, not at it: a file of exactly one part is one request.
                while (heldBytes > partSize) {
                    const all = held.length === 1 ? held[0] : Buffer.concat(held);
                    await sendPart(all.subarray(0, partSize));
                    held = [all.subarray(partSize)];
                    heldBytes -= partSize;
                }
            }
            const last = Buffer.concat(held);
            if (parts.length === 0) {
                await this.client.send(new PutObjectCommand({ ...typed, ...withMd5(last) }));
            } else {
                await sendPart(last);
                await this.client.send(new CompleteMultipartUploadCommand({ ...target, UploadId: uploadId, MultipartUpload: { Parts: parts } }));
            }
        } catch (err) {
            if (uploadId) {
                // Best-effort: parts left behind are no object, and the bucket's lifecycle rule removes them.
                await this.client.send(new AbortMultipartUploadCommand({ ...target, UploadId: uploadId })).catch(() => undefined);
            }
            throw err;
        }

        return { sha256: hash.digest('hex'), sizeBytes };
    }

    readStream(pathKey: string, range?: ReadRange): Readable {
        const { client, bucket } = this;
        const abort = new AbortController();
        // A generator is pulled, so the store is read only as fast as the reader
        // reads, and the request starts with the first read.
        async function* bytes(): AsyncGenerator<Buffer> {
            const response = await client.send(new GetObjectCommand({
                Bucket: bucket,
                Key: pathKey,
                ...(range && { Range: `bytes=${range.start ?? 0}-${range.end ?? ''}` }),
            }), { abortSignal: abort.signal });
            yield* addAbortSignal(abort.signal, response.Body as Readable);
        }
        const stream = Readable.from(bytes(), { objectMode: false });
        // A reader that left ends the transfer, whether or not the store has
        // answered. From `_destroy`, not on 'close': the generator closes only
        // once what it waits for settles, so a silent store would hold both.
        const close = stream._destroy;
        stream._destroy = (err, done) => {
            abort.abort();
            close.call(stream, err, done);
        };
        return stream;
    }

    async createSignedDownloadUrl(pathKey: string, opts?: DownloadUrlOptions): Promise<string> {
        const command = new GetObjectCommand({
            Bucket: this.bucket,
            Key: pathKey,
            // S3 echoes this back as the real Content-Disposition header on
            // the presigned GET, so an unsanitised filename is the same
            // injection as building the header ourselves — just laundered
            // through a signed URL, and served from the BUCKET's origin.
            ...(opts?.downloadFilename && {
                ResponseContentDisposition: opts.downloadFilenameLetters
                    ? contentDispositionHeaderWithLetters(opts.downloadFilename)
                    : contentDispositionHeader(opts.downloadFilename),
            }),
        });
        return getSignedUrl(this.client, command, {
            expiresIn: opts?.expiresIn ?? 3600,
        });
    }

    async createSignedUploadUrl(pathKey: string, opts?: UploadUrlOptions): Promise<SignedUploadTarget> {
        const command = new PutObjectCommand({
            Bucket: this.bucket,
            Key: pathKey,
            ...(opts?.mimeType && { ContentType: opts.mimeType }),
        });
        const url = await getSignedUrl(this.client, command, {
            expiresIn: opts?.expiresIn ?? 3600,
        });
        return {
            url,
            method: 'PUT',
            expiresIn: opts?.expiresIn ?? 3600,
        };
    }

    async head(pathKey: string): Promise<HeadResult> {
        const response = await this.client.send(new HeadObjectCommand({
            Bucket: this.bucket,
            Key: pathKey,
        }));
        return {
            sizeBytes: response.ContentLength ?? 0,
            mimeType: response.ContentType,
            lastModified: response.LastModified,
        };
    }

    async delete(pathKey: string): Promise<void> {
        try {
            await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: pathKey }));
        } catch (err) {
            // An object that is not there is deleted. AWS answers 204 for it, Google
            // Cloud Storage 404 NoSuchKey. A missing BUCKET is also a 404, so the
            // name decides, never the status.
            if ((err as { name?: string }).name !== 'NoSuchKey') throw err;
        }
    }

    async dropUnfinishedWrite(): Promise<void> {
        // `write` ends its own upload when it fails; one cut off is ended by the bucket's lifecycle rule.
    }

    async deletePrefix(prefix: string): Promise<PrefixDeleteResult> {
        assertTenantPrefix(prefix);
        let deleted = 0;
        let failed = 0;
        let token: string | undefined;
        do {
            const page = await this.client.send(new ListObjectsV2Command({
                Bucket: this.bucket,
                Prefix: prefix,
                ContinuationToken: token,
            }));
            // The store's filter, asked again here: this list is what gets deleted.
            const keys = (page.Contents ?? []).flatMap((o) => (o.Key?.startsWith(prefix) ? [o.Key] : []));
            // One request per key, not DeleteObjects: every S3-compatible store
            // answers it alike, and one refused key leaves the others deleted.
            for (let i = 0; i < keys.length; i += PREFIX_DELETE_CONCURRENCY) {
                const settled = await Promise.allSettled(
                    keys.slice(i, i + PREFIX_DELETE_CONCURRENCY).map((key) => this.delete(key)),
                );
                const refused = settled.filter((r) => r.status === 'rejected').length;
                failed += refused;
                deleted += settled.length - refused;
            }
            token = page.IsTruncated ? page.NextContinuationToken : undefined;
        } while (token);
        return { deleted, failed };
    }

    async copy(srcKey: string, destKey: string): Promise<void> {
        await this.client.send(new CopyObjectCommand({
            Bucket: this.bucket,
            Key: destKey,
            CopySource: `${this.bucket}/${srcKey}`,
        }));
    }

    // ─── An object the browser sends in parts ───

    async startParts(pathKey: string, opts: { mimeType: string }): Promise<string> {
        const { UploadId } = await this.client.send(new CreateMultipartUploadCommand({ Bucket: this.bucket, Key: pathKey, ContentType: opts.mimeType }));
        if (!UploadId) throw new Error('The store started no multipart upload');
        return UploadId;
    }

    async signPart(object: PartsRef, part: PartSpec, expiresIn: number): Promise<string> {
        const command = new UploadPartCommand({
            Bucket: this.bucket, Key: object.pathKey, UploadId: object.ref,
            PartNumber: part.partNumber,
            // A signed header, so the store refuses a body of any other length.
            ContentLength: part.sizeBytes,
        });
        return getSignedUrl(this.client, command, { expiresIn });
    }

    async writePart(): Promise<void> {
        throw new InternalError('A part goes to the store itself, at the address signPart gives.');
    }

    async listParts(object: PartsRef): Promise<PartSpec[] | null> {
        return (await this.storedParts(object))?.map(({ partNumber, sizeBytes }) => ({ partNumber, sizeBytes })) ?? null;
    }

    private async storedParts({ pathKey, ref }: PartsRef): Promise<Array<PartSpec & { etag?: string }> | null> {
        const parts: Array<PartSpec & { etag?: string }> = [];
        let marker: string | undefined;
        do {
            let page;
            try {
                page = await this.client.send(new ListPartsCommand({ Bucket: this.bucket, Key: pathKey, UploadId: ref, PartNumberMarker: marker }));
            } catch (err) {
                if (isNoSuchUpload(err)) return null;
                throw err;
            }
            for (const p of page.Parts ?? []) parts.push({ partNumber: p.PartNumber ?? 0, sizeBytes: p.Size ?? 0, etag: p.ETag });
            marker = page.IsTruncated ? page.NextPartNumberMarker : undefined;
        } while (marker);
        return parts;
    }

    async joinParts(object: PartsRef): Promise<void> {
        const parts = await this.storedParts(object);
        try {
            if (!parts) throw new PartsGoneError();
            await this.client.send(new CompleteMultipartUploadCommand({
                Bucket: this.bucket, Key: object.pathKey, UploadId: object.ref,
                MultipartUpload: { Parts: parts.map((p) => ({ PartNumber: p.partNumber, ETag: p.etag })) },
            }));
        } catch (err) {
            // Joined before: the upload is gone because the object exists.
            if (!(err instanceof PartsGoneError) && !isNoSuchUpload(err)) throw err;
            try {
                await this.head(object.pathKey);
            } catch (missing) {
                throw (missing as { name?: string }).name === 'NotFound' ? new PartsGoneError() : missing;
            }
        }
    }

    async dropParts({ pathKey, ref }: PartsRef): Promise<void> {
        try {
            await this.client.send(new AbortMultipartUploadCommand({ Bucket: this.bucket, Key: pathKey, UploadId: ref }));
        } catch (err) {
            if (!isNoSuchUpload(err)) throw err;
        }
    }

    async diskSpace(): Promise<null> {
        return null;
    }
}

function isNoSuchUpload(err: unknown): boolean {
    return (err as { name?: string }).name === 'NoSuchUpload';
}
