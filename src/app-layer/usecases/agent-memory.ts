/**
 * Agent memory — usecases (agent memory, Step 1; `docs/agent-memory-design.md`).
 *
 * What one registered agent remembers between runs: mem0's shape over an IC
 * store. Four verbs, and who may use each is the point of this file:
 *
 *   listAgentMemories      a person or key that may read the agent inventory
 *                          (`mayReadAgentInventory`): the operator's view.
 *   deleteAgentMemory      a PERSON holding `admin.agent_registry`, never a key,
 *   wipeAgentMemories      an agent or a job: removing what an agent knows is a
 *                          governance act.
 *   writeExtractedMemories ONLY the agent's own run: a context whose `agentId`
 *                          is the agent. No person writes a memory, and no
 *                          agent writes another's. The platform's post-run
 *                          extraction (Step 6) is the one intended caller; no
 *                          tool the agent calls reaches it. The caller hands
 *                          TEXT only: the write embeds it through the
 *                          deployment's embedding route (Step 3), so a row's
 *                          vector and revision come from the seam, never from
 *                          whoever called.
 *
 * Recall (`recallAgentMemories`) is Step 5, and nothing in production calls any
 * of these yet: no route, tool, page or job.
 *
 * ## What never leaves
 *
 * The memory text reaches no audit row, log line or error: audit rows carry
 * ids, counts and digests. The text is sanitised on write (`sanitizePlainText`)
 * and encrypted at rest (Epic B), and the digest that dedupes it is a keyed
 * HMAC bound to the tenant, so it cannot be tested against a guess without the
 * deployment key or compared across tenants.
 */
import { z } from 'zod';

import type { RequestContext } from '../types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { AppError, ConflictError, ForbiddenError, NotFoundError, ValidationError } from '@/lib/errors/types';
import { logEvent } from '../events/audit';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { keyedChangeDigest } from '@/lib/security/encryption';
import { mayReadAgentInventory } from '@/lib/agent-inventory-read';
import { isPersonContext } from '../request-context-kind';
import {
    AGENT_MEMORY_CATEGORIES,
    AGENT_MEMORY_GUARD_VERDICTS,
    type AgentMemoryCategory,
} from '@/lib/agentic/memory/categories';
import { encodeMemoryEmbedding } from '@/lib/agentic/memory/similarity';
import { embedMemoryPassages, type MemoryEmbedder } from '../services/agent-memory-embedding';
import {
    AGENT_MEMORY_LIST_MAX,
    AGENT_MEMORY_MAX_LIVE,
    AgentMemoryRepository,
    type AgentMemoryInsert,
} from '../repositories/AgentMemoryRepository';

export { AGENT_MEMORY_MAX_LIVE, AGENT_MEMORY_LIST_MAX };

/** The most memories one write may carry: the top of the per-run memory ladder (Step 4). */
export const AGENT_MEMORY_MAX_PER_WRITE = 50;
/** The longest memory text, after sanitising. A memory is a fact, not a document. */
export const AGENT_MEMORY_MAX_TEXT = 1000;
/** The longest retention a write may name, in days: the top of the retention ladder (Step 4). */
export const AGENT_MEMORY_MAX_RETENTION_DAYS = 365;

const DAY_MS = 24 * 60 * 60 * 1000;

/** The digest's domain. A new use of `keyedChangeDigest` takes its own. */
const DIGEST_DOMAIN = 'agent-memory';

// ─── Refusals ────────────────────────────────────────────────────────

export type AgentMemoryRefusal =
    | 'NOT_INVENTORY_READER'
    | 'NOT_A_PERSON'
    | 'NOT_REGISTER_HOLDER'
    | 'NOT_THE_AGENTS_OWN_RUN'
    | 'AGENT_NOT_FOUND'
    | 'AGENT_NOT_ACTIVE'
    | 'MEMORY_NOT_FOUND'
    | 'MEMORY_TEXT_EMPTY'
    | 'SUPERSEDED_TARGET_GONE'
    | 'AGENT_MEMORY_FULL'
    | 'MEMORY_EMBEDDING_UNAVAILABLE'
    | 'CONCURRENT_CHANGE';

