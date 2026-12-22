/**
 * The shapes of a module's limit on an API key (Islestone module A37), apart
 * from the hooks that read one (`api-key-limits.ts`): `RequestContext` names a
 * limit, every file names `RequestContext`, and the public routes must reach no
 * module's records, not by a type either
 * (`tests/guardrails/trust-center-coverage.test.ts`).
 */
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';

/** What one key may see of a module, beside its scopes. */
export interface ModuleKeyLimit {
    /** The projects the key is limited to (none left is none), or `null`: every project its creator sees. */
    readonly projectIds: readonly string[] | null;
}

/** A key's limit as the API keys page shows it to one reader. */
export interface ModuleKeyLimitView {
    /** The named projects this reader may see. */
    readonly projects: ReadonlyArray<{ readonly id: string; readonly name: string; readonly keyPrefix: string }>;
    /** Named projects this reader may not see, or that are gone. */
    readonly hiddenProjectCount: number;
}

export interface ApiKeyLimitHook {
    /** This key's limit, read as the key's own context (`ctx.apiKeyId`). */
    read(ctx: RequestContext): Promise<ModuleKeyLimit>;
    /** Check what the person asked for and store it with the new key; a bad request is a 400. `undefined` asks for no limit. */
    write(db: PrismaTx, ctx: RequestContext, apiKeyId: string, requested: ModuleKeyLimitRequest | undefined): Promise<ModuleKeyLimit>;
    /** The limits of these keys, for a person reading the list; a key with none has no entry. */
    describe(ctx: RequestContext, apiKeyIds: readonly string[]): Promise<ReadonlyMap<string, ModuleKeyLimitView>>;
}

/** What a create asks for: the projects by id. */
export interface ModuleKeyLimitRequest {
    readonly projectIds?: readonly string[] | null;
}
