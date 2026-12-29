/**
 * What makes a firm's name one of its kind in a workspace (Islestone module 8.4h). The name
 * is stored encrypted, so the database compares this: the name without its case and its
 * spare spaces, hashed under the deployment's lookup key with the workspace's id before it,
 * so that one name in two workspaces is two hashes. Server-only.
 */
import { hashForLookup } from '@/lib/security/encryption';

/** The name as it is kept and shown: one form of each letter, no space that nobody sees. */
export const tidyFirmName = (name: string): string => name.normalize('NFC').replace(/\s+/g, ' ').trim();

/** What two names are compared by: also without the marks that have no width, so nobody adds a second firm that reads the same. Empty for a name that shows nothing. */
export const comparedFirmName = (name: string): string => tidyFirmName(name.replace(/\p{Cf}/gu, '')).toLowerCase();

export const firmNameHash = (tenantId: string, name: string): string => hashForLookup(`pm-firm:${tenantId}:${comparedFirmName(name)}`);
