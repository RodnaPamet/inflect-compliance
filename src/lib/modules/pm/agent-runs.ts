/**
 * The PM module's end of an agent's run (6.3c), its declared entry point for
 * Platform's registry (`src/lib/modules/agent-runs.ts`). A run belongs to an
 * agent session on a work item; what follows its end is
 * `src/app-layer/usecases/pm/delegate-runs.ts`.
 */
import { settleDelegateRun } from '@/app-layer/usecases/pm/delegate-runs';
import type { ModuleAgentRunHandler } from '@/lib/modules/agent-run-types';

export const pmAgentRunHandler: ModuleAgentRunHandler = { settled: settleDelegateRun };
