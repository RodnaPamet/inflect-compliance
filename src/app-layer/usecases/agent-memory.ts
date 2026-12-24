/**
 * Agent memory — usecases (agent memory, Step 1; `docs/agent-memory-design.md`).
 *
 * What one registered agent remembers between runs: mem0's shape over an IC
 * store. Who may use each verb is the point of this file:
 *
 *   listAgentMemories,
 *   listAgentsWithMemories a holder of `agent_memory.view` (Step 4: OWNER,
 *                          ADMIN, AI_ADMIN; no API-key scope carries it).
 *   exportAgentMemories    a PERSON holding `agent_memory.view`, never a key, an
 *                          agent or a job: a copy of one agent's memories in
 *                          use, as a CSV file, leaves the product with them.
 *   deleteAgentMemory      a PERSON holding `agent_memory.manage`, never a key,
 *   wipeAgentMemories      an agent or a job: removing what an agent knows is a
 *                          governance act.
 *   previewStartingFacts,
 *   addStartingFacts       a PERSON holding `agent_memory.manage` (D-MEM-12):
 *                          up to 50 facts at a time for one agent, through the
 *                          checks a learned fact passes. The preview stores
 *                          nothing; the confirm runs every check again. No
 *                          editing: an outdated fact is deleted.
 *   writeExtractedMemories ONLY the agent's own run: a context whose `agentId`
 *                          is the agent. No agent writes another's. The platform's post-run
 *                          extraction (Step 6, `tool-runner/remember.ts`) is
 *                          the one caller, with `readRememberNeighbours`; no
 *                          tool the agent calls reaches it. The caller hands
 *                          TEXT only: the write embeds it through the
 *                          deployment's embedding route (Step 3), so a row's
 *                          vector and revision come from the seam, never from
 *                          whoever called.
 *
 *   recallAgentMemories    ONLY the agent's own run, for the agent it runs as
 *                          (`ctx.agentId`), holding `agent_memory.recall`
 *                          (Step 5). Its one caller is the run-bound
 *                          `recall_memory` tool, which applies the version's
 *                          kinds, the workspace's switch and the run's limit.
 *
 * Recall is reached through `recall_memory` (Step 5), the write through remember
 * (Step 6). The list, the index (`listAgentsWithMemories`) and the removals are
 * reached through the Memory page under the register's Views menu (Step 9,
 * `/agents/memory`, and its routes under `/api/t/:slug/admin/agents/…/memories`).
 * Reading one agent's memories writes `AGENT_MEMORIES_READ`, ids and a count
 * only (owner decision 2026-12-21): the text can name people. A downloaded copy
 * writes `AGENT_MEMORIES_EXPORTED` in its place.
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
import { toCsv, UTF8_BOM } from '@/lib/csv/format-csv';
import { workspaceTranslator } from '@/lib/i18n/workspace-text';
import type { Locale } from '@/lib/locale-constants';
import { keyedChangeDigest } from '@/lib/security/encryption';
import { isPersonContext } from '../request-context-kind';
import { AGENT_MEMORY_CATEGORIES, type AgentMemoryCategory } from '@/lib/agentic/memory/categories';
import { parseStoredProfileMemory, type ProfileMemory } from '@/lib/agentic/memory/profile-memory';
import {
    STARTING_FACTS_MAX,
    STARTING_FACT_DEFAULT_DAYS,
    STARTING_FACT_MAX_CHARS,
    type StartingFactPreview,
    type StartingFactsPreview,
    type StartingFactsTarget,
} from '@/lib/agentic/memory/starting-facts';
import { resolvePolicyCardPin } from '@/lib/agentic/policy-card-pin';
import { holdsRunLeaseInTx } from '@/lib/agentic/run-lease';
import { encodeMemoryEmbedding, rankMemories } from '@/lib/agentic/memory/similarity';
import { RECALL_PER_CALL_MAX, RECALL_QUERY_MAX_CHARS } from '@/lib/agentic/memory/recall-tool-shape';
import { resolveGuardMode } from '../ai/guard';
import {
    embedMemoryPassages,
    embedMemoryQueries,
    embedMemoryQuery,
    memoryEmbeddingRevisionNow,
    type MemoryEmbedder,
} from '../services/agent-memory-embedding';
import { screenMemoryFacts, type ScreenedMemoryFact } from '../services/agent-memory-fact-checks';
import {
    AGENT_MEMORY_LIST_MAX,
    AGENT_MEMORY_MAX_LIVE,
    AgentMemoryRepository,
    type AgentMemoryInsert,
    type AgentMemoryListRow,
} from '../repositories/AgentMemoryRepository';

export { AGENT_MEMORY_MAX_LIVE, AGENT_MEMORY_LIST_MAX };

/** The most memories one write may carry: a bound above the facts one run extracts (`REMEMBER_MAX_FACTS`). */
export const AGENT_MEMORY_MAX_PER_WRITE = 50;
/** The longest memory text, after sanitising. A memory is a fact, not a document. */
export const AGENT_MEMORY_MAX_TEXT = 1000;
/** The longest retention a write may name, in days: the longest of `PROFILE_MEMORY_RETENTION_DAYS`. */
export const AGENT_MEMORY_MAX_RETENTION_DAYS = 365;

const DAY_MS = 24 * 60 * 60 * 1000;

/** The digest's domain. A new use of `keyedChangeDigest` takes its own. */
const DIGEST_DOMAIN = 'agent-memory';

// ─── Refusals ────────────────────────────────────────────────────────

export type AgentMemoryRefusal =
    | 'NOT_MEMORY_READER'
    | 'NOT_A_PERSON'
    | 'NOT_MEMORY_MANAGER'
    | 'NOT_THE_AGENTS_OWN_RUN'
    | 'AGENT_NOT_FOUND'
    | 'AGENT_NOT_ACTIVE'
    | 'MEMORY_NOT_FOUND'
    | 'MEMORY_TEXT_EMPTY'
    | 'AGENT_MEMORY_FULL'
    | 'RUN_LEASE_LOST'
    | 'RUN_ALREADY_REMEMBERED'
    | 'MEMORY_EMBEDDING_UNAVAILABLE'
    | 'CONCURRENT_CHANGE'
    // Recall (Step 5).
    | 'NOT_AN_AGENT_RUN'
    | 'NOT_MEMORY_RECALLER'
    | 'RECALL_QUERY_EMPTY'
    // Starting facts (D-MEM-12).
    | 'AGENT_RETIRED'
    | 'NO_MEMORY_VERSION'
    | 'MEMORY_KIND_NOT_USED'
    | 'WORKSPACE_MEMORY_OFF'
    | 'GUARD_AUDIT_MODE'
    // The download.
    | 'NOTHING_TO_EXPORT'
    | 'EXPORT_TOO_LARGE';

