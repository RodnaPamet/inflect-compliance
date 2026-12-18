/**
 * The PM module's agent tools (Islestone; owner decision 798).
 *
 * A module declares its agent tools here, as data typed by the shared tool
 * types, and the one tool registry (`src/lib/mcp/tools/registry.ts`) offers
 * them only to a request whose workspace holds the module. Every tool must
 * name a permission key of this module in `authorize.keys`
 * (`tests/unit/module-permission-keys.test.ts`). Handlers call the module's
 * own usecases; nothing here may load a model SDK or any runtime code of the
 * engine.
 *
 * Empty until a PM phase ships its first tool.
 */
import type { McpReadTool } from '@/lib/mcp/tools/types';

export const PM_AGENT_TOOLS: ReadonlyArray<McpReadTool<unknown>> = [];
