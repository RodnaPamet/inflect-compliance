/**
 * Who may use a module's tools for a person alone (Islestone module 6.4e;
 * `MCP_MODULE_PERSON_TOOL_NAMES`).
 *
 * QUESTION 4 of the phase 6 plan is answered here and nowhere else: do the
 * module's analytics and the text of its pages open to agents too? Until the
 * owner says so, no. They are read for somebody signed in, by the assistant
 * they asked, and shown to that person. CRM's customers, contacts and orders are
 * the same, by the owner's decision of 2026-12-30.
 *
 * Both terms are needed. `askedInAssistant` is the assistant's own mark, so an
 * agent's run, a scheduled one and `/api/mcp` never carry it, a run a person
 * started from their session included. An API key may ask the assistant a
 * question as well, and speaks for no person.
 *
 * Asked twice on every invocation, by the manifest of what it may load
 * (`buildMcpInvocation`) and by the registry that resolves a name
 * (`allReadTools`), so such a tool is neither listed nor called elsewhere.
 *
 * To open one to agents: move its name to `MCP_MODULE_READ_TOOL_NAMES` and its
 * definition to the module's list of agent tools, and decide the scope a key
 * needs for it. The scopes these tools name (`pm_analytics`, `pm_pages`,
 * `pm_cycles`, `pm_schedule`, `pm_lists`, `crm_records`) are ones no key can be given.
 */
import { isPersonContext } from '@/app-layer/request-context-kind';
import type { RequestContext } from '@/app-layer/types';

export function mayUsePersonTools(caller: { readonly ctx: RequestContext; readonly askedInAssistant?: true }): boolean {
    return caller.askedInAssistant === true && isPersonContext(caller.ctx);
}
