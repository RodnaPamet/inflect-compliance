/**
 * WHAT THE ASSISTANT REMEMBERS ABOUT A PERSON.
 *
 * Short facts, at most fifty, that go with each of their questions: what they
 * work on, which framework they look after, how their quarter runs. The person
 * writes them on their own page, or the assistant keeps one they have just said
 * (`ai/assistant/memory-tool.ts`).
 *
 * ── THEIRS ALONE ───────────────────────────────────────────────────────────
 *
 * As their instructions and chats are (`assistant-profile.ts`): the verbs are
 * the signed-in person's, the database shows a row to nobody else, and no audit
 * row is written.
 *
 * ── A FACT, NEVER AN ORDER, A SECRET OR SOMEBODY ELSE ──────────────────────
 *
 * Every fact passes the checks an agent's memory passes
 * (`services/agent-memory-fact-checks.ts`), whoever wrote it. An order belongs
 * in the instructions, where the person sees it as one. A fact that names
 * another person is refused: an erasure of that person could not find it.
 *
 * Deleting is always possible, also where the feature is off and for somebody
 * who no longer has the assistant.
 */
import { ASSISTANT_MEMORY_FACT_MAX_CHARS, ASSISTANT_MEMORY_MAX_CHARS, ASSISTANT_MEMORY_MAX_FACTS } from '@/app-layer/ai/assistant/limits';
import { oneLine, placeFacts, refusalOfCheck, saysPassword, type MemoryRefusal, type PlacedFact } from '@/app-layer/ai/assistant/memory';
import { AssistantMemoryRepository, type AssistantMemoryRow } from '@/app-layer/repositories/AssistantMemoryRepository';
import { screenMemoryFacts } from '@/app-layer/services/agent-memory-fact-checks';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { badRequest, forbidden, notFound } from '@/lib/errors/types';
import { requireAssistantAccess } from '@/lib/server/assistant-access.server';
import type { RequestContext } from '../types';
import { assertCanRead } from '../policies/common';
import { assertActingAsPerson } from '../policies/person-only.policies';
import { assertStillMember, readAssistantChoices } from './assistant-profile';

export const ASSISTANT_MEMORY_OFF = 'ASSISTANT_MEMORY_OFF' as const;
export const ASSISTANT_MEMORY_NOT_KEPT = 'ASSISTANT_MEMORY_NOT_KEPT' as const;

export interface MyMemory {
    readonly id: string;
    readonly text: string;
    /** The assistant kept it from a question. Otherwise the person wrote it here. */
    readonly learned: boolean;
    readonly savedAt: Date;
}

export interface MyMemories {
    readonly facts: readonly MyMemory[];
    readonly chars: number;
    readonly maxFacts: number;
    readonly maxChars: number;
}

export interface MemoriesAdded {
    /** What becomes, or became, of each line, in their order. */
    readonly facts: readonly PlacedFact[];
    readonly added: number;
}

const memoryOf = (row: AssistantMemoryRow): MyMemory => ({ id: row.id, text: row.rememberedFact, learned: row.learned, savedAt: row.updatedAt });

const mineOf = (rows: readonly AssistantMemoryRow[]): MyMemories => ({
    facts: rows.map(memoryOf),
    chars: rows.reduce((n, row) => n + row.rememberedFact.length, 0),
    maxFacts: ASSISTANT_MEMORY_MAX_FACTS,
    maxChars: ASSISTANT_MEMORY_MAX_CHARS,
});

function assertOwn(ctx: RequestContext, doing: string): void {
    assertCanRead(ctx);
    assertActingAsPerson(ctx, doing);
}

async function assertMemoryOn(ctx: RequestContext): Promise<void> {
    await requireAssistantAccess(ctx);
    const { memory } = await readAssistantChoices(ctx);
    if (memory === null) {
        throw forbidden('Memory is off for you or for this workspace, so nothing can be added.', { reason: ASSISTANT_MEMORY_OFF });
    }
}

/** What the checks say of each, before there is a question of room. */
async function screened(ctx: RequestContext, facts: ReadonlyArray<{ readonly text: string; readonly aboutSomebodyElse: boolean }>, source: string): Promise<PlacedFact[]> {
    const checked = await screenMemoryFacts(
        ctx,
        facts.map((f) => ({ text: oneLine(f.text), category: 'FACT' as const, namesPerson: f.aboutSomebodyElse })),
        { categories: ['FACT'], source, maxChars: ASSISTANT_MEMORY_FACT_MAX_CHARS, wholeText: true },
    );
    return checked.map((fact, i) => {
        if (!fact.ok) return { ok: false, text: fact.text, reason: refusalOfCheck(fact.reason) };
        if (saysPassword(fact.text)) return { ok: false, text: fact.text, reason: 'LOOKS_LIKE_SECRET' };
        // The check lets words about somebody through where they hold a member's address: the person's own is no reason to.
        if (facts[i].aboutSomebodyElse) return { ok: false, text: fact.text, reason: 'SOMEBODY_ELSE' };
        // An address of another member's: theirs to have erased, and out of their sight here.
        if (fact.subjectUserId !== null && fact.subjectUserId !== ctx.userId) return { ok: false, text: fact.text, reason: 'SOMEBODY_ELSE' };
        return { ok: true, text: fact.text };
    });
}