function refuse(reason: AgentMemoryRefusal, message: string, extra: Record<string, unknown> = {}): AppError {
    const details = { reason, ...extra };
    switch (reason) {
        case 'NOT_MEMORY_READER':
        case 'NOT_A_PERSON':
        case 'NOT_MEMORY_MANAGER':
        case 'NOT_THE_AGENTS_OWN_RUN':
        case 'NOT_AN_AGENT_RUN':
        case 'NOT_MEMORY_RECALLER':
            return new ForbiddenError(message, details);
        case 'AGENT_NOT_FOUND':
        case 'MEMORY_NOT_FOUND':
            return new NotFoundError(message, details);
        case 'MEMORY_TEXT_EMPTY':
        case 'RECALL_QUERY_EMPTY':
            return new ValidationError(message, details);
        default:
            return new ConflictError(message, details);
    }
}

// ─── Authority ───────────────────────────────────────────────────────

/** `agent_memory.view` (Step 4). A coarse tier or the inventory key is not enough. */
function assertMayReadMemories(ctx: RequestContext): void {
    if (ctx.appPermissions?.agent_memory?.view !== true) {
        throw refuse('NOT_MEMORY_READER', 'You may not read agents’ memories.');
    }
}

/** A reader who is a person: a file taken out of the product has somebody who took it. */
function assertMayExportMemories(ctx: RequestContext): void {
    if (!isPersonContext(ctx)) {
        throw refuse('NOT_A_PERSON', 'Only a person may download what an agent remembers.');
    }
    assertMayReadMemories(ctx);
}

/** A person holding `agent_memory.manage` itself: a coarse admin tier is not enough. */
function assertMayAddMemories(ctx: RequestContext): void {
    if (!isPersonContext(ctx)) {
        throw refuse('NOT_A_PERSON', 'Only a person may tell an agent what to remember.');
    }
    if (ctx.appPermissions?.agent_memory?.manage !== true) {
        throw refuse('NOT_MEMORY_MANAGER', 'Adding to an agent’s memories needs the agent memory permission.');
    }
}

/** The same authority, for taking memories away. */
function assertMayRemoveMemories(ctx: RequestContext): void {
    if (!isPersonContext(ctx)) {
        throw refuse('NOT_A_PERSON', 'Only a person may remove what an agent remembers.');
    }
    if (ctx.appPermissions?.agent_memory?.manage !== true) {
        throw refuse('NOT_MEMORY_MANAGER', 'Removing an agent’s memories needs the agent memory permission.');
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
    readonly policyCardVersion: number;
    readonly profileVersion: number | null;
    readonly sourceRunId: string | null;
    /** Who added it (D-MEM-12), or null for a fact the agent's own run learned. */
    readonly addedByUserId: string | null;
    /** That person's display name, by the subject's rule below. */
    readonly addedByName: string | null;
    readonly addedByIsMember: boolean;
    readonly subjectUserId: string | null;
    /** The person's display name while they are a member here and have one; null otherwise (Step 9). */
    readonly subjectName: string | null;
    /** Whether that person is a member here, so one with no name does not read as gone. */
    readonly subjectIsMember: boolean;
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
        const agent = await findAgent(db, ctx, agentId);
        const includeHistory = options.includeHistory === true;
        const read = await AgentMemoryRepository.listForAgent(db, ctx, agentId, {
            now,
            includeHistory,
            limit: options.limit ?? AGENT_MEMORY_LIST_MAX,
        });
        const { rows, truncated } = read;
        const names = await readMemberNames(db, ctx, rows.flatMap((r) => [r.subjectUserId, r.addedByUserId]));
        // The read is audited (owner decision 2026-12-21): the agent and how
        // many were shown, never the text, which can name people.
        await logEvent(db, ctx, {
            action: 'AGENT_MEMORIES_READ',
            entityType: 'RegisteredAgent',
            entityId: agent.id,
            details: `Read the memories of agent ${agent.name} (${rows.length})`,
            detailsJson: {
                category: 'access',
                entityName: 'AgentMemory',
                operation: 'read',
                agentId: agent.id,
                count: rows.length,
                // Members, not bare locals: the prompt-logging rule names the
                // field a member reads, and an opaque identifier is a hole.
                includeHistory: options.includeHistory === true,
                truncated: read.truncated,
            },
        });
        return {
            truncated,
            memories: rows.map((r) => memoryViewOf(r, names, now)),
        };
    });
}

/** One stored memory as a person reads it, on the page and in the downloaded file alike. */
function memoryViewOf(r: AgentMemoryListRow, names: ReadonlyMap<string, string | null>, now: Date): AgentMemoryView {
    return {
        id: r.id,
        text: r.memoryText,
        category: r.category,
        provenance: r.provenance,
        policyCardVersion: r.policyCardVersion,
        profileVersion: r.profileVersion,
        sourceRunId: r.sourceRunId,
        addedByUserId: r.addedByUserId,
        addedByName: r.addedByUserId !== null ? names.get(r.addedByUserId) ?? null : null,
        addedByIsMember: r.addedByUserId !== null && names.has(r.addedByUserId),
        subjectUserId: r.subjectUserId,
        subjectName: r.subjectUserId !== null ? names.get(r.subjectUserId) ?? null : null,
        subjectIsMember: r.subjectUserId !== null && names.has(r.subjectUserId),
        supersedesId: r.supersedesId,
        supersededAt: r.supersededAt,
        expiresAt: r.expiresAt,
        createdAt: r.createdAt,
        state: r.supersededAt !== null ? 'SUPERSEDED' : r.expiresAt <= now ? 'EXPIRED' : 'LIVE',
    };
}

/** What `exportAgentMemories` words its file with: the Memory page's own texts. */
const EXPORT_NAMESPACE = 'agents';

