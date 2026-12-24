/**
 * The registry of module stock readers (Inflect Business P25.3c): the one way
 * a module reads another's stock.
 *
 * CRM shows availability and mirrors deliveries from ERP's inventory, and CRM
 * code never imports ERP code, nor the reverse. ERP declares its reader
 * (`src/lib/modules/erp/stock-read.ts`, a seam in
 * `eslint-rules/module-boundaries.js`); CRM's stock adapter asks here.
 *
 * Three things hold on every call, not on the connection that led to it:
 *   1. the workspace holds BOTH modules in full, read afresh, so a workspace
 *      that loses either is refused with `NOT_HELD` and never shown what was
 *      read before;
 *   2. the read runs in the caller's own workspace, in a context that holds the
 *      keeping module and nothing else. The caller's context never gains it:
 *      a seller without an ERP key still reads no ERP row anywhere else;
 *   3. the transaction is READ ONLY in the database, so a reader that tried to
 *      write would fail there.
 *
 * It asks what the WORKSPACE holds, not the person: whether goods are there is
 * the workspace's answer, given to somebody its own module has already let in.
 * It runs on the primary, never a replica, because a figure says it is of now.
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import type { PermissionSet } from '@/lib/permissions';
import { readHeldModulesById } from '@/lib/server/module-grants.server';
import { ERP_STOCK_READER } from './erp/stock-read';
import { MODULE_ROW_READ_KEYS, type GrantedModuleId } from './gate';
import type { ModuleStockReader, ModuleStockScope } from './stock-read-types';

export const MODULE_STOCK_READERS: Readonly<Record<GrantedModuleId, ModuleStockReader | null>> = {
    CRM: null,
    ERP: ERP_STOCK_READER,
    PM: null,
};

export type ModuleStockRead<T> = { readonly held: true; readonly value: T } | { readonly held: false };

/** A reader bound to one workspace: each method is one checked, read-only read. */
export interface BoundModuleStockReader {
    listItems(...input: Tail<ModuleStockReader['listItems']>): Promise<ModuleStockRead<Awaited<ReturnType<ModuleStockReader['listItems']>>>>;
    readItem(...input: Tail<ModuleStockReader['readItem']>): Promise<ModuleStockRead<Awaited<ReturnType<ModuleStockReader['readItem']>>>>;
    readFigures(...input: Tail<ModuleStockReader['readFigures']>): Promise<ModuleStockRead<Awaited<ReturnType<ModuleStockReader['readFigures']>>>>;
    listOrderMovements(
        ...input: Tail<ModuleStockReader['listOrderMovements']>
    ): Promise<ModuleStockRead<Awaited<ReturnType<ModuleStockReader['listOrderMovements']>>>>;
}
type Tail<F> = F extends (db: PrismaTx, scope: ModuleStockScope, ...rest: infer R) => unknown ? R : never;

/**
 * The caller's context, holding the keeping module read-only and no other: what
 * the module's row policies ask for. Never exported, and used only as the
 * context of the transaction below.
 */
function stockReadContext(ctx: RequestContext, keeper: GrantedModuleId): RequestContext {
    const readKey = MODULE_ROW_READ_KEYS[keeper][0];
    let appPermissions = ctx.appPermissions;
    if (readKey) {
        const [domain, key] = readKey.split('.');
        const current = (ctx.appPermissions as unknown as Record<string, Record<string, boolean> | undefined>)[domain] ?? {};
        appPermissions = { ...ctx.appPermissions, [domain]: { ...current, [key]: true } } as unknown as PermissionSet;
    }
    return { ...ctx, heldModules: [keeper], readOnlyModules: [keeper], appPermissions };
}

/** Whether the workspace holds both modules in full now. */
export async function mayReadModuleStock(tenantId: string, reading: GrantedModuleId, keeper: GrantedModuleId): Promise<boolean> {
    if (!MODULE_STOCK_READERS[keeper]) return false;
    const held = await readHeldModulesById(tenantId);
    return held.includes(reading) && held.includes(keeper);
}

/** The stock `keeper` holds for this workspace, as `reading` may read it. */
export function moduleStockReaderFor(ctx: RequestContext, reading: GrantedModuleId, keeper: GrantedModuleId): BoundModuleStockReader {
    const scope: ModuleStockScope = { tenantId: ctx.tenantId };
    async function read<T>(ask: (reader: ModuleStockReader, db: PrismaTx) => Promise<T>): Promise<ModuleStockRead<T>> {
        const reader = MODULE_STOCK_READERS[keeper];
        if (!reader || !(await mayReadModuleStock(ctx.tenantId, reading, keeper))) return { held: false };
        const value = await runInTenantContext(stockReadContext(ctx, keeper), async (db) => {
            await db.$executeRaw`SET TRANSACTION READ ONLY`;
            return ask(reader, db);
        });
        return { held: true, value };
    }
    return {
        listItems: (input) => read((r, db) => r.listItems(db, scope, input)),
        readItem: (itemId) => read((r, db) => r.readItem(db, scope, itemId)),
        readFigures: (itemIds) => read((r, db) => r.readFigures(db, scope, itemIds)),
        listOrderMovements: (input) => read((r, db) => r.listOrderMovements(db, scope, input)),
    };
}
