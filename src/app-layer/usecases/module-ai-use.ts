/**
 * What a module may ask about the AI it used (Islestone module 8.1c), and all it may:
 * a grant of `eslint-rules/module-boundaries.js`. The count and the limit are Platform's
 * (`src/lib/agentic/module-ai-use.ts`, `src/lib/billing/module-ai-allowance.ts`); the
 * module says who may read them and what its groups are called, which only it knows.
 */
import type { GrantedModule } from '@prisma/client';

import { countedMonths, moduleAiStanding, moduleAiUse, type ModuleAiStanding, type ModuleAiUseRow } from '@/lib/agentic/module-ai-use';
import type { PrismaTx } from '@/lib/db-context';
import type { RequestContext } from '../types';

export type { ModuleAiStanding, ModuleAiUseRow } from '@/lib/agentic/module-ai-use';

/** What this workspace's own use of the module's AI came to, and the months it is told for (this one first, each by its start). In the caller's transaction. */
export async function readModuleAiUse(db: PrismaTx, ctx: RequestContext, module: GrantedModule, now: Date): Promise<{ months: readonly Date[]; rows: ModuleAiUseRow[] }> {
    const months = countedMonths(now);
    return { months, rows: await moduleAiUse(db, { tenantId: ctx.tenantId }, module, months.at(-1)!) };
}

/** This month against what the organization's seats include, all its workspaces together; `null` where there is no limit. */
export const readModuleAiStanding = (ctx: Pick<RequestContext, 'tenantId'>, module: GrantedModule, now: Date = new Date()): Promise<ModuleAiStanding | null> =>
    moduleAiStanding(ctx.tenantId, module, now);
