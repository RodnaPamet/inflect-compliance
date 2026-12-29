/**
 * What a module declares so that its keys and links end with the membership of
 * whoever made them (`usecases/leaver-access.ts`). Types only, so a module's
 * hook can import them without importing Platform's registry back.
 */
import type { PrismaTx } from '@/lib/db-context';
import type { LeaverAccessKind, StoppingKind } from '@/lib/leaver-access/kinds';
import type { RequestContext } from '../types';

/** Whose, and where. Without `makers`: everybody's. */
export interface LeaverScope {
    readonly tenantIds: string[];
    readonly makers?: { in: string[] } | { notIn: string[] };
}

export interface LeaverAccessRow<K extends LeaverAccessKind = LeaverAccessKind> {
    readonly kind: K;
    readonly id: string;
    readonly tenantId: string;
    /** Who made it. */
    readonly userId: string;
    /** Null for a module's own record: an administrator is told how many, never what they are about. */
    readonly name: string | null;
    readonly createdAt: Date;
    readonly lastUsedAt: Date | null;
    readonly parentId?: string;
}

/**
 * Both halves run whether or not the workspace still holds the module, and for
 * a caller who may not read it, so a hook makes its rows visible to itself
 * (`withModuleRowsVisible`) and answers ids, never names.
 */
export interface LeaverAccessHook {
    readonly kinds: readonly StoppingKind[];
    read(db: PrismaTx, scope: LeaverScope, now: Date): Promise<Array<LeaverAccessRow<StoppingKind>>>;
    /** Stop these rows of `ctx`'s workspace; the ids that this stopped. */
    stop(db: PrismaTx, ctx: RequestContext, rows: ReadonlyArray<LeaverAccessRow<StoppingKind>>, now: Date): Promise<string[]>;
}
