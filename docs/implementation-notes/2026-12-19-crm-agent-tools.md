# 2026-12-19 — CRM's agent tools (Inflect Business P11.3c)

## Design

P11's step 3 asks for "the lightweight agent builder on the shared agentic
engine (U25): module tools from manifests, proposals only, settings in the
admin console". This part is the first third: CRM's own read tools, offered
through the one MCP funnel and grantable to an agent only where the workspace
holds CRM. The builder screen and module proposals follow in their own parts.

```
src/lib/modules/crm/agent-tools.ts   CRM_AGENT_TOOLS (data, typed by the shared tool types)
        │  joined by moduleReadToolsFor(heldModules)
        ▼
src/lib/mcp/tools/registry.ts        allReadTools(inv) = built-in + held modules' + external
        ▲  names copied into the leaf
src/lib/mcp/tool-catalogue.ts        MCP_MODULE_READ_TOOL_NAMES, moduleOfMcpTool
        │  read by
        ▼
grantAgentTool / listAgentTools      refuse or hide a tool of a module not held
```

Each tool is the read a seller makes on a CRM screen, through the screen's own
usecase: `crm_get_sales_metrics` (`getCrmSalesMetrics`),
`crm_list_sales_metric_records` (`listCrmSalesMetricRecords`) and
`crm_list_deals` (`listCrmDeals`). The usecase applies CRM's visibility, so a
deal at another member's private account never reaches an agent, whoever
granted what.

## Files

| File | Role |
| --- | --- |
| `src/lib/modules/crm/agent-tools.ts` | The three tools: strict arguments, `crm.view`, scope `crm:read` |
| `src/lib/mcp/tool-catalogue.ts` | `MCP_MODULE_READ_TOOL_NAMES`, `moduleOfMcpTool`; module names join `MCP_TOOL_NAMES` and the key-scope map |
| `src/app-layer/usecases/agent-tool-exposure.ts` | The Tools tab offers a module's tool only where held; a grant elsewhere is `MODULE_NOT_HELD` |
| `tests/unit/crm/agent-tools.test.ts` | The tools with their usecases mocked |
| `tests/integration/crm-agent-tools.test.ts` | The real `/api/mcp` route with agent-bound keys |

## Decisions

- **Module names live in the leaf catalogue by module, not in
  `MCP_READ_TOOL_NAMES`.** The grant check, the policy card and the
  key-scope map read the catalogue, so a tool outside it can be neither
  granted nor named. `MCP_READ_TOOL_NAMES` stays the built-in list, because
  the auditor's remit reads it and an auditor of the compliance programme has
  no business reading a sales pipeline.
- **The offer still follows the module, not the grant.** The invocation
  snapshots every catalogue name, but the registry resolves a module's tool
  only for a context holding the module. A grant row written while CRM was
  held resolves nothing once it is gone; it is not deleted, so the grant
  comes back with the module.
- **A grant of a module's tool is refused where the module is not held.**
  Refusing by name says why (`MODULE_NOT_HELD`) rather than offering a grant
  that would never resolve.
- **Read tools only.** P11's plan says proposals only, and a proposal kind
  is a database enum that takes two deploys; module proposals are their own
  part.