/**
 * One agent's memories in use as a CSV file, newest first, in the exporter's
 * language. Never part of them: an agent with none in use, or more than one
 * read holds, is refused.
 *
 * The file is a copy outside the product, which no expiry, deletion or erasure
 * here reaches, so a person takes it and the audit row names them and the count.
 * It carries what the page shows and no user id; `toCsv` keeps a memory from
 * running as a spreadsheet formula.
 */
export async function exportAgentMemories(
    ctx: RequestContext,
    agentId: string,
    options: { readonly locale: Locale; readonly now?: Date },
): Promise<{ filename: string; csv: string }> {
    assertMayExportMemories(ctx);
    const now = options.now ?? new Date();
    const t = await workspaceTranslator(options.locale, EXPORT_NAMESPACE);
    const views = await runInTenantContext(ctx, async (db) => {
        const agent = await findAgent(db, ctx, agentId);
        const { rows, truncated } = await AgentMemoryRepository.listForAgent(db, ctx, agentId, {
            now,
            includeHistory: false,
            limit: AGENT_MEMORY_LIST_MAX,
        });
        if (rows.length === 0) {
            throw refuse('NOTHING_TO_EXPORT', 'This agent holds no memory in use, so there is nothing to download.');
        }
        if (truncated) {
            throw refuse('EXPORT_TOO_LARGE', 'This agent holds more memories than one file can carry.');
        }
        const names = await readMemberNames(db, ctx, rows.flatMap((r) => [r.subjectUserId, r.addedByUserId]));
        await logEvent(db, ctx, {
            action: 'AGENT_MEMORIES_EXPORTED',
            entityType: 'RegisteredAgent',
            entityId: agent.id,
            details: `Downloaded the memories of agent ${agent.name} (${rows.length})`,
            detailsJson: {
                category: 'data_lifecycle',
                entityName: 'AgentMemory',
                operation: 'exported',
                agentId: agent.id,
                count: rows.length,
            },
        });
        return rows.map((r) => memoryViewOf(r, names, now));
    });

    const day = (at: Date) => at.toISOString().slice(0, 10);
    const person = (id: string | null, name: string | null, isMember: boolean) =>
        id === null ? '' : (name ?? t(isMember ? 'memory.sheet.unnamedMember' : 'memory.sheet.formerMember'));
    const kind = (category: string) =>
        (AGENT_MEMORY_CATEGORIES as readonly string[]).includes(category) ? t(`behaviour.memory.category.${category}`) : category;
    const csv = toCsv([
        [
            t('memory.export.fact'),
            t('memory.export.kind'),
            t('memory.sheet.remembered'),
            t('memory.sheet.expires'),
            t('memory.sheet.about'),
            t('memory.sheet.addedBy'),
            t('memory.export.sourceRun'),
        ],
        ...views.map((m) => [
            m.text,
            kind(m.category),
            day(m.createdAt),
            day(m.expiresAt),
            person(m.subjectUserId, m.subjectName, m.subjectIsMember),
            person(m.addedByUserId, m.addedByName, m.addedByIsMember),
            m.sourceRunId ?? '',
        ]),
    ]);
    // In every language: Excel misreads a Bulgarian fact without the mark, whatever language the headings are in.
    return { filename: `agent-memory-${day(now)}.csv`, csv: UTF8_BOM + csv };
}

/**
 * The display names of the people some memories name, or were added by, read in
 * one query, for the ones who are members of this workspace now. A former member reads as
 * absent and a member with no name as null: the page says which rather than
 * showing a bare id.
 */
async function readMemberNames(
    db: PrismaTx,
    ctx: RequestContext,
    userIds: readonly (string | null)[],
): Promise<Map<string, string | null>> {
    const ids = [...new Set(userIds.filter((id): id is string => id !== null && id !== ''))];
    if (ids.length === 0) return new Map();
    const members = await db.tenantMembership.findMany({
        where: { tenantId: ctx.tenantId, userId: { in: ids } },
        select: { userId: true, user: { select: { name: true } } },
        take: ids.length,
    });
    return new Map(members.map((m) => [m.userId, m.user?.name?.trim() || null]));
}

export interface AgentWithMemories {
    readonly agentId: string;
    readonly name: string;
    readonly status: string;
    /** Every memory the agent holds, replaced and expired ones included. */
    readonly total: number;
    /** The ones recall returns now. */
    readonly live: number;
    /** When its newest memory was written, learned or added. */
    readonly lastRememberedAt: Date | null;
}

/**
 * The agents of this workspace that hold memories, with how many and when they
 * last remembered (Step 9, the Memory page's index). Counts only: no memory
 * text is read, so nothing is audited here; opening one agent's memories is.
 * A retired agent is listed while it still holds memories.
 */
export async function listAgentsWithMemories(
    ctx: RequestContext,
    options: { readonly now?: Date } = {},
): Promise<{ agents: AgentWithMemories[]; truncated: boolean }> {
    assertMayReadMemories(ctx);
    const now = options.now ?? new Date();
    return runInTenantContext(ctx, async (db) => {
        const counts = await AgentMemoryRepository.countByAgent(db, ctx, now);
        if (counts.rows.length === 0) return { agents: [], truncated: counts.truncated };
        const agents = await db.registeredAgent.findMany({
            where: { tenantId: ctx.tenantId, id: { in: counts.rows.map((r) => r.agentId) }, deletedAt: null },
            select: { id: true, name: true, status: true },
            take: counts.rows.length,
        });
        const byId = new Map(agents.map((a) => [a.id, a]));
        const out: AgentWithMemories[] = [];
        for (const row of counts.rows) {
            const agent = byId.get(row.agentId);
            // An agent row this workspace no longer holds (or soft-deleted) is not
            // listed: `listAgentMemories` could not open it either.
            if (!agent) continue;
            out.push({ ...row, name: agent.name, status: agent.status });
        }
        out.sort((a, b) => (b.lastRememberedAt?.getTime() ?? 0) - (a.lastRememberedAt?.getTime() ?? 0) || a.name.localeCompare(b.name));
        return { agents: out, truncated: counts.truncated };
    });
}

// ─── Recall (Step 5) ─────────────────────────────────────────────────

/** The most memories one recall may ask for: the per-call limit of `recall_memory`. */
export const AGENT_MEMORY_RECALL_MAX = RECALL_PER_CALL_MAX;
/** The longest recall query, after sanitising. */
export const AGENT_MEMORY_RECALL_QUERY_MAX = RECALL_QUERY_MAX_CHARS;

