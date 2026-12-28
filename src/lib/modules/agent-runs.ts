/**
 * Who hears how a module's agent runs ended (Islestone module 6.3c; U25).
 *
 * One handler per granted module that asks for runs, each the module's own
 * declaration (`src/lib/modules/<m>/agent-runs.ts`, imported here through a
 * seam in `eslint-rules/module-boundaries.js`). Its one reader is the job that
 * brings the results back (`src/app-layer/usecases/module-agent-run-results.ts`).
 */
import type { ModuleAgentRunHandler } from './agent-run-types';
import type { GrantedModuleId } from './gate';
import { pmAgentRunHandler } from './pm/agent-runs';

export const MODULE_AGENT_RUN_HANDLERS: Readonly<Record<GrantedModuleId, ModuleAgentRunHandler | null>> = {
    CRM: null,
    ERP: null,
    PM: pmAgentRunHandler,
};