function refuse(reason: AgentMemoryRefusal, message: string, extra: Record<string, unknown> = {}): AppError {
    const details = { reason, ...extra };
    switch (reason) {
        case 'NOT_INVENTORY_READER':
        case 'NOT_A_PERSON':
        case 'NOT_REGISTER_HOLDER':
        case 'NOT_THE_AGENTS_OWN_RUN':
            return new ForbiddenError(message, details);
        case 'AGENT_NOT_FOUND':
        case 'MEMORY_NOT_FOUND':
            return new NotFoundError(message, details);
        case 'MEMORY_TEXT_EMPTY':
            return new ValidationError(message, details);
        default:
            return new ConflictError(message, details);
    }
}

// ─── Authority ───────────────────────────────────────────────────────

function assertMayReadMemories(ctx: RequestContext): void {
    if (!mayReadAgentInventory(ctx.appPermissions?.admin)) {
        throw refuse('NOT_INVENTORY_READER', 'You may not read the agent inventory.');
    }
}

/** A person, holding the register key itself: a coarse admin tier is not enough. */
function assertMayRemoveMemories(ctx: RequestContext): void {
    if (!isPersonContext(ctx)) {
        throw refuse('NOT_A_PERSON', 'Only a person may remove what an agent remembers.');
    }
    if (ctx.appPermissions?.admin?.agent_registry !== true) {
        throw refuse('NOT_REGISTER_HOLDER', 'Removing an agent’s memories needs the agent register permission.');
    }
}

function assertAgentsOwnRun(ctx: RequestContext, agentId: string): void {
    if (ctx.agentId === undefined || ctx.agentId !== agentId) {
        throw refuse('NOT_THE_AGENTS_OWN_RUN', 'A memory is written only by the agent’s own run.');
    }
}

async function findAgent(db: PrismaTx, ctx: RequestContext, agentId: string) {
    const agent = await db.registeredAgent.findFirst({
        where: { id: agentId, tenantId: ctx.tenantId, deletedAt: null },
        select: { id: true, name: true, status: true },
    });
    if (!agent) throw refuse('AGENT_NOT_FOUND', 'No such agent.');
    return agent;
}

// ─── The digest ──────────────────────────────────────────────────────

/** The text as the digest reads it: NFC, case-folded, one space between words. */
export function normaliseMemoryText(text: string): string {
    return text.normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim();
}

/** The keyed digest of a memory's text, bound to the tenant. */
export function agentMemoryDigest(tenantId: string, text: string): string {
    return keyedChangeDigest(DIGEST_DOMAIN, `${tenantId}\u0000${normaliseMemoryText(text)}`);
}

// ─── Read ────────────────────────────────────────────────────────────

export interface AgentMemoryView {
    readonly id: string;
    readonly text: string;
    readonly category: string;
    readonly provenance: string;
    readonly guardVerdict: string;
    readonly guardRuleIds: readonly string[];
    readonly policyCardVersion: number;
    readonly profileVersion: number | null;
    readonly sourceRunId: string | null;
    readonly subjectUserId: string | null;
    readonly supersedesId: string | null;
    readonly supersededAt: Date | null;
    readonly expiresAt: Date;
    readonly createdAt: Date;
    /** LIVE (recall returns it), SUPERSEDED or EXPIRED. */
    readonly state: 'LIVE' | 'SUPERSEDED' | 'EXPIRED';
}

/**
 * One agent's memories, newest first: the live ones, or with `includeHistory`
 * the superseded and expired ones too. `truncated` says the agent holds more
 * than were returned.
 */
export async function listAgentMemories(
    ctx: RequestContext,
    agentId: string,
    options: { readonly includeHistory?: boolean; readonly limit?: number; readonly now?: Date } = {},
): Promise<{ memories: AgentMemoryView[]; truncated: boolean }> {
    assertMayReadMemories(ctx);
    const now = options.now ?? new Date();
    return runInTenantContext(ctx, async (db) => {
        await findAgent(db, ctx, agentId);
        const { rows, truncated } = await AgentMemoryRepository.listForAgent(db, ctx, agentId, {
            now,
            includeHistory: options.includeHistory === true,
            limit: options.limit ?? AGENT_MEMORY_LIST_MAX,
        });
        return {
            truncated,
            memories: rows.map((r) => ({
                id: r.id,
                text: r.memoryText,
                category: r.category,
                provenance: r.provenance,
                guardVerdict: r.guardVerdict,
                guardRuleIds: r.guardRuleIds,
                policyCardVersion: r.policyCardVersion,
                profileVersion: r.profileVersion,
                sourceRunId: r.sourceRunId,
                subjectUserId: r.subjectUserId,
                supersedesId: r.supersedesId,
                supersededAt: r.supersededAt,
                expiresAt: r.expiresAt,
                createdAt: r.createdAt,
                state: r.supersededAt !== null ? 'SUPERSEDED' : r.expiresAt <= now ? 'EXPIRED' : 'LIVE',
            })),
        };
    });
}