export interface RecalledMemory {
    readonly id: string;
    readonly text: string;
    readonly category: string;
    /** When the agent learned it. */
    readonly rememberedAt: Date;
    /** Cosine similarity to the query, rounded to three places. */
    readonly score: number;
}

export interface RecallAgentMemoriesResult {
    /** Most relevant first. */
    readonly memories: readonly RecalledMemory[];
    /** Live memories of the asked kinds that were scored. */
    readonly considered: number;
    /** Memories embedded by another model: not comparable with the query, left out. */
    readonly otherRevision: number;
    /** Memories whose stored vector would not read: left out, and counted. */
    readonly unreadable: number;
    /** The agent holds more live memories than one recall reads. */
    readonly truncated: boolean;
}

/**
 * Recall the memories of the agent this run runs as, most relevant to the
 * query first.
 *
 * The agent is the context's (`ctx.agentId`), never an argument, so a run
 * recalls its own agent's memories and no other's. The caller holds
 * `agent_memory.recall` (every product role does; an API key through
 * `agent_memory:read` or a wildcard). The agent must be ACTIVE. Only the asked
 * kinds are read: a version recalls the kinds it names. The query is embedded
 * through the same seam as a write, after the read transaction closes; an
 * embedding refusal recalls nothing (`MEMORY_EMBEDDING_UNAVAILABLE`), and only
 * memories of the query's revision are scored.
 *
 * Reads only: nothing is written and nothing is audited here. The tool's call
 * is audited by the funnel (`MCP_TOOL_INVOKED`), and the memory ids it returned
 * are on the run's ledger.
 */
export async function recallAgentMemories(
    ctx: RequestContext,
    input: { readonly query: string; readonly limit: number; readonly categories: readonly AgentMemoryCategory[] },
    options: { readonly now?: Date; readonly embedder?: MemoryEmbedder } = {},
): Promise<RecallAgentMemoriesResult> {
    const agentId = ctx.agentId;
    if (agentId === undefined || agentId === null || agentId === '') {
        throw refuse('NOT_AN_AGENT_RUN', 'Only an agent’s own run recalls its memories.');
    }
    if (ctx.appPermissions?.agent_memory?.recall !== true) {
        throw refuse('NOT_MEMORY_RECALLER', 'You may not recall an agent’s memories.');
    }
    const query = sanitizePlainText(input.query).trim().slice(0, AGENT_MEMORY_RECALL_QUERY_MAX);
    if (query === '') throw refuse('RECALL_QUERY_EMPTY', 'A recall names what to remember.');
    if (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > AGENT_MEMORY_RECALL_MAX) {
        throw new ValidationError('A recall returns between 1 and 10 memories.');
    }
    const empty: RecallAgentMemoriesResult = { memories: [], considered: 0, otherRevision: 0, unreadable: 0, truncated: false };
    if (input.categories.length === 0) return empty;

    const now = options.now ?? new Date();
    const read = await runInTenantContext(ctx, async (db) => {
        const agent = await findAgent(db, ctx, agentId);
        if (agent.status !== 'ACTIVE') throw refuse('AGENT_NOT_ACTIVE', 'Only an active agent recalls its memories.');
        return AgentMemoryRepository.listLiveForRecall(db, ctx, agentId, now, input.categories);
    });
    if (read.rows.length === 0) return { ...empty, truncated: read.truncated };

    // Outside the transaction: no transaction is held across a network call.
    const embedded = await embedMemoryQuery(ctx, query, options.embedder ? { embedder: options.embedder } : {});
    if (!embedded.ok) {
        throw refuse('MEMORY_EMBEDDING_UNAVAILABLE', 'The agent’s memories cannot be recalled now: the embedding service is unavailable.', {
            embedding: embedded.reason,
        });
    }
    const ranked = rankMemories(embedded.vectors[0], embedded.revision, read.rows, input.limit);
    const byId = new Map(read.rows.map((r) => [r.id, r]));
    const memories: RecalledMemory[] = [];
    for (const hit of ranked.ranked) {
        const row = byId.get(hit.id);
        if (!row) continue;
        memories.push({
            id: row.id,
            text: row.memoryText,
            category: row.category,
            rememberedAt: row.createdAt,
            score: Math.round(hit.score * 1000) / 1000,
        });
    }
    return {
        memories,
        considered: read.rows.length - ranked.otherRevision - ranked.unreadable,
        otherRevision: ranked.otherRevision,
        unreadable: ranked.unreadable,
        truncated: read.truncated,
    };
}

// ─── Remember's neighbours (Step 6) ──────────────────────────────────

/** One memory a new fact resembles, as remember's decision call is shown it. */
export interface RememberNeighbour {
    readonly id: string;
    readonly text: string;
    readonly category: string;
    readonly score: number;
}

export type RememberNeighboursResult =
    | {
          readonly ok: true;
          /** Per fact, in the facts' order: its neighbours, most similar first. */
          readonly neighbours: readonly (readonly RememberNeighbour[])[];
      }
    | { readonly ok: false; readonly reason: 'MEMORY_EMBEDDING_UNAVAILABLE' };

/**
 * For each new fact, the agent's live memories of the version's kinds that it
 * resembles: at most `perFact`, scoring at least `floor`, of the facts'
 * embedding revision (Step 6). The agent is the context's, ACTIVE, and the
 * caller is the agent's own run (`assertAgentsOwnRun`, as for a write). Reads
 * only; the facts are embedded as queries after the read transaction closes.
 */
