/**
 * What a tool's manifest pin covers, and the name it is kept under (#6126).
 *
 * ONE function, asked by both places that verify a tool against its pin: the
 * listing (`approvedToolDescriptors`, at `tools/list`) and the call
 * (`assertToolManifestPinned`, at `tools/call`). They used to build the
 * definition each for itself, and they disagreed about an external tool:
 *
 *   - the call hashed it under the SERVER's name with the server's annotations,
 *     keyed under our qualified `mcp__<connectionId>__<tool>`: the shape the pin
 *     was taken in;
 *   - the listing hashed the qualified name with no annotations. `manifestHash`
 *     folds the name in, so every approved external tool read as
 *     `DEFINITION_CHANGED`, was withheld from `tools/list`, and logged a drift
 *     alarm on every listing.
 *
 * Built-in tools pin no annotations. Their hints are code, derived from the
 * tool's capability class in this build (`tool-annotations.ts`), not a
 * declaration from a far end that could change under us. That is the same
 * reason a built-in pin records no `declaresWrite`. So a built-in's
 * annotations are stripped here even when its descriptor carries them, and
 * every pin taken before the descriptors carried them stays valid.
 *
 * PURE: no database, no clock.
 */
import { parseExternalToolName } from './external-tool-name';
import type { ToolDefinition } from './tool-manifest';

export interface PinnedDefinition {
    /** The definition the pin's hashes are taken over. */
    readonly def: ToolDefinition;
    /** The name the pin is stored under. */
    readonly keyName: string;
}

export function pinnedDefinitionOf(tool: ToolDefinition): PinnedDefinition {
    const external = parseExternalToolName(tool.name);
    if (external) {
        return {
            def: {
                name: external.toolName,
                description: tool.description,
                inputSchema: tool.inputSchema,
                annotations: tool.annotations,
            },
            keyName: tool.name,
        };
    }
    return {
        def: { name: tool.name, description: tool.description, inputSchema: tool.inputSchema },
        keyName: tool.name,
    };
}
