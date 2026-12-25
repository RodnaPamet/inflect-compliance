/**
 * Tool-manifest approval — the audited privileged act that clears a refusal.
 *
 * ## What a pin is, and why re-approval is privileged
 *
 * A tool definition is three fields the model reads — name, DESCRIPTION and
 * parameter schema. `McpToolManifestPin` records the definition a tenant has on
 * file for one tool, and the MCP boundary refuses that tool while the build no
 * longer matches. Approving is therefore the act of saying "this new instruction
 * text is legitimate", which is the exact decision an attacker who has managed
 * to change a description needs somebody to make. It carries a permission key,
 * it names the approver in a column, and it writes a hash-chained audit row.
 *
 * ## `expectedManifestHash` is required, and it is not ceremony
 *
 * An approval endpoint that took only a tool name would approve WHATEVER the
 * build says at the moment the request lands — including a definition that
 * changed between the operator reading the diff and clicking the button. The
 * caller must name the hash it is approving, and a mismatch is a 400. The
 * operator approves what they reviewed or nothing.
 *
 * ## Nothing here writes a description anywhere
 *
 * Not to the audit row, not to a log line, not to the in-app notification, not
 * to the response beyond what the caller already sent. The row carries hashes,
 * the tool name, the revision and the approver. An audit trail that quoted the
 * text would make the ledger — and the SIEM it streams to — another place the
 * injected instructions are delivered, and every one of those readers is a
 * model or a person. The bell added by #2561 is one more such reader and obeys
 * the same rule: it names the tool and never the definition.
 */
import { z } from 'zod';

import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { badRequest, notFound } from '@/lib/errors/types';
import { toolDefinitionsFor } from '@/lib/mcp/tool-definitions';
import {
    hashToolManifest,
    verifyToolManifest,
    type ApprovedToolManifest,
    type ToolDefinition,
    type ToolManifestHashes,
    type ToolManifestStatus,
} from '@/lib/mcp/tool-manifest';
import { logger } from '@/lib/observability/logger';

import { assertCanRead } from '../policies/common';
import { assertAgentGovernanceAdmin } from '../policies/agent-governance.policies';
import { logEvent } from '../events/audit';
import {
    createAgenticNotification,
    resolveAgenticRecipients,
} from '../notifications/agentic';
import type { RequestContext } from '../types';
import { pinDetail, toolSubject } from '@/lib/notifications/agentic-bodies';

// ── Read ────────────────────────────────────────────────────────────────────

export interface ToolManifestState {
    toolName: string;
    status: ToolManifestStatus;
    /** The hash of the definition this build carries. */
    liveManifestHash: string;
    liveAnnotationsHash: string | null;
    liveDescriptionHash: string;
    /**
     * THE LIVE TEXT, so an approval can be read rather than guessed (#2452).
     *
     * Only HASHES are pinned — `McpToolManifestPin` stores `descriptionHash`,
     * `schemaHash`, `manifestHash` and no text at all. So the previously
     * approved wording is NOT RECOVERABLE, and a true old-vs-new textual diff
     * cannot be rendered from stored state at any cost. The screen says so
     * rather than implying a comparison it cannot make.
     *
     * What IS renderable, and is the thing that matters: WHICH of the three
     * fields moved (from the hashes) plus the live text the operator is being
     * asked to accept. This module's own header explains why that is enough to
     * be dangerous — "the description is instruction text delivered straight to
     * the model", so a description-only change with an identical name and
     * schema is the poisoning case, and it is precisely the case a reader
     * skimming hashes would wave through.
     */
    liveDescription: string;
    /** The live input schema, canonical JSON, for the same reason. */
    liveSchema: string;
    liveSchemaHash: string;
    /** The hash on file, or `null` when nothing is pinned. */
    approvedManifestHash: string | null;
    /** Null when the pin predates the annotations axis, or when unpinned. */
    approvedAnnotationsHash: string | null;
    approvedDescriptionHash: string | null;
    approvedSchemaHash: string | null;
    approvalSource: string | null;
    approvedByUserId: string | null;
    approvedAt: Date | null;
    revision: number | null;
    /** True while the boundary is refusing this tool. */
    blocked: boolean;
}

/**
 * Every tool this build can offer this workspace, those of the modules it holds
 * included, with its pin state — the list an operator acts on. Driven from the
 * LIVE registries and not from the pin table, so a tool that has never been
 * called still appears: a table-driven list would show only tools somebody had
 * already exercised, which is the wrong half.
 */