export async function readRememberNeighbours(
    ctx: RequestContext,
    input: {
        readonly facts: readonly string[];
        readonly categories: readonly AgentMemoryCategory[];
        readonly perFact: number;
        readonly floor: number;
    },
    options: { readonly now?: Date; readonly embedder?: MemoryEmbedder } = {},
): Promise<RememberNeighboursResult> {
    const agentId = ctx.agentId;
    if (agentId === undefined || agentId === null || agentId === '') {
        throw refuse('NOT_AN_AGENT_RUN', 'Only an agent’s own run recalls its memories.');
    }
    assertAgentsOwnRun(ctx, agentId);
    const none = (): RememberNeighboursResult => ({ ok: true, neighbours: input.facts.map(() => []) });
    if (input.facts.length === 0 || input.categories.length === 0) return none();

    const now = options.now ?? new Date();
    const read = await runInTenantContext(ctx, async (db) => {
        const agent = await findAgent(db, ctx, agentId);
        if (agent.status !== 'ACTIVE') throw refuse('AGENT_NOT_ACTIVE', 'Only an active agent writes memories.');
        return AgentMemoryRepository.listLiveForRecall(db, ctx, agentId, now, input.categories);
    });
    if (read.rows.length === 0) return none();

    const embedded = await embedMemoryQueries(ctx, input.facts, options.embedder ? { embedder: options.embedder } : {});
    if (!embedded.ok) return { ok: false, reason: 'MEMORY_EMBEDDING_UNAVAILABLE' };
    const byId = new Map(read.rows.map((r) => [r.id, r]));
    const neighbours = embedded.vectors.map((vector) =>
        rankMemories(vector, embedded.revision, read.rows, input.perFact)
            .ranked.filter((hit) => hit.score >= input.floor)
            .flatMap((hit) => {
                const row = byId.get(hit.id);
                return row
                    ? [{ id: row.id, text: row.memoryText, category: row.category, score: Math.round(hit.score * 1000) / 1000 }]
                    : [];
            }),
    );
    return { ok: true, neighbours };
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
        // A caller may state the one verdict a stored fact has, and no other.
        guardVerdict: z.literal('CLEAN').optional(),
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
    /** In the items' order, without the ones left out. */
    readonly results: readonly WrittenMemoryOutcome[];
    readonly written: number;
    readonly duplicates: number;
    /** Items not written because the agent already holds `AGENT_MEMORY_MAX_LIVE` live memories. */
    readonly leftOutFull: number;
}

/**
 * Write the memories one run of the agent extracted, in one transaction.
 *
 * Every item is sanitised, digested and deduplicated: against the agent's
 * current rows and within the batch. An item naming `supersedesId` replaces that
 * memory; when it is no longer a current memory of the same agent, the item is a
 * plain addition. An item whose fact the agent already holds live is a DUPLICATE
 * and writes nothing, even when it names a memory to supersede, so a repeated
 * fact never retires another. A row recall cannot return for the same fact
 * (expired, or embedded by another model) is superseded first, so the fact can
 * be learned again.
 *
 * The agent must be ACTIVE. Writers of one agent take turns (`lockAgent`), so
 * the live set never passes `AGENT_MEMORY_MAX_LIVE`: at the limit an item that
 * replaces a live memory is written, a further one is left out and counted, and
 * the write is refused (`AGENT_MEMORY_FULL`) only when nothing could be written.
 * A run writes once (`RUN_ALREADY_REMEMBERED`), and only while the worker that
 * calls still holds it (`RUN_LEASE_LOST`).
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
    return storeMemories(
        ctx,
        { ...input, addedByUserId: null },
        {
            // Inside the write's transaction, once this agent's writers have taken turns.
            admit: async (db) => {
                if (!(await holdsRunLeaseInTx(db, ctx, input.sourceRunId))) {
                    throw refuse('RUN_LEASE_LOST', 'Another worker holds this run, so it remembers nothing here.');
                }
                const agent = await findAgent(db, ctx, input.agentId);
                if (agent.status !== 'ACTIVE') {
                    throw refuse('AGENT_NOT_ACTIVE', 'Only an active agent writes memories.', { status: agent.status });
                }
                if (await AgentMemoryRepository.holdsRowFromRun(db, ctx, agent.id, input.sourceRunId)) {
                    throw refuse('RUN_ALREADY_REMEMBERED', 'This run has already written its memories.');
                }
                return agent;
            },
            holds: () => true,
            allOrNothing: false,
        },
        options,
    );
}

/** What one write stores, whoever makes it. Exactly one of the run and the person is named. */
interface MemoryWrite {
    readonly agentId: string;
    readonly sourceRunId: string | null;
    readonly addedByUserId: string | null;
    readonly policyCardVersion: number;
    readonly profileVersion: number | null;
    readonly retentionDays: number;
    readonly items: readonly {
        readonly text: string;
        readonly category: AgentMemoryCategory;
        readonly subjectUserId: string | null;
        readonly supersedesId: string | null;
    }[];
}

type HeldMemory = Awaited<ReturnType<typeof AgentMemoryRepository.findCurrentByDigests>>[number];

interface MemoryWriteTerms {
    /** The caller's own conditions, asked in the write's transaction after the agent's lock. */
    readonly admit: (db: PrismaTx) => Promise<{ readonly id: string; readonly name: string }>;
    /** Whether a row recall can still return for the same fact makes the item a repeat. If not, the item takes its place. */
    readonly holds: (row: HeldMemory) => boolean;
    /** Refuse the write when any new fact would not fit, instead of leaving it out. */
    readonly allOrNothing: boolean;
}

/**
 * The write itself, for both callers above: sanitise, digest, embed, dedupe,
 * hold the limit, insert, audit. It decides nothing about who may write;
 * `terms.admit` does.
 */
