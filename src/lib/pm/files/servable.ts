/**
 * May a file's bytes be served? (Islestone module A31b; Islestone's
 * `src/lib/files/servable.ts`, sub-phase 4.4b, same licensor; its ADR 0017 "one
 * mode, strict" and owner decisions 462 and 463.) Every route that streams or
 * signs a stored object asks {@link assertServable} first
 * (`tests/guards/pm-file-servable-seam.test.ts`): only a file whose check is
 * CLEAN, or that a person allowed. One still being checked is a 409
 * `FILE_CHECKING` and a held one a 403 `FILE_HELD`, to every role. An object
 * under `pm-held/` is never served, whatever its row says.
 */
import type { FileCheck } from '@prisma/client';

import { AppError, ConflictError } from '@/lib/errors/types';

import { isHeldKey } from './keys';

export interface ServableFile {
    check: FileCheck;
    allowedAt: Date | null;
    storageKey: string | null;
}

/** Why a file may not be served, or null when it may. */
export function servableRefusal(file: ServableFile): 'FILE_CHECKING' | 'FILE_HELD' | null {
    if (file.check === 'PENDING' || file.storageKey === null) return 'FILE_CHECKING';
    if (isHeldKey(file.storageKey)) return 'FILE_HELD';
    return file.check === 'CLEAN' || file.allowedAt !== null ? null : 'FILE_HELD';
}

/** Refuses a file that may not be served; the one that may has its key. */
export function assertServable<T extends ServableFile>(file: T): asserts file is T & { storageKey: string } {
    const refusal = servableRefusal(file);
    if (refusal === 'FILE_CHECKING') throw new ConflictError('This file is still being checked for malware.', { reason: 'FILE_CHECKING' });
    if (refusal === 'FILE_HELD') throw new AppError('This file is held and cannot be downloaded: malware was found in it, or it could not be checked.', 'FORBIDDEN', 403, true, { reason: 'FILE_HELD' });
}
