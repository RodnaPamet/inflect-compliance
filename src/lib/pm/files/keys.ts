/**
 * The module's object keys (Islestone module A31a; Islestone's
 * `src/lib/storage/keys.ts`, sub-phase 4.4a, same licensor; its ADR 0017 "The
 * key rule").
 *
 *   tenants/<tenantId>/pm-files/<yyyy>/<mm>/<storedFileId>            a CLEAN or allowed file
 *   tenants/<tenantId>/pm-held/<yyyy>/<mm>/<storedFileId>             a QUARANTINED or UNCHECKED one
 *   tenants/<tenantId>/pm-derived/<yyyy>/<mm>/<storedFileId>.<kind>   a thumbnail or preview
 *
 * The bucket is Platform's, so the areas carry the module's name: no key of
 * `buildTenantObjectKey`'s domains can meet one of these. `yyyy/mm` is the
 * stored file's `createdAt` in UTC. A key holds no name, because a name in a
 * key is plaintext in the bucket's listing and every access log, beside an
 * encrypted column. A key is derived from its row, so a retried check writes
 * the same object, and the CHECK `StoredFile_storage_key_derived` and the
 * removal trigger derive the same two keys in SQL.
 *
 * Every key read from a row passes `assertPmFileKey` before a store sees it:
 * Platform's own `assertTenantKey`, and the shape above.
 */
import { tenantIsolationViolation } from '@/lib/errors/types';
import { assertTenantKey } from '@/lib/storage';

/** Where in a workspace's prefix an object of the module lives. */
export type PmStorageArea = 'pm-files' | 'pm-held' | 'pm-derived';
export type DerivedKind = 'thumbnail' | 'preview';

const PM_KEY = /^tenants\/([A-Za-z0-9_-]{1,64})\/(pm-files|pm-held|pm-derived)\/(\d{4})\/(\d{2})\/([A-Za-z0-9_-]{1,64})(\.(thumbnail|preview))?$/;
const ID = /^[A-Za-z0-9_-]{1,64}$/;

export interface FileKeyParts {
    tenantId: string;
    storedFileId: string;
    createdAt: Date;
}

function stem(input: FileKeyParts, area: PmStorageArea): string {
    if (!ID.test(input.tenantId) || !ID.test(input.storedFileId)) throw tenantIsolationViolation('Not a valid id for an object key');
    const yyyy = input.createdAt.getUTCFullYear().toString().padStart(4, '0');
    const mm = (input.createdAt.getUTCMonth() + 1).toString().padStart(2, '0');
    return `tenants/${input.tenantId}/${area}/${yyyy}/${mm}/${input.storedFileId}`;
}

/** The key of a stored file's bytes, in its area. */
export const storedFileKey = (input: FileKeyParts, area: 'pm-files' | 'pm-held'): string => stem(input, area);

/** The key of a derived object: an image's thumbnail or its stripped preview copy. */
export const derivedKey = (input: FileKeyParts, kind: DerivedKind): string => `${stem(input, 'pm-derived')}.${kind}`;

export interface ParsedPmKey {
    tenantId: string;
    area: PmStorageArea;
    storedFileId: string;
}

/** A key's parts, or `null` when it is not a key this module builds. */
export function parsePmFileKey(key: string): ParsedPmKey | null {
    const match = PM_KEY.exec(key);
    if (!match) return null;
    const area = match[2] as PmStorageArea;
    // A derived object carries its kind; the bytes' own keys never do.
    if ((area === 'pm-derived') !== Boolean(match[7])) return null;
    return { tenantId: match[1]!, area, storedFileId: match[5]! };
}

/** The key is one this module builds, in the expected workspace; refused otherwise. */
export function assertPmFileKey(key: string, tenantId: string): ParsedPmKey {
    assertTenantKey(key, tenantId);
    const parsed = parsePmFileKey(key);
    if (!parsed || parsed.tenantId !== tenantId) throw tenantIsolationViolation('The object key is not one of this module');
    return parsed;
}

/** A held object (QUARANTINED or UNCHECKED) is never signed or streamed. */
export const isHeldKey = (key: string): boolean => parsePmFileKey(key)?.area === 'pm-held';