/** Before a write: still a member, and one writer at a time, so what is counted stays true. */
async function toWrite(db: PrismaTx, ctx: RequestContext): Promise<void> {
    await assertStillMember(db, ctx);
    await AssistantMemoryRepository.takeTurns(db, ctx);
}

const textsOf = (rows: readonly AssistantMemoryRow[]): string[] => rows.map((row) => row.rememberedFact);

export async function listMyMemories(ctx: RequestContext): Promise<MyMemories> {
    assertOwn(ctx, 'Reading what the assistant remembers about you');
    return mineOf(await runInTenantContext(ctx, (db) => AssistantMemoryRepository.list(db, ctx)));
}

/** Add what the person wrote, a fact each. `preview` says what would become of them and writes nothing. */
export async function addMyMemories(ctx: RequestContext, lines: readonly string[], options: { readonly preview: boolean }): Promise<MemoriesAdded> {
    assertOwn(ctx, 'Adding to what the assistant remembers about you');
    await assertMemoryOn(ctx);
    const facts = await screened(ctx, lines.map((text) => ({ text, aboutSomebodyElse: false })), 'assistant:memory');
    return runInTenantContext(ctx, async (db) => {
        if (!options.preview) await toWrite(db, ctx);
        const placed = placeFacts(textsOf(await AssistantMemoryRepository.list(db, ctx)), facts);
        if (options.preview) return { facts: placed, added: 0 };
        const kept = placed.filter((f) => f.ok);
        for (const fact of kept) await AssistantMemoryRepository.add(db, ctx, fact.text, false);
        return { facts: placed, added: kept.length };
    });
}

/**
 * Keep what the person has just said. The caller has asked whether memory is on for them.
 * The window of a `stopped` question shows nothing more, so a stop that arrives before this
 * fact is written keeps it out. One that arrives later leaves it on the person's page.
 */
export async function rememberFromQuestion(
    ctx: RequestContext,
    words: string,
    aboutSomebodyElse: boolean,
    stopped: () => boolean = () => false,
): Promise<{ readonly saved: true; readonly memory: MyMemory } | { readonly saved: false; readonly reason: MemoryRefusal }> {
    assertOwn(ctx, 'Remembering what you said');
    const facts = await screened(ctx, [{ text: words, aboutSomebodyElse }], 'assistant:memory:learned');
    return runInTenantContext(ctx, async (db) => {
        await toWrite(db, ctx);
        const [fact] = placeFacts(textsOf(await AssistantMemoryRepository.list(db, ctx)), facts);
        if (!fact.ok) return { saved: false, reason: fact.reason };
        const memory = memoryOf(await AssistantMemoryRepository.add(db, ctx, fact.text, true));
        if (stopped()) throw badRequest('The question was stopped, so nothing more is kept from it.');
        return { saved: true, memory };
    });
}

/** Say one of them otherwise. */
export async function editMyMemory(ctx: RequestContext, id: string, text: string): Promise<MyMemories> {
    assertOwn(ctx, 'Changing what the assistant remembers about you');
    await assertMemoryOn(ctx);
    const facts = await screened(ctx, [{ text, aboutSomebodyElse: false }], 'assistant:memory');
    return runInTenantContext(ctx, async (db) => {
        await toWrite(db, ctx);
        const rows = await AssistantMemoryRepository.list(db, ctx);
        if (!rows.some((row) => row.id === id)) throw notFound('The assistant no longer remembers this.');
        const [fact] = placeFacts(textsOf(rows.filter((row) => row.id !== id)), facts);
        if (!fact.ok) throw badRequest('This cannot be remembered.', { reason: ASSISTANT_MEMORY_NOT_KEPT, refusal: fact.reason });
        await AssistantMemoryRepository.rewrite(db, ctx, id, fact.text);
        return mineOf(await AssistantMemoryRepository.list(db, ctx));
    });
}

/** One that is already gone is what they asked for. */
export async function deleteMyMemory(ctx: RequestContext, id: string): Promise<{ readonly deleted: number }> {
    assertOwn(ctx, 'Deleting what the assistant remembers about you');
    return { deleted: await runInTenantContext(ctx, (db) => AssistantMemoryRepository.delete(db, ctx, id)) };
}

export async function deleteAllMyMemories(ctx: RequestContext): Promise<{ readonly deleted: number }> {
    assertOwn(ctx, 'Deleting what the assistant remembers about you');
    return { deleted: await runInTenantContext(ctx, (db) => AssistantMemoryRepository.deleteAll(db, ctx)) };
}