export async function listToolManifests(ctx: RequestContext): Promise<ToolManifestState[]> {
    assertCanRead(ctx);

    const defs = toolDefinitionsFor(ctx.heldModules);
    const pins = await runInTenantContext(ctx, (db) =>
        db.mcpToolManifestPin.findMany({
            // By name, because the table also holds the pins of external tools,
            // which a workspace adds without a bound of ours: read together
            // under one `take`, enough of them would push a built-in tool's pin
            // out and show it as never approved.
            where: { tenantId: ctx.tenantId, toolName: { in: defs.map((d) => d.name) } },
            take: defs.length,
            select: {
                toolName: true,
                descriptionHash: true,
                annotationsHash: true,
                schemaHash: true,
                manifestHash: true,
                revision: true,
                approvedByUserId: true,
                approvalSource: true,
                approvedAt: true,
            },
        }),
    );
    const byName = new Map(pins.map((p) => [p.toolName, p]));

    return defs.map((def) => manifestStateOf(def, byName.get(def.name) ?? null));
}

/**
 * One tool's pin state, as the shape an operator acts on.
 *
 * Extracted so the EXTERNAL catalogue answers with the same verdict this one
 * does. Two copies of this mapping would drift, and the direction they drift
 * in is the dangerous one: `blocked` and `status` are what a reviewer reads
 * before accepting instruction text, so an external tool computing them even
 * slightly differently would be a second, quieter approval rule.
 *
 * `toolName` is a parameter rather than `def.name` because the two differ for
 * an external tool: the pin is keyed by the QUALIFIED name (the grant's
 * primary key), while the hash covers the definition the server actually
 * advertised, under the name IT used. Hashing the qualified name instead would
 * make the attestation a statement about our naming scheme rather than about
 * what the far end said.
 */
export function manifestStateOf(
    def: ToolDefinition,
    pin: ApprovedToolManifest | null,
    toolName: string = def.name,
): ToolManifestState {
    const verdict = verifyToolManifest(def, pin);
    return {
        toolName,
        status: verdict.status,
        liveManifestHash: verdict.live.manifestHash,
        liveAnnotationsHash: verdict.live.annotationsHash,
        liveDescriptionHash: verdict.live.descriptionHash,
        liveDescription: def.description,
        liveSchema: JSON.stringify(def.inputSchema, null, 2),
        liveSchemaHash: verdict.live.schemaHash,
        approvedManifestHash: pin?.manifestHash ?? null,
        approvedAnnotationsHash: pin?.annotationsHash ?? null,
        approvedDescriptionHash: pin?.descriptionHash ?? null,
        approvedSchemaHash: pin?.schemaHash ?? null,
        approvalSource: pin?.approvalSource ?? null,
        approvedByUserId: pin?.approvedByUserId ?? null,
        approvedAt: (pin as { approvedAt?: Date } | null)?.approvedAt ?? null,
        revision: pin?.revision ?? null,
        blocked: verdict.mustRefuse,
    };
}

// ── Approve ─────────────────────────────────────────────────────────────────

export const ApproveToolManifestSchema = z
    .object({
        toolName: z.string().min(1).max(200),
        /**
         * The manifest hash the caller reviewed. Required — see the header for
         * why an approval that did not name one would approve the wrong thing.
         */
        expectedManifestHash: z.string().regex(/^[0-9a-f]{64}$/, 'Expected a SHA-256 hex digest'),
    })
    .strict();

export type ApproveToolManifestInput = z.infer<typeof ApproveToolManifestSchema>;

export interface ApproveToolManifestResult {
    toolName: string;
    manifestHash: string;
    previousManifestHash: string | null;
    revision: number;
    approvedByUserId: string;
    /** False when the pin already matched — the call was a no-op. */
    changed: boolean;
}

/**
 * Approve the tool definition this build carries, clearing the boundary's
 * refusal and recording WHO accepted it.
 */
