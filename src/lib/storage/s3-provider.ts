/**
 * S3-Compatible Storage Provider
 *
 * Works with AWS S3, Cloudflare R2, MinIO, and any S3-compatible endpoint.
 * Uses @aws-sdk/client-s3 for operations and @aws-sdk/s3-request-presigner for signed URLs.
 */
import crypto from 'crypto';
import { Readable } from 'stream';
import {
    S3Client,
    PutObjectCommand,
    GetObjectCommand,
    HeadObjectCommand,
    DeleteObjectCommand,
    CopyObjectCommand,
    ListObjectsV2Command,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { env } from '@/env';
import { contentDispositionHeader, contentDispositionHeaderWithLetters } from '@/lib/http/content-disposition';
import type {
    StorageProvider,
    WriteResult,
    WriteOptions,
    HeadResult,
    PrefixDeleteResult,
    DownloadUrlOptions,
    UploadUrlOptions,
    SignedUploadTarget,
} from './types';
import { assertTenantPrefix } from './tenant-prefix';

const DEFAULT_MAX_SIZE = 50 * 1024 * 1024; // 50MB

/** Deletes in flight at once during a prefix delete. */
const PREFIX_DELETE_CONCURRENCY = 10;

function getS3Client(): S3Client {
    const config: ConstructorParameters<typeof S3Client>[0] = {
        region: env.S3_REGION || 'us-east-1',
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

    async write(pathKey: string, source: Readable | Buffer, opts?: WriteOptions): Promise<WriteResult> {
        const maxSize = opts?.maxSizeBytes ?? DEFAULT_MAX_SIZE;
        const hash = crypto.createHash('sha256');
        let body: Buffer;

        if (Buffer.isBuffer(source)) {
            if (source.length > maxSize) {
                throw new Error(`File size exceeds maximum allowed (${maxSize} bytes)`);
            }
            hash.update(source);
            body = source;
        } else {
            // Collect stream into buffer (S3 PutObject needs known-length body for checksums)
            const chunks: Buffer[] = [];
            let sizeBytes = 0;
            for await (const chunk of source) {
                const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
                hash.update(buf);
                sizeBytes += buf.length;
                if (sizeBytes > maxSize) {
                    throw new Error(`File size exceeds maximum allowed (${maxSize} bytes)`);
                }
                chunks.push(buf);
            }
            body = Buffer.concat(chunks);
        }

        await this.client.send(new PutObjectCommand({
            Bucket: this.bucket,
            Key: pathKey,
            Body: body,
            ContentType: opts?.mimeType || 'application/octet-stream',
            ChecksumSHA256: Buffer.from(hash.copy().digest()).toString('base64'),
        }));

        return {
            sha256: hash.digest('hex'),
            sizeBytes: body.length,
        };
    }

    readStream(pathKey: string): Readable {
        // Return a lazy readable that fetches from S3 on first read
        const client = this.client;
        const bucket = this.bucket;

        const passthrough = new Readable({
            read() { /* data pushed from async fetch below */ },
        });

        // Start the S3 fetch asynchronously
        // eslint-disable-next-line @typescript-eslint/no-floating-promises -- floating by design: the stream is the consumer, and the IIFE's own catch destroys it with the error (#4579)
        (async () => {
            try {
                const response = await client.send(new GetObjectCommand({
                    Bucket: bucket,
                    Key: pathKey,
                }));
                const s3Stream = response.Body as Readable;
                s3Stream.on('data', (chunk: Buffer) => passthrough.push(chunk));
                s3Stream.on('end', () => passthrough.push(null));
                s3Stream.on('error', (err: Error) => passthrough.destroy(err));
            } catch (err) {
                passthrough.destroy(err as Error);
            }
        })();

        return passthrough;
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
        // S3 DeleteObject is idempotent — no error if key doesn't exist
        await this.client.send(new DeleteObjectCommand({
            Bucket: this.bucket,
            Key: pathKey,
        }));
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
}
