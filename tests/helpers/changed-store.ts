/**
 * A deployment whose STORAGE_PROVIDER was changed after files were written: the
 * configured store is now a bucket that holds none of them. For suites that
 * write to the local store first and then read.
 */
import { resetStorageProvider } from '@/lib/storage';
import { startS3StandIn, type S3StandIn } from './s3-stand-in';

const NAMES = ['STORAGE_PROVIDER', 'S3_BUCKET', 'S3_ENDPOINT', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY'] as const;

export async function afterTheStoreChanged<T>(work: (bucket: S3StandIn) => Promise<T>): Promise<T> {
    const saved = NAMES.map((name) => [name, process.env[name]] as const);
    const bucket = await startS3StandIn('new-store');
    Object.assign(process.env, {
        STORAGE_PROVIDER: 's3', S3_BUCKET: 'new-store', S3_ENDPOINT: bucket.url, S3_ACCESS_KEY_ID: 'id', S3_SECRET_ACCESS_KEY: 'secret',
    });
    resetStorageProvider();
    try {
        return await work(bucket);
    } finally {
        for (const [name, value] of saved) {
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
        }
        resetStorageProvider();
        await bucket.close();
    }
}