async function storeMemories(
    ctx: RequestContext,
    input: MemoryWrite,
    terms: MemoryWriteTerms,
    options: { readonly now?: Date; readonly embedder?: MemoryEmbedder },
): Promise<WriteExtractedMemoriesResult> {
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
            category: item.category,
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
        throw refuse('MEMORY_EMBEDDING_UNAVAILABLE', 'Memory search is not available now, so nothing can be added to this agent’s memory. Ask whoever runs your Inflect installation.', {
            embedding: embedded.reason,
            ...(embedded.reason === 'ROUTE_REFUSED' ? { route: embedded.route } : {}),
            ...(embedded.reason === 'EMBED_FAILED' ? { failure: embedded.failure } : {}),
        });
    }
    const vectorOf = new Map(distinct.map(([digest], i) => [digest, encodeMemoryEmbedding(embedded.vectors[i])]));

    return runInTenantContext(ctx, async (db) => {
        await AgentMemoryRepository.lockAgent(db, ctx, input.agentId);
        const agent = await terms.admit(db);

        const current = await AgentMemoryRepository.findCurrentByDigests(
            db,
            ctx,
            agent.id,
            [...new Set(prepared.map((p) => p.digest))],
        );
        const currentByDigest = new Map(current.map((c) => [c.textDigest, c]));
        // Only a current memory of THIS agent can be replaced.
        const found = await AgentMemoryRepository.findCurrentByIds(
            db,
            ctx,
            agent.id,
            [...new Set(prepared.flatMap((p) => (p.supersedesId !== null ? [p.supersedesId] : [])))],
        );
        const replaceable = new Set(found.map((f) => f.id));

        // Decide each item before writing anything.
        const results: (WrittenMemoryOutcome | null)[] = prepared.map(() => null);
        const candidates: {
            index: number;
            /** The current rows this item retires. */
            stamps: string[];
            row: Omit<AgentMemoryInsert, 'agentId'>;
        }[] = [];
        const inBatch = new Set<string>();
        for (const p of prepared) {
            const held = currentByDigest.get(p.digest);
            const supersedesId = p.supersedesId !== null && replaceable.has(p.supersedesId) ? p.supersedesId : null;
            // A row of another embedding revision is one recall never returns.
            const recallable =
                held !== undefined && held.expiresAt > now && held.embeddingRevision === embedded.revision && terms.holds(held);
            if (held && recallable && held.id !== supersedesId) {
                results[p.index] = { outcome: 'DUPLICATE', memoryId: held.id };
                continue;
            }
            if (inBatch.has(p.digest)) continue; // resolved to the earlier item's row below
            inBatch.add(p.digest);
            candidates.push({
                index: p.index,
                stamps: [...new Set([held?.id, supersedesId].filter((id): id is string => typeof id === 'string'))],
                row: {
                    policyCardVersion: input.policyCardVersion,
                    profileVersion: input.profileVersion,
                    sourceRunId: input.sourceRunId,
                    addedByUserId: input.addedByUserId,
                    memoryText: p.text,
                    memoryEmbedding: vectorOf.get(p.digest)!,
                    embeddingRevision: embedded.revision,
                    embeddingDims: embedded.dims,
                    textDigest: p.digest,
                    category: p.category,
                    subjectUserId: p.subjectUserId,
                    supersedesId: supersedesId ?? held?.id ?? null,
                    expiresAt,
                },
            });
        }

        // The live set after the write may not pass the limit. An item that
        // retires a live row no earlier item retires adds nothing to it; any
        // other takes a free place, in order, or is left out.
        const expiryOf = new Map<string, Date>([...current, ...found].map((r) => [r.id, r.expiresAt]));
        const liveRetired = new Set<string>();
        const replaces = new Set<number>();
        for (const c of candidates) {
            for (const id of c.stamps) {
                if ((expiryOf.get(id) ?? now) <= now || liveRetired.has(id)) continue;
                liveRetired.add(id);
                replaces.add(c.index);
            }
        }
        const live = await AgentMemoryRepository.countLive(db, ctx, agent.id, now);
        let free = AGENT_MEMORY_MAX_LIVE - live + liveRetired.size - replaces.size;
        const toInsert = candidates.filter((c) => {
            if (replaces.has(c.index)) return true;
            free -= 1;
            return free >= 0;
        });
        const refusedByLimit = terms.allOrNothing ? toInsert.length < candidates.length : toInsert.length === 0 && candidates.length > 0;
        if (refusedByLimit) {
            throw refuse('AGENT_MEMORY_FULL', 'This agent’s memory is full.', { live, max: AGENT_MEMORY_MAX_LIVE });
        }

        const toStamp = new Set(toInsert.flatMap((t) => t.stamps));
        const stamped = await AgentMemoryRepository.stampSuperseded(db, ctx, agent.id, [...toStamp], now);
        if (stamped !== toStamp.size) {
            // A person's delete takes no turn, so it can land in between.
            throw refuse('CONCURRENT_CHANGE', 'This agent’s memory changed while it was being written.');
        }

        const writtenByDigest = new Map<string, string>();
        for (const t of toInsert) {
            const created = await AgentMemoryRepository.insert(db, ctx, { agentId: agent.id, ...t.row });
            writtenByDigest.set(t.row.textDigest, created.id);
            results[t.index] = { outcome: 'WRITTEN', memoryId: created.id, supersededId: t.row.supersedesId };
        }
        // A repeat within the batch resolves to the row its fact got, if it got one.
        for (const p of prepared) {
            const memoryId = writtenByDigest.get(p.digest);
            if (results[p.index] === null && memoryId !== undefined) {
                results[p.index] = { outcome: 'DUPLICATE', memoryId };
            }
        }

        const final = results.filter((r): r is WrittenMemoryOutcome => r !== null);
        const counts = { leftOutFull: prepared.length - final.length };
        const written = final.filter((r) => r.outcome === 'WRITTEN');
        // Ids, digests and counts, built here so the audit call names only
        // values: the text reaches no audit row.
        const writtenCount = written.length;
        const duplicateCount = final.length - writtenCount;
        const memoryIds = written.map((w) => w.memoryId);
        const supersededIds = [...toStamp].sort();
        const memoryDigests = [...new Set(toInsert.map((t) => t.row.textDigest))].sort();
        const byPerson = input.addedByUserId !== null;
        const details = byPerson
            ? `Gave agent ${agent.name} ${writtenCount} starting fact(s)`
            : `Agent ${agent.name} remembered ${writtenCount} new fact(s) from a run`;
        await logEvent(db, ctx, {
            // Its own action, so what a person added and what a run learned are told apart.
            action: byPerson ? 'AGENT_STARTING_FACTS_ADDED' : 'AGENT_MEMORY_WRITTEN',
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
                    leftOutFull: counts.leftOutFull,
                    memoryIds,
                    supersededIds,
                    memoryDigests,
                },
            },
        });
        return { results: final, written: writtenCount, duplicates: duplicateCount, ...counts };
    });
}

// ─── Starting facts (D-MEM-12) ───────────────────────────────────────

const StartingFactSchema = z.object({ text: z.string().max(STARTING_FACT_MAX_CHARS * 4) }).strict();

export const PreviewStartingFactsSchema = z
    .object({
        category: z.enum(AGENT_MEMORY_CATEGORIES),
        facts: z.array(StartingFactSchema).min(1).max(STARTING_FACTS_MAX),
    })
    .strict();

export const AddStartingFactsSchema = PreviewStartingFactsSchema.extend({
    /** The approved version the preview was read against. */
    profileVersion: z.number().int().min(1),
    /** The person's word that no fact is about somebody it does not name by address. */
    peopleConfirmed: z.literal(true),
}).strict();

export type PreviewStartingFactsInput = z.input<typeof PreviewStartingFactsSchema>;
export type AddStartingFactsInput = z.input<typeof AddStartingFactsSchema>;

