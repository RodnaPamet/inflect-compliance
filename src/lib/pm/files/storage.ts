/**
 * The module's side of Platform's file store (Islestone module A31a; the map's
 * row A31 and decision 826: "one storage library, Platform's"). The providers,
 * their credentials and the bucket are Platform's (`@/lib/storage`); the
 * module names the enum its rows hold, asks the provider that WROTE a row to
 * read or delete it, and passes every key through `assertPmFileKey`.
 * Server-only.
 */
import type { FileStore } from '@prisma/client';

import { env } from '@/env';
import { deleteStoredObject, getProviderByName, getStorageProvider, type StorageProvider, type StorageProviderType } from '@/lib/storage';

const NAME_OF = { LOCAL: 'local', S3: 's3' } as const satisfies Record<FileStore, StorageProviderType>;

/** Which store a new file is written to; `null` when the deployment has none (an S3 provider with no bucket). */
export function configuredFileStore(): FileStore | null {
    if (env.STORAGE_PROVIDER === 'local') return 'LOCAL';
    return env.S3_BUCKET ? 'S3' : null;
}

/** The provider that wrote (or, for a new file, will write) this row's bytes. */
export function providerOf(store: FileStore): StorageProvider {
    return configuredFileStore() === store ? getStorageProvider() : getProviderByName(NAME_OF[store]);
}

/** Delete a row's object, and any copy of it another store holds while files are moved between them. */
export function deleteFileObject(store: FileStore, key: string): Promise<void> {
    return deleteStoredObject(key, NAME_OF[store]);
}