// ─── Remove ──────────────────────────────────────────────────────────

/** Delete one memory of one agent outright. A 404 when it is not this agent's. */
export async function deleteAgentMemory(
    ctx: RequestContext,
    agentId: string,
    memoryId: string,
): Promise<{ deleted: 1 }> {
    assertMayRemoveMemories(ctx);
    return runInTenantContext(ctx, async (db) => {
        const agent = await findAgent(db, ctx, agentId);
        const count = await AgentMemoryRepository.deleteOne(db, ctx, agentId, memoryId);
        if (count !== 1) throw refuse('MEMORY_NOT_FOUND', 'This agent has no such memory.');
        await logEvent(db, ctx, {
            action: 'AGENT_MEMORY_DELETED',
            entityType: 'AgentMemory',
            entityId: memoryId,
            details: `Deleted a memory of agent ${agent.name}`,
            detailsJson: {
                category: 'data_lifecycle',
                entityName: 'AgentMemory',
                operation: 'deleted',
                // Ids only: the text reaches no audit row.
                before: { agentId: agent.id, memoryId },
            },
        });
        return { deleted: 1 as const };
    });
}

/** Delete every memory of one agent, history included. */
export async function wipeAgentMemories(ctx: RequestContext, agentId: string): Promise<{ deleted: number }> {
    assertMayRemoveMemories(ctx);
    return runInTenantContext(ctx, async (db) => {
        const agent = await findAgent(db, ctx, agentId);
        const deleted = await AgentMemoryRepository.deleteAllForAgent(db, ctx, agentId);
        await logEvent(db, ctx, {
            action: 'AGENT_MEMORIES_WIPED',
            entityType: 'RegisteredAgent',
            entityId: agent.id,
            details: `Deleted every memory of agent ${agent.name} (${deleted})`,
            detailsJson: {
                category: 'data_lifecycle',
                entityName: 'AgentMemory',
                operation: 'deleted',
                before: { agentId: agent.id, count: deleted },
            },
        });
        return { deleted };
    });
}

// ─── Write ───────────────────────────────────────────────────────────

const PLAIN_ID = z.string().regex(/^[A-Za-z0-9_:.-]{1,128}$/);

const MemoryItemSchema = z
    .object({
        text: z.string().min(1).max(AGENT_MEMORY_MAX_TEXT * 4),
        category: z.enum(AGENT_MEMORY_CATEGORIES),
        guardVerdict: z.enum(AGENT_MEMORY_GUARD_VERDICTS),
        guardRuleIds: z.array(z.string().min(1).max(64)).max(20).default([]),
        subjectUserId: PLAIN_ID.nullable().default(null),
        supersedesId: PLAIN_ID.nullable().default(null),
    })
    .strict();

const WriteSchema = z
    .object({
        agentId: PLAIN_ID,
        sourceRunId: PLAIN_ID,
        policyCardVersion: z.number().int().min(0),
        profileVersion: z.number().int().min(1).nullable().default(null),
        retentionDays: z.number().int().min(1).max(AGENT_MEMORY_MAX_RETENTION_DAYS),
        items: z.array(MemoryItemSchema).min(1).max(AGENT_MEMORY_MAX_PER_WRITE),
    })
    .strict();

export type WriteExtractedMemoriesInput = z.input<typeof WriteSchema>;

export type WrittenMemoryOutcome =
    | { readonly outcome: 'WRITTEN'; readonly memoryId: string; readonly supersededId: string | null }
    /** The agent already holds this fact, live: nothing written. */
    | { readonly outcome: 'DUPLICATE'; readonly memoryId: string };

export interface WriteExtractedMemoriesResult {
    readonly results: readonly WrittenMemoryOutcome[];
    readonly written: number;
    readonly duplicates: number;
}