export type AddStartingFactsResult =
    | {
          readonly status: 'ADDED';
          readonly added: number;
          /** Facts of the list the agent already holds: nothing written for them. */
          readonly alreadyHeld: number;
          readonly expiresAt: string;
      }
    /** Something moved since the preview. Nothing was written; the preview is the new one. */
    | { readonly status: 'CHANGED'; readonly preview: StartingFactsPreview };

interface StartingFactsTerms {
    readonly agent: { readonly id: string; readonly name: string; readonly status: string };
    readonly profileVersion: number;
    readonly memory: ProfileMemory;
    readonly retentionDays: number;
}

/** How long a fact added now is kept: the version's own retention, or a year when it only recalls. */
function startingFactRetention(memory: ProfileMemory): number {
    return memory.retentionDays ?? STARTING_FACT_DEFAULT_DAYS;
}

/**
 * Whether facts may be added to this agent, and under which terms. The agent
 * may be a draft or suspended, never retired; its approved version in force
 * must recall memories, or the facts would reach no run; the workspace's switch
 * is on; and the guard blocks, because in audit mode a flagged fact reads as
 * clean.
 */
async function readStartingFactsTerms(db: PrismaTx, ctx: RequestContext, agentId: string): Promise<StartingFactsTerms> {
    const agent = await findAgent(db, ctx, agentId);
    if (agent.status === 'RETIRED') {
        throw refuse('AGENT_RETIRED', 'This agent is retired, so it learns nothing more.');
    }
    const settings = await db.tenantSecuritySettings.findUnique({
        where: { tenantId: ctx.tenantId },
        select: { agentMemoryEnabled: true, aiGuardMode: true },
    });
    if (settings?.agentMemoryEnabled !== true) {
        throw refuse('WORKSPACE_MEMORY_OFF', 'Agent memory is off for this workspace. An owner turns it on under Admin, AI features.');
    }
    if (resolveGuardMode(settings) === 'audit') {
        throw refuse('GUARD_AUDIT_MODE', 'The AI guard only observes in this workspace, so a harmful fact would not be stopped. An administrator sets it to block first.');
    }
    const profile = await db.agentProfile.findFirst({
        where: { tenantId: ctx.tenantId, agentId },
        select: { id: true, currentApprovedVersion: true },
    });
    const version =
        profile?.currentApprovedVersion == null
            ? null
            : await db.agentProfileVersion.findFirst({
                  where: { tenantId: ctx.tenantId, profileId: profile.id, version: profile.currentApprovedVersion, status: 'APPROVED' },
                  select: { version: true, memoryMode: true, memoryRetentionDays: true, memoryCategories: true },
              });
    const memory = version ? parseStoredProfileMemory(version) : null;
    if (!version || !memory || memory.mode === 'OFF') {
        throw refuse('NO_MEMORY_VERSION', 'This agent has no approved behaviour that uses memory, so no run would read these facts.');
    }
    return { agent, profileVersion: version.version, memory, retentionDays: startingFactRetention(memory) };
}

/**
 * Whether the agent already holds a fact as a person would add it: added by a
 * person, and of a kind the version recalls. A copy a run learned keeps the
 * run's own expiry and a later run may replace it, so the person's fact takes
 * its place.
 */
function heldAsAdded(memory: ProfileMemory): (row: HeldMemory) => boolean {
    return (row) => row.addedByUserId !== null && (memory.categories as readonly string[]).includes(row.category);
}

/** Every check, for the preview and again for the confirm. Reads only. */
async function checkStartingFacts(
    ctx: RequestContext,
    agentId: string,
    input: z.output<typeof PreviewStartingFactsSchema>,
    options: { readonly now?: Date; readonly embedder?: MemoryEmbedder },
): Promise<{ preview: StartingFactsPreview; accepted: Extract<ScreenedMemoryFact, { ok: true }>[]; alreadyHeld: number; memory: ProfileMemory }> {
    const now = options.now ?? new Date();
    const terms = await runInTenantContext(ctx, (db) => readStartingFactsTerms(db, ctx, agentId));
    if (!terms.memory.categories.includes(input.category)) {
        throw refuse('MEMORY_KIND_NOT_USED', 'This agent’s approved behaviour does not keep that kind of memory.', {
            categories: [...terms.memory.categories],
        });
    }
    const revision = await memoryEmbeddingRevisionNow(ctx, { embedder: options.embedder });
    if (revision === null) {
        throw refuse('MEMORY_EMBEDDING_UNAVAILABLE', 'Memory search is not available now, so nothing can be added to this agent’s memory. Ask whoever runs your Inflect installation.');
    }
    const screened = await screenMemoryFacts(
        ctx,
        input.facts.map((f) => ({ text: f.text, category: input.category })),
        {
            categories: terms.memory.categories,
            source: `agent-starting-fact:${terms.agent.id}`,
            maxChars: STARTING_FACT_MAX_CHARS,
            wholeText: true,
        },
    );
    const digests = screened.map((f) => (f.ok ? agentMemoryDigest(ctx.tenantId, f.text) : null));
    const { held, liveCount, names } = await runInTenantContext(ctx, async (db) => ({
        held: await AgentMemoryRepository.findCurrentByDigests(
            db,
            ctx,
            terms.agent.id,
            [...new Set(digests.filter((d): d is string => d !== null))],
        ),
        liveCount: await AgentMemoryRepository.countLive(db, ctx, terms.agent.id, now),
        names: await readMemberNames(db, ctx, screened.map((f) => (f.ok ? f.subjectUserId : null))),
    }));
    // As the write reads it: a row recall can no longer return is learned again.
    const holds = heldAsAdded(terms.memory);
    const known = new Set(
        held.filter((h) => h.expiresAt > now && h.embeddingRevision === revision && holds(h)).map((h) => h.textDigest),
    );
    const live = new Set(held.filter((h) => h.expiresAt > now).map((h) => h.textDigest));

    const accepted: Extract<ScreenedMemoryFact, { ok: true }>[] = [];
    const seen = new Set<string>();
    let alreadyHeld = 0;
    const facts = screened.map((f, i): StartingFactPreview => {
        if (!f.ok) {
            // No fact is known beforehand here, so that reason is a run's alone.
            return { outcome: 'REFUSED', text: f.text, reason: f.reason === 'ALREADY_KNOWN' ? 'ALREADY_HELD' : f.reason };
        }
        const digest = digests[i]!;
        if (known.has(digest)) {
            alreadyHeld += 1;
            return { outcome: 'REFUSED', text: f.text, reason: 'ALREADY_HELD' };
        }
        if (seen.has(digest)) return { outcome: 'REFUSED', text: f.text, reason: 'REPEATED' };
        seen.add(digest);
        accepted.push(f);
        return {
            outcome: 'ACCEPTED',
            text: f.text,
            namesMember: f.subjectUserId !== null,
            memberName: f.subjectUserId !== null ? names.get(f.subjectUserId) ?? null : null,
        };
    });
    const free = Math.max(0, AGENT_MEMORY_MAX_LIVE - liveCount);
    // A fact that takes a live row's place needs no free one.
    const places = [...seen].filter((digest) => !live.has(digest)).length;
    return {
        accepted,
        alreadyHeld,
        memory: terms.memory,
        preview: {
            agentId: terms.agent.id,
            profileVersion: terms.profileVersion,
            category: input.category,
            retentionDays: terms.retentionDays,
            expiresAt: new Date(now.getTime() + terms.retentionDays * DAY_MS).toISOString(),
            facts,
            accepted: accepted.length,
            free,
            fits: places <= free,
        },
    };
}