export async function approveToolManifest(
    ctx: RequestContext,
    input: unknown,
): Promise<ApproveToolManifestResult> {
    assertAgentGovernanceAdmin(ctx, 'agent_registry');

    const parsed = ApproveToolManifestSchema.safeParse(input);
    if (!parsed.success) {
        throw badRequest('Invalid tool-manifest approval', parsed.error.flatten());
    }
    const { toolName, expectedManifestHash } = parsed.data;

    const def = toolDefinitionsFor(ctx.heldModules).find((d) => d.name === toolName);
    if (!def) {
        // A tool this build does not define, or one of a module this workspace
        // does not hold. NOT an approvable thing: pinning a name with no
        // definition behind it would create a row that clears a refusal for
        // whatever later claims that name.
        throw notFound(`No MCP tool named "${toolName}" exists in this build`);
    }

    const live = hashToolManifest(def);
    if (live.manifestHash !== expectedManifestHash) {
        throw badRequest(
            'The tool definition changed since it was reviewed. Re-read the current ' +
                'definition and approve that hash.',
        );
    }

    // `userId` is what the accountability column exists for; a context without
    // one cannot approve. This is unreachable through the route (a permission
    // gate implies a session) and is checked anyway, because the column's whole
    // value is that it is never null on an APPROVED row.
    if (!ctx.userId) {
        throw badRequest('An approving user is required');
    }
    const approvedByUserId = ctx.userId;

    return runInTenantContext(ctx, (db) =>
        writeToolManifestPin(db, ctx, toolName, live, approvedByUserId),
    );
}

/**
 * Write one tool's pin, its audit row and its bell — THE approval rule, once.
 *
 * Extracted so an EXTERNAL tool is accepted by exactly this code rather than a
 * parallel copy. What a second copy would risk is not tidiness: this function
 * decides whether a supply-chain accept is recorded with an approver's name,
 * whether a re-approval that changed nothing stays silent, and whether the bell
 * rings at all. An external variant drifting on any of those would be a quieter
 * way to clear a refusal — exactly what somebody who has just changed a tool
 * description needs.
 *
 * Takes `db` instead of opening its own transaction: the pin, its audit row and
 * its notification have to land in ONE tenant context, and the caller owns it.
 */
