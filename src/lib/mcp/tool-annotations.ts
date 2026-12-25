/**
 * The MCP tool annotations this build declares for its OWN tools (#6115).
 *
 * The hints are derived from a tool's capability class, never written per
 * tool, so a tool cannot claim one thing and do another:
 *
 *   - a READ tool calls one read usecase and changes nothing;
 *   - a PROPOSE tool queues a proposal a person decides. It changes no record
 *     itself, so it is not destructive, but each call queues another proposal,
 *     so it is not idempotent;
 *   - a tool that WRITES the calling agent's own record (`McpReadTool.ownRecord`)
 *     is on the read surface and adds to the agent's own session. It changes
 *     nothing else, so it is not destructive, and it is neither read-only nor
 *     idempotent.
 *
 * Every one of them works on this workspace's own data, so none is open-world.
 *
 * They are offered to the client at `tools/list` and are not part of a
 * built-in tool's manifest pin (`pinnedDefinitionOf`): they ship as code with
 * this build, as the capability class they come from does. An EXTERNAL tool
 * keeps the annotations its server declared, which ARE pinned.
 */

export interface McpToolAnnotations {
    readonly readOnlyHint: boolean;
    readonly destructiveHint: boolean;
    readonly idempotentHint: boolean;
    readonly openWorldHint: boolean;
}

export const READ_TOOL_ANNOTATIONS: McpToolAnnotations = Object.freeze({
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
});

export const PROPOSE_TOOL_ANNOTATIONS: McpToolAnnotations = Object.freeze({
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false,
});

export const OWN_RECORD_TOOL_ANNOTATIONS: McpToolAnnotations = Object.freeze({
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false,
});