/**
 * What would happen to a list of facts for one agent: each accepted, or refused
 * with its reason. Stores nothing. The guards audit a fact they flag, by rule id.
 */
export async function previewStartingFacts(
    ctx: RequestContext,
    agentId: string,
    rawInput: PreviewStartingFactsInput,
    options: { readonly now?: Date; readonly embedder?: MemoryEmbedder } = {},
): Promise<StartingFactsPreview> {
    assertMayAddMemories(ctx);
    const input = PreviewStartingFactsSchema.parse(rawInput);
    return (await checkStartingFacts(ctx, agentId, input, options)).preview;
}

/**
 * Give one agent the facts a person confirmed (D-MEM-12): a person holding
 * `agent_memory.manage`, one confirmation, no second approver.
 *
 * Nothing the client says decides anything: every check runs again on the text
 * received, and when the approved version is another one, a fact is refused or
 * the list no longer fits, nothing is written and the new preview is answered.
 * A fact the agent already holds is not a change, so a confirm sent twice
 * writes once. The version, the switch, the guard's mode and the agent's status
 * are read once more inside the write's transaction, after the agent's writers
 * have taken turns.
 */
export async function addStartingFacts(
    ctx: RequestContext,
    agentId: string,
    rawInput: AddStartingFactsInput,
    options: { readonly now?: Date; readonly embedder?: MemoryEmbedder } = {},
): Promise<AddStartingFactsResult> {
    assertMayAddMemories(ctx);
    const input = AddStartingFactsSchema.parse(rawInput);
    const now = options.now ?? new Date();
    const checked = await checkStartingFacts(ctx, agentId, input, { ...options, now });
    const { preview, accepted } = checked;
    const refused = preview.facts.some(
        (f) => f.outcome === 'REFUSED' && f.reason !== 'ALREADY_HELD' && f.reason !== 'REPEATED',
    );
    if (preview.profileVersion !== input.profileVersion || refused || !preview.fits) return { status: 'CHANGED', preview };
    if (accepted.length === 0) {
        return { status: 'ADDED', added: 0, alreadyHeld: checked.alreadyHeld, expiresAt: preview.expiresAt };
    }
    const policyCardVersion = await resolvePolicyCardPin(ctx.tenantId, agentId);
    const written = await storeMemories(
        ctx,
        {
            agentId,
            sourceRunId: null,
            addedByUserId: ctx.userId,
            policyCardVersion,
            profileVersion: preview.profileVersion,
            retentionDays: preview.retentionDays,
            items: accepted.map((f) => ({ text: f.text, category: f.category, subjectUserId: f.subjectUserId, supersedesId: null })),
        },
        {
            admit: async (db) => {
                const terms = await readStartingFactsTerms(db, ctx, agentId);
                if (terms.profileVersion !== preview.profileVersion) {
                    throw refuse('CONCURRENT_CHANGE', 'This agent’s approved behaviour changed while the facts were being added. Nothing was added.');
                }
                return terms.agent;
            },
            holds: heldAsAdded(checked.memory),
            allOrNothing: true,
        },
        { ...options, now },
    );
    return {
        status: 'ADDED',
        added: written.written,
        alreadyHeld: checked.alreadyHeld + written.duplicates,
        expiresAt: preview.expiresAt,
    };
}

/** The most agents the dialog offers. */
const STARTING_FACTS_TARGETS_MAX = 500;

/**
 * The agents a person may give facts to: not retired, with an approved version
 * in force that recalls memories. Read for the dialog, because an agent that
 * has remembered nothing is on no list of the Memory page.
 */
export async function listStartingFactsTargets(
    ctx: RequestContext,
): Promise<{ targets: StartingFactsTarget[]; truncated: boolean }> {
    assertMayAddMemories(ctx);
    return runInTenantContext(ctx, async (db) => {
        const versions = await db.agentProfileVersion.findMany({
            where: {
                tenantId: ctx.tenantId,
                status: 'APPROVED',
                memoryMode: { not: 'OFF' },
                profile: { agent: { deletedAt: null, status: { not: 'RETIRED' } } },
            },
            select: {
                version: true,
                memoryMode: true,
                memoryRetentionDays: true,
                memoryCategories: true,
                profile: {
                    select: { currentApprovedVersion: true, agent: { select: { id: true, name: true, status: true } } },
                },
            },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: STARTING_FACTS_TARGETS_MAX + 1,
        });
        const targets = versions.slice(0, STARTING_FACTS_TARGETS_MAX).flatMap((v): StartingFactsTarget[] => {
            const memory = parseStoredProfileMemory(v);
            if (memory === null || memory.mode === 'OFF' || v.version !== v.profile.currentApprovedVersion) return [];
            return [
                {
                    agentId: v.profile.agent.id,
                    name: v.profile.agent.name,
                    status: v.profile.agent.status,
                    profileVersion: v.version,
                    categories: memory.categories,
                    retentionDays: startingFactRetention(memory),
                },
            ];
        });
        targets.sort((a, b) => a.name.localeCompare(b.name));
        return { targets, truncated: versions.length > STARTING_FACTS_TARGETS_MAX };
    });
}
