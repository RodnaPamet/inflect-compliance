/**
 * The shape of a module's agent templates (Inflect Business P11.3c; U25).
 *
 * A template is a starting point for the lightweight agent builder: the job in
 * the agent's own words, the module tools it reads with, and the triggers it
 * may run on. It grants nothing. The builder copies it into a form the person
 * edits, and what is saved is a profile version like any other: its tools are
 * granted one by one through the register's own checks, its text passes the
 * profile text scan, and it runs only once a second person approves it.
 *
 * Data only, kept out of the module manifests on purpose: the manifests are
 * read in the browser, and a template's instructions are server data the
 * builder's API returns to a person who may manage agents.
 */

/**
 * The triggers a builder agent may name. A profile's `MESSAGE` trigger is
 * Agent 365's, reached through a Microsoft identity the builder does not set
 * up, so it is not offered here. `DELEGATION`, a work item handed to the agent
 * (Islestone module 6.3c), is: an agent whose tools are all a module's is set
 * up here. The form shows it where the workspace holds that module
 * (`src/lib/agentic/delegation-trigger.ts`).
 */
export const AGENT_TEMPLATE_TRIGGERS = ['ASK', 'AUTOMATION', 'TEST_RUN', 'DELEGATION'] as const;
export type AgentTemplateTrigger = (typeof AGENT_TEMPLATE_TRIGGERS)[number];

/** The settings a version written in the agent builder takes and the person does not choose. */
export const BUILDER_VERSION_DEFAULTS = {
    modelTier: 'balanced',
    effort: 'medium',
    maxTurns: 12,
} as const;

export interface ModuleAgentTemplate {
    /**
     * Unique within its module, in camelCase; the builder names it
     * `<module>:<name>` (`CRM:pipelineReview`). Its title and description are
     * the messages `agentTemplates.<module>.<name>.title` / `.description`.
     */
    readonly name: string;
    /**
     * What the agent is told, in English, as the profile's instructions. The
     * person may edit it before saving; a saved version is scanned like any
     * other, and naming a tool the version does not list is refused.
     */
    readonly instructions: string;
    /** The module's own agent tools it reads with, at least one. */
    readonly toolNames: readonly string[];
    /** The triggers it starts with, at least one. */
    readonly allowedTriggers: readonly AgentTemplateTrigger[];
    /** The module's own skills it is taught with (`src/lib/modules/agent-skills.ts`). The builder shows the template only while each may be mounted. */
    readonly skillNames?: readonly string[];
}
