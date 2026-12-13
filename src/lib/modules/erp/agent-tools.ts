/**
 * The ERP module's agent tools (Inflect Business P02.2b; U25).
 *
 * A module declares its agent tools here, as data typed by the shared tool
 * types, and the one tool registry (`src/lib/mcp/tools/registry.ts`) offers
 * them only to a request whose workspace holds the module. Every tool must
 * name a permission key of this module in `authorize.keys`
 * (`tests/unit/module-permission-keys.test.ts`): the key is switched off
 * wherever the module is not held, so the funnel refuses the call even if the
 * offer were wrong. Handlers call the module's own usecases; nothing here may
 * load a model SDK or any runtime code of the engine.
 *
 * Empty until a ERP phase ships its first tool.
 */
import type { McpReadTool } from '@/lib/mcp/tools/types';

export const ERP_AGENT_TOOLS: ReadonlyArray<McpReadTool<unknown>> = [];
