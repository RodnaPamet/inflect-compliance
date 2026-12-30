/**
 * What a kind of key or link declares so that it ends with the membership of
 * whoever made it (`usecases/leaver-access.ts`). Types only, so a module's hook
 * can import them without importing Platform's registry back.
 */
import type { PrismaTx } from '@/lib/db-context';
import type { LeaverAccessKind } from '@/lib/leaver-access/kinds';
import type { RequestContext } from '../types';

/** Whose, and where. Without `makers`: everybody's. */
export interface LeaverScope {
    readonly tenantIds: string[];
    readonly makers?: { in: string[] } | { notIn: string[] };
}

/** How many one person made in one workspace. */
export interface LeaverAccessCount {
    readonly tenantId: string;
    readonly userId: string;
    readonly count: number;
}

export interface LeaverAccessRow {
    readonly kind: LeaverAccessKind;
    readonly id: string;
    readonly tenantId: string;
    /** Who made it; null where that was not recorded. */
    readonly userId: string | null;
    /** Null for a module's own record: an administrator is told how many, never what they are about. */
    readonly name: string | null;
    /** What tells two of one name apart: a key's first characters. */
    readonly hint?: string;
    readonly createdAt: Date;
    readonly lastUsedAt: Date | null;
    readonly parentId?: string;
}

/**
 * One kind that stops. The three share one where clause, which names the maker
 * and never a list of ids: how many there are is the leaver's to decide.
 *
 * A module's runs whether or not the workspace still holds the module, and for
 * a caller who may not read it, so it makes its rows visible to itself
 * (`withModuleRowsVisible`) and answers ids, never names.
 */
export interface LeaverAccessSource {
    count(db: PrismaTx, scope: LeaverScope, now: Date): Promise<LeaverAccessCount[]>;
    /** The first `take`, those in use first. */
    read(db: PrismaTx, scope: LeaverScope, now: Date, take: number): Promise<Array<Omit<LeaverAccessRow, 'kind'>>>;
    /** Stop what these people made in `ctx`'s workspace; what this stopped. */
    stop(db: PrismaTx, ctx: RequestContext, makers: string[], now: Date): Promise<Array<{ id: string; userId: string }>>;
}