export async function writeToolManifestPin(
    db: PrismaTx,
    ctx: RequestContext,
    toolName: string,
    live: ToolManifestHashes,
    approvedByUserId: string,
    /**
     * Whether the accepted definition declares a write (#3672). Supplied by the
     * EXTERNAL approval, from the same catalogue read the hashes came from;
     * omitted by the built-in approval, whose write class is code rather than
     * attested data, and which therefore leaves the column NULL.
     */
    declaresWrite?: boolean,
): Promise<ApproveToolManifestResult> {
    const existing = await db.mcpToolManifestPin.findUnique({
        where: { tenantId_toolName: { tenantId: ctx.tenantId, toolName } },
        select: {
            id: true,
            manifestHash: true,
            annotationsHash: true,
            revision: true,
            approvalSource: true,
            declaresWrite: true,
        },
    });

    // ── THE NO-OP GUARD HAS TO KNOW ABOUT BOTH AXES ─────────────────────────
    //
    // It compared `manifestHash` alone. Annotations are deliberately NOT part
    // of that hash, so an approval that exists precisely BECAUSE a server
    // flipped `readOnlyHint` would have matched here, returned `changed:
    // false`, and written nothing — the operator would have approved a drift
    // and the pin would still carry the old attestation.
    //
    // A null `annotationsHash` on the existing row is a pin from before the
    // column, so writing one is a real change and must not short-circuit.
    //
    // ── …AND ABOUT WHO ACCEPTED IT, AND WHAT IT DECLARES (#3672) ───────────
    //
    // Equal hashes on a `BASELINE` row are NOT nothing to record. A baseline
    // is a definition the boundary observed on first use and nobody accepted;
    // a person approving that same definition now is the acceptance the row
    // has never held. Short-circuiting here left the pin `BASELINE` for ever
    // unless the server happened to change the tool — so the integration
    // passport's HIGH "BASELINE pin" finding could not be cleared through the
    // product. The same argument the null-`annotationsHash` case makes above:
    // a pin that lacks something the approval supplies has changed when the
    // approval supplies it.
    //
    // A write declaration the approval supplies and the row lacks (NULL, from
    // before the column) is recorded the same way, once per tool.
    if (
        existing &&
        existing.approvalSource === 'APPROVED' &&
        existing.manifestHash === live.manifestHash &&
        existing.annotationsHash === live.annotationsHash &&
        (declaresWrite === undefined || existing.declaresWrite === declaresWrite)
    ) {
        return {
            toolName,
            manifestHash: existing.manifestHash,
            previousManifestHash: null,
            revision: existing.revision,
            approvedByUserId,
            changed: false,
        };
    }

    const previousManifestHash = existing?.manifestHash ?? null;
    const revision = (existing?.revision ?? 0) + 1;

    if (existing) {
        await db.mcpToolManifestPin.update({
            where: { id: existing.id },
            data: {
                descriptionHash: live.descriptionHash,
                schemaHash: live.schemaHash,
                manifestHash: live.manifestHash,
                annotationsHash: live.annotationsHash,
                approvalSource: 'APPROVED',
                approvedByUserId,
                approvedAt: new Date(),
                revision,
                previousManifestHash,
                // Undefined leaves the column as it is; a built-in pin never
                // gains a declaration, and an external one gets the approval's.
                ...(declaresWrite === undefined ? {} : { declaresWrite }),
            },
        });
    } else {
        await db.mcpToolManifestPin.create({
            data: {
                tenantId: ctx.tenantId,
                toolName,
                descriptionHash: live.descriptionHash,
                schemaHash: live.schemaHash,
                manifestHash: live.manifestHash,
                annotationsHash: live.annotationsHash,
                approvalSource: 'APPROVED',
                approvedByUserId,
                approvedAt: new Date(),
                revision,
                previousManifestHash,
                declaresWrite: declaresWrite ?? null,
            },
        });
    }

    await logEvent(db, ctx, {
        entityType: 'McpToolManifestPin',
        entityId: toolName,
        action: 'MCP_TOOL_MANIFEST_APPROVED',
        details: `Tool manifest approved for "${toolName}" (revision ${revision})`,
        detailsJson: {
            category: 'custom',
            event: 'mcp_tool_manifest_approved',
            tool: toolName,
            // Digests and the approver. Never the description — see header.
            manifestHash: live.manifestHash,
            previousManifestHash,
            descriptionHash: live.descriptionHash,
            schemaHash: live.schemaHash,
            revision,
            approvedByUserId,
            // Recorded so the passport can cite the move that redeclared a
            // tool read-only (#3672). Absent for a built-in.
            ...(declaresWrite === undefined ? {} : { declaresWrite }),
        },
    });

    // ─── The bell (#2561) ───────────────────────────────────────────
    //
    // ONLY ON THIS PATH, which is the guard. The `changed: false` return
    // above leaves before any of this, so a re-approval that matches the
    // hash already on file writes no pin, no audit row and no bell. A
    // notification for a call that changed nothing is the fastest way to
    // teach somebody to ignore this particular bell, and this is the one
    // bell in the agentic set that announces a supply-chain accept.
    //
    // AFTER the audit row, and best-effort — the same shape and the same
    // reasoning as the kill switch (`agent-kill-switch.ts`). The audit
    // entry is the durable record; an approval that failed because the
    // bell was down would leave the boundary refusing a tool a human has
    // accepted, which is the wrong failure mode for a clearing action.
    //
    // INSIDE the tenant transaction: `Notification` is tenant-scoped under
    // RLS, so the write needs the bound client. `createMany({
    // skipDuplicates: true })` cannot throw P2002 and poison the
    // transaction, which is why the emitter uses it.
    try {
        // `null` agent — the accept is TENANT-WIDE. There is no single
        // agent to route to, so this resolves the workspace's ACTIVE
        // OWNERs, which is exactly the audience for a decision that binds
        // every agent at once. No new recipient logic.
        const { recipientUserIds } = await resolveAgenticRecipients(db, ctx.tenantId, null);
        await createAgenticNotification(db, 'AGENT_TOOL_MANIFEST_PIN_CHANGED', {
            tenantId: ctx.tenantId,
            tenantSlug: ctx.tenantSlug ?? null,
            // The TOOL NAME is the entity: there is no per-pin surface to
            // link to, and it is the right thing for the day-granular
            // dedupe key to collapse on.
            entityId: toolName,
            // The name, and nothing else from the definition. The header
            // of this module explains why the description reaches no
            // audit row, no log line and no response — a bell row is one
            // more reader, and it is read by people.
            subject: toolSubject(toolName),
            detail: pinDetail(previousManifestHash === null ? null : revision),
            recipientUserIds,
            actorUserId: approvedByUserId,
        });
    } catch (err) {
        logger.warn('notification: failed to record tool-manifest pin bell', {
            requestId: ctx.requestId,
            tenantId: ctx.tenantId,
            tool: toolName,
            // Never `String(err)` — a thrown Prisma error can carry the
            // row it was writing, and this row's `message` names the tool
            // this workspace just accepted.
            error: err instanceof Error ? err.message : 'non-Error thrown',
        });
    }

    return {
        toolName,
        manifestHash: live.manifestHash,
        previousManifestHash,
        revision,
        approvedByUserId,
        changed: true,
    };
}