/**
 * Write the memories one run of the agent extracted, in one transaction.
 *
 * Every item is sanitised, digested and deduplicated: against the agent's
 * current rows and within the batch. An item naming `supersedesId` replaces that
 * memory (it must be a current memory of the same agent); an item whose fact the
 * agent already holds live is a DUPLICATE and writes nothing, even when it names
 * a memory to supersede, so a repeated fact never retires another. An expired
 * row with the same fact is superseded first, so the fact can be learned again.
 * The agent must be ACTIVE, and the live set may not pass `AGENT_MEMORY_MAX_LIVE`:
 * a full memory refuses the whole write rather than dropping part of it.
 *
 * Each distinct fact is embedded as a passage BEFORE the transaction opens (no
 * transaction is held across a network call), and every row stores the seam's
 * vector and revision. An embedding refusal (no route, the service down, an
 * unusable answer) refuses the whole write, `MEMORY_EMBEDDING_UNAVAILABLE`:
 * a memory nobody can recall is not stored.
 */
export async function writeExtractedMemories(
    ctx: RequestContext,
    rawInput: WriteExtractedMemoriesInput,
    options: { readonly now?: Date; readonly embedder?: MemoryEmbedder } = {},
): Promise<WriteExtractedMemoriesResult> {
    const parsed = WriteSchema.safeParse(rawInput);
    if (!parsed.success) {
        throw new ValidationError('Invalid memory write.', { issues: parsed.error.issues.map((i) => i.path.join('.')) });
    }
    const input = parsed.data;
    assertAgentsOwnRun(ctx, input.agentId);
    const now = options.now ?? new Date();
    const expiresAt = new Date(now.getTime() + input.retentionDays * DAY_MS);

    const prepared = input.items.map((item, index) => {
        const text = sanitizePlainText(item.text).trim();
        if (text.length === 0) {
            throw refuse('MEMORY_TEXT_EMPTY', 'A memory has no text after sanitising.', { index });
        }
        if (text.length > AGENT_MEMORY_MAX_TEXT) {
            throw new ValidationError('A memory is too long.', { reason: 'MEMORY_TEXT_TOO_LONG', index });
        }
        return {
            index,
            text,
            digest: agentMemoryDigest(ctx.tenantId, text),
            category: item.category as AgentMemoryCategory,
            guardVerdict: item.guardVerdict,
            guardRuleIds: [...new Set(item.guardRuleIds)].sort(),
            subjectUserId: item.subjectUserId,
            supersedesId: item.supersedesId,
        };
    });

    // One vector per distinct fact, in first-appearance order, before the
    // transaction. Items with the same digest share a row, so they share a vector.
    // The FIRST spelling of a fact is the one stored, so it is the one embedded.
    const firstText = new Map<string, string>();
    for (const p of prepared) if (!firstText.has(p.digest)) firstText.set(p.digest, p.text);
    const distinct = [...firstText.entries()];
    const embedded = await embedMemoryPassages(
        ctx,
        distinct.map(([, text]) => text),
        { embedder: options.embedder },
    );
    if (!embedded.ok) {
        throw refuse('MEMORY_EMBEDDING_UNAVAILABLE', 'This agent’s memories cannot be embedded now.', {
            embedding: embedded.reason,
            ...(embedded.reason === 'ROUTE_REFUSED' ? { route: embedded.route } : {}),
            ...(embedded.reason === 'EMBED_FAILED' ? { failure: embedded.failure } : {}),
        });
    }
    const vectorOf = new Map(distinct.map(([digest], i) => [digest, encodeMemoryEmbedding(embedded.vectors[i])]));

    return runInTenantContext(ctx, async (db) => {
        const agent = await findAgent(db, ctx, input.agentId);
        if (agent.status !== 'ACTIVE') {
            throw refuse('AGENT_NOT_ACTIVE', 'Only an active agent writes memories.', { status: agent.status });
        }

        const current = await AgentMemoryRepository.findCurrentByDigests(
            db,
            ctx,
            agent.id,
            [...new Set(prepared.map((p) => p.digest))],
        );
        const currentByDigest = new Map(current.map((c) => [c.textDigest, c]));

        // Decide each item before writing anything.
        const results: (WrittenMemoryOutcome | null)[] = [];
        const toStamp = new Set<string>();
        const toInsert: {
            index: number;
            namedSupersedesId: string | null;
            row: Omit<AgentMemoryInsert, 'agentId'>;
        }[] = [];
        const firstInBatch = new Map<string, number>();
        for (const p of prepared) {
            const held = currentByDigest.get(p.digest);
            if (held && held.expiresAt > now && held.id !== p.supersedesId) {
                results[p.index] = { outcome: 'DUPLICATE', memoryId: held.id };
                continue;
            }
            const earlier = firstInBatch.get(p.digest);
            if (earlier !== undefined) {
                results[p.index] = null; // resolved to the earlier item's row below
                continue;
            }
            firstInBatch.set(p.digest, p.index);
            if (held) toStamp.add(held.id); // expired, or the item replaces it
            if (p.supersedesId !== null) toStamp.add(p.supersedesId);
            toInsert.push({
                index: p.index,
                namedSupersedesId: p.supersedesId,
                row: {
                    policyCardVersion: input.policyCardVersion,
                    profileVersion: input.profileVersion,
                    sourceRunId: input.sourceRunId,
                    memoryText: p.text,
                    memoryEmbedding: vectorOf.get(p.digest)!,
                    embeddingRevision: embedded.revision,
                    embeddingDims: embedded.dims,
                    textDigest: p.digest,
                    category: p.category,
                    guardVerdict: p.guardVerdict,
                    guardRuleIds: p.guardRuleIds,
                    subjectUserId: p.subjectUserId,
                    supersedesId: p.supersedesId ?? held?.id ?? null,
                    expiresAt,
                },
            });
        }

        // Every memory an inserting item names must be a current memory of THIS agent.
        const named = [...new Set(toInsert.flatMap((t) => (t.namedSupersedesId ? [t.namedSupersedesId] : [])))];
        const found = await AgentMemoryRepository.findCurrentByIds(db, ctx, agent.id, named);
        if (found.length !== named.length) {
            throw refuse('SUPERSEDED_TARGET_GONE', 'A memory to replace is not a current memory of this agent.');
        }

        // The live set after the write: what is live now, less the live rows this
        // write retires, plus what it adds.
        const expiryOf = new Map<string, Date>([...current, ...found].map((r) => [r.id, r.expiresAt]));
        const liveRetired = [...toStamp].filter((id) => (expiryOf.get(id) ?? now) > now).length;
        const live = await AgentMemoryRepository.countLive(db, ctx, agent.id, now);
        if (live - liveRetired + toInsert.length > AGENT_MEMORY_MAX_LIVE) {
            throw refuse('AGENT_MEMORY_FULL', 'This agent’s memory is full.', { live, max: AGENT_MEMORY_MAX_LIVE });
        }

        const stamped = await AgentMemoryRepository.stampSuperseded(db, ctx, agent.id, [...toStamp], now);
        if (stamped !== toStamp.size) {
            throw refuse('CONCURRENT_CHANGE', 'This agent’s memory changed while it was being written.');
        }

        const writtenByIndex = new Map<number, string>();
        for (const t of toInsert) {
            const created = await AgentMemoryRepository.insert(db, ctx, { agentId: agent.id, ...t.row });
            writtenByIndex.set(t.index, created.id);
            results[t.index] = { outcome: 'WRITTEN', memoryId: created.id, supersededId: t.row.supersedesId };
        }
        for (const p of prepared) {
            if (results[p.index] === null) {
                results[p.index] = { outcome: 'DUPLICATE', memoryId: writtenByIndex.get(firstInBatch.get(p.digest)!)! };
            }
        }

        const final = results as WrittenMemoryOutcome[];
        const written = final.filter((r) => r.outcome === 'WRITTEN') as Extract<WrittenMemoryOutcome, { outcome: 'WRITTEN' }>[];
        // Ids, digests and counts, built here so the audit call names only
        // values: the text reaches no audit row.
        const writtenCount = written.length;
        const duplicateCount = final.length - writtenCount;
        const memoryIds = written.map((w) => w.memoryId);
        const supersededIds = [...toStamp].sort();
        const memoryDigests = [...new Set(toInsert.map((t) => t.row.textDigest))].sort();
        const details = `Agent ${agent.name} remembered ${writtenCount} new fact(s) from a run`;
        await logEvent(db, ctx, {
            action: 'AGENT_MEMORY_WRITTEN',
            entityType: 'RegisteredAgent',
            entityId: agent.id,
            details,
            detailsJson: {
                category: 'data_lifecycle',
                entityName: 'AgentMemory',
                operation: 'created',
                after: {
                    agentId: agent.id,
                    sourceRunId: input.sourceRunId,
                    policyCardVersion: input.policyCardVersion,
                    embeddingRevision: embedded.revision,
                    written: writtenCount,
                    duplicates: duplicateCount,
                    memoryIds,
                    supersededIds,
                    memoryDigests,
                },
            },
        });
        return { results: final, written: writtenCount, duplicates: duplicateCount };
    });
}
