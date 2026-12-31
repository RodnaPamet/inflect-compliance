/**
 * SAVED CHATS WITH THE ASSISTANT.
 *
 * Where the owner allows it and the person has not turned it off, each question
 * they ask in the assistant's window is saved with its answer, so they can find
 * it, read it again and go on from it.
 *
 * ── THEIRS ALONE ───────────────────────────────────────────────────────────
 *
 * As their instructions are (`assistant-profile.ts`): the verbs are the
 * signed-in person's, the database shows a row to nobody else, and no audit row
 * is written. The decision log keeps its own short record of each answer, saved
 * chat or not.
 *
 * ── A CHAT REPEATS WHAT WAS READ ───────────────────────────────────────────
 *
 * So it records the permissions its person had in the product it read from, and
 * somebody who has lost one since does not open it (`ai/assistant/tool-keys.ts`). They still see it in the list, because
 * its title is their own question, and may delete it.
 *
 * ── SAVING NEVER COSTS AN ANSWER ───────────────────────────────────────────
 *
 * It happens after every check, on what the person was shown. If it fails, they
 * keep the answer and are told that it was not saved. A refused question and a
 * turn they stopped are not saved.
 */
import { sealAssistantAnswer } from '@/app-layer/ai/assistant/answer-seal';
import type { EarlierQuestions } from '@/app-layer/ai/assistant/chats-tool';
import {
    chatTitleOf,
    excerptAround,
    joinedCover,
    mayOpenChat,
    replayedEvents,
    savedTurnOf,
    toolsCalledIn,
    type ChatCover,
} from '@/app-layer/ai/assistant/saved-turn';
import type { AnswerAttachment } from '@/app-layer/ai/assistant/attachment-types';
import type { AssistantStreamEvent } from '@/app-layer/ai/assistant/stream-events';
import { everyKeyHeldBy, holdsNow, keysBehind } from '@/app-layer/ai/assistant/tool-keys';
import {
    AssistantChatRepository,
    ASSISTANT_CHATS_PAGE,
    ASSISTANT_EXPORT_PAGE,
    ASSISTANT_SEARCH_BATCH,
    type AssistantChatRow,
    type ChatPlace,
    type NewChatTurn,
} from '@/app-layer/repositories/AssistantChatRepository';
import { runInTenantContext } from '@/lib/db-context';
import { badRequest, forbidden, notFound } from '@/lib/errors/types';
import type { AssistantAccess } from '@/lib/modules/assistant-access';
import { logger } from '@/lib/observability/logger';
import { assistantAccessOf } from '@/lib/server/assistant-access.server';
import type { RequestContext } from '../types';
import { assertCanRead } from '../policies/common';
import { assertActingAsPerson } from '../policies/person-only.policies';
import { holdOwnMembership, readAssistantChoices } from './assistant-profile';

export const ASSISTANT_CHAT_CLOSED = 'ASSISTANT_CHAT_CLOSED' as const;

/** The window's side of saving: which chat it is in, `null` before the first saved turn. */
export interface ChatInWindow {
    readonly id: string | null;
    /** The conversation so far has answers that are not in that chat: saving failed, or was off. */
    readonly hasUnsaved?: boolean;
}

/** What became of a turn: the chat it is in, or `null` when saving it failed. No outcome at all where nothing is saved. */
export type SaveOutcome = { readonly chatId: string | null } | null;

async function save(
    ctx: RequestContext,
    chat: ChatInWindow,
    turn: NewChatTurn,
    cover: ChatCover,
    coverAtStart?: ChatCover,
): Promise<{ readonly chatId: string | null }> {
    try {
        const chatId = await runInTenantContext(ctx, async (db) =>
            (await holdOwnMembership(db, ctx))
                ? AssistantChatRepository.addTurn(db, ctx, chat.id, turn, { title: chatTitleOf(turn.question), cover, coverAtStart }, new Date())
                : null,
        );
        return { chatId };
    } catch (err) {
        logger.warn('assistant: saving a turn failed', {
            component: 'assistant',
            tenantId: ctx.tenantId,
            error: err instanceof Error ? err.name : 'unknown',
        });
        return { chatId: null };
    }
}

/** Save what the window was sent for one question. The caller has asked whether this person's chats are saved. */
export async function saveAssistantTurn(
    ctx: RequestContext,
    input: {
        readonly chat: ChatInWindow;
        readonly question: string;
        readonly events: readonly AssistantStreamEvent[];
        readonly access: AssistantAccess;
        /** Earlier turns went with the question, so the answer may repeat them. */
        readonly withHistory?: boolean;
        /** What the earlier chats it was given may repeat. */
        readonly recalled?: ChatCover;
    },
): Promise<SaveOutcome> {
    const turn = savedTurnOf(input.events);
    if (turn === null) return null;
    const called: ChatCover = { compliance: input.access.compliance, keys: keysBehind(ctx, toolsCalledIn(input.events)) };
    const cover = input.recalled === undefined ? called : joinedCover(called, input.recalled);
    // A chat carries the cover of its own earlier turns. Of turns that are in no such chat nothing is known.
    const unknown = joinedCover(cover, { compliance: false, keys: everyKeyHeldBy(ctx) });
    const repeats = input.withHistory === true;
    return save(ctx, input.chat, { question: input.question, ...turn, agent: null }, repeats && input.chat.hasUnsaved ? unknown : cover, repeats ? unknown : cover);
}

/** Save a question put to an agent. Its answer stays the run's, under the run's own rules. */
export async function saveAgentQuestion(
    ctx: RequestContext,
    input: { readonly chat: ChatInWindow; readonly question: string; readonly agentId: string; readonly runId: string },
): Promise<{ readonly chatId: string | null; readonly keepDays: number } | null> {
    const { savesChats, settings } = await readAssistantChoices(ctx);
    if (!savesChats) return null;
    const saved = await save(
        ctx,
        input.chat,
        { question: input.question.trim(), answer: null, replay: null, agent: { id: input.agentId, runId: input.runId } },
        { compliance: false, keys: [] },
        // The window's chat is full or deleted, and the conversation in it goes on in this one.
        input.chat.id === null ? undefined : { compliance: true, keys: everyKeyHeldBy(ctx) },
    );
    return { ...saved, keepDays: settings.chatKeepDays };
}

export interface ChatListItem {
    readonly id: string;
    readonly title: string;
    readonly lastTurnAt: Date;
    readonly turnCount: number;
    /** `false`: it repeats what this person may no longer read. */
    readonly mayOpen: boolean;
    /** The words a search found, where it was found by them. */
    readonly excerpt?: string;
}

export interface ChatList {
    readonly chats: readonly ChatListItem[];
    /** Present where the list goes on. */
    readonly next?: string;
    /** `false`: a search stopped before the oldest chats. */
    readonly complete: boolean;
}

const coverOf = (row: AssistantChatRow): ChatCover => ({ compliance: row.coversCompliance, keys: row.coversKeys });

/** What the person has now, for whether each of their chats opens. */
interface Now {
    readonly access: AssistantAccess | null;
    readonly holds: (key: string) => boolean;
}

const nowOf = async (ctx: RequestContext): Promise<Now> => ({ access: await assistantAccessOf(ctx), holds: holdsNow(ctx) });

const opens = (now: Now, row: AssistantChatRow): boolean => mayOpenChat(now.access, now.holds, coverOf(row));

const itemOf = (row: AssistantChatRow, now: Now): ChatListItem => ({
    id: row.id,
    title: row.chatTitle,
    lastTurnAt: row.lastTurnAt,
    turnCount: row.turnCount,
    mayOpen: opens(now, row),
});

const placeText = ({ at, id }: ChatPlace): string => `${at.getTime()}.${id}`;

function placeFrom(text: string): ChatPlace {
    const [ms, id] = [text.slice(0, text.indexOf('.')), text.slice(text.indexOf('.') + 1)];
    const at = new Date(/^\d{1,15}$/.test(ms) ? Number(ms) : Number.NaN);
    if (Number.isNaN(at.getTime()) || id === '') throw badRequest('That place in the list is not one of ours.');
    return { at, id };
}

function turnPlaceFrom(text: string): { readonly chatId: string; readonly position: number } {
    const at = /^(\d{1,6})\.(\w{1,64})$/.exec(text);
    if (at === null) throw badRequest('That place in the list is not one of ours.');
    return { position: Number(at[1]), chatId: at[2] };
}

/** How many turns a search opens in all, and how many chats it returns. */
export const SEARCH_TURNS_MAX = 2_000;
const SEARCH_CHATS_MAX = 30;

/** One of the person's own turns that a search found, and its chat. */
interface FoundTurn {
    readonly chat: AssistantChatRow;
    readonly askedAt: Date;
    readonly question: string;
    /** `null` too where the chat may no longer be opened: only the person's own question is looked at there. */
    readonly answer: string | null;
}

/**
 * The words are encrypted, so the database cannot be asked for them: the
 * person's own turns are opened in batches, newest first, and the answer says
 * when it stopped before the end. The newest turn with any of `queries` in it,
 * of each chat.
 */
async function findTurns(
    ctx: RequestContext,
    queries: readonly string[],
    now: Now,
    options: { readonly max: number; readonly except?: string | null },
): Promise<{ readonly found: readonly FoundTurn[]; readonly complete: boolean }> {
    const chats = new Map<string, AssistantChatRow>();
    const found = new Map<string, FoundTurn>();
    const has = (text: string | null) => text !== null && queries.some((query) => excerptAround(text, query) !== null);
    let before: ChatPlace | null = null;
    let read = 0;
    let complete = false;
    while (!complete && read < SEARCH_TURNS_MAX && found.size <= options.max) {
        const from: ChatPlace | null = before;
        // guardrail-allow: n+1 — batches of one bounded read, each short, so a long search holds no transaction open.
        const { turns, rows } = await runInTenantContext(ctx, async (db) => {
            const batch = await AssistantChatRepository.wordsBefore(db, ctx, from);
            const unread = [...new Set(batch.map((t) => t.chatId))].filter((id) => !chats.has(id));
            return { turns: batch, rows: unread.length === 0 ? [] : await AssistantChatRepository.byIds(db, ctx, unread) };
        });
        for (const row of rows) chats.set(row.id, row);
        for (const turn of turns) {
            const chat = chats.get(turn.chatId);
            if (chat === undefined || found.has(chat.id) || chat.id === options.except) continue;
            const answer = opens(now, chat) ? turn.chatAnswer : null;
            if (has(turn.chatQuestion) || has(answer)) found.set(chat.id, { chat, askedAt: turn.createdAt, question: turn.chatQuestion, answer });
        }
        read += turns.length;
        complete = turns.length < ASSISTANT_SEARCH_BATCH;
        const last = turns.at(-1);
        if (last !== undefined) before = { at: last.createdAt, id: last.id };
    }
    return { found: [...found.values()].slice(0, options.max), complete: complete && found.size <= options.max };
}

/** How many earlier questions the assistant is given at a time, and how much of each: in Cyrillic too, less than one tool result holds. */
const RECALLED_MAX = 8;
const RECALLED_QUESTION_CHARS = 300;
const RECALLED_ANSWER_CHARS = 1_000;

/** The words around the first of `queries` that `text` has, or its beginning. */
function partOf(text: string, queries: readonly string[], chars: number): string {
    for (const query of queries) {
        const part = excerptAround(text, query, chars);
        if (part !== null) return part;
    }
    return text.length <= chars ? text : `${text.slice(0, chars).replace(/[\uD800-\uDBFF]$/, '')}…`;
}

/**
 * What the assistant looks up among the asker's own chats, for the question they
 * have just asked. `cover` is what the answers it was given may repeat, which the
 * chat this turn is saved in may then repeat too.
 */
export async function findInMyChats(
    ctx: RequestContext,
    access: AssistantAccess,
    words: readonly string[],
    current: string | null,
): Promise<EarlierQuestions & { readonly cover: ChatCover }> {
    assertCanRead(ctx);
    assertActingAsPerson(ctx, 'Searching your own saved chats');
    const { found, complete } = await findTurns(ctx, words, { access, holds: holdsNow(ctx) }, { max: RECALLED_MAX, except: current });
    return {
        found: found.map((f) => ({
            askedAt: f.askedAt,
            question: partOf(f.question, words, RECALLED_QUESTION_CHARS),
            answer: f.answer === null ? null : partOf(f.answer, words, RECALLED_ANSWER_CHARS),
        })),
        complete,
        cover: found.flatMap((f) => (f.answer === null ? [] : [coverOf(f.chat)])).reduce(joinedCover, { compliance: false, keys: [] }),
    };
}

/** The caller's saved chats, newest first, or those with `query` in them. */
export async function listMyChats(ctx: RequestContext, input: { readonly query?: string; readonly after?: string } = {}): Promise<ChatList> {
    assertCanRead(ctx);
    assertActingAsPerson(ctx, 'Reading your own saved chats');
    const now = await nowOf(ctx);
    const query = input.query?.trim() ?? '';
    if (query !== '') {
        const { found, complete } = await findTurns(ctx, [query], now, { max: SEARCH_CHATS_MAX });
        return {
            chats: found.map((f) => ({ ...itemOf(f.chat, now), excerpt: excerptAround(f.question, query) ?? excerptAround(f.answer ?? '', query) ?? '' })),
            complete,
        };
    }
    const after = input.after === undefined ? null : placeFrom(input.after);
    const rows = await runInTenantContext(ctx, (db) => AssistantChatRepository.list(db, ctx, after));
    const page = rows.slice(0, ASSISTANT_CHATS_PAGE);
    const last = page.at(-1);
    return {
        chats: page.map((row) => itemOf(row, now)),
        ...(rows.length > page.length && last !== undefined ? { next: placeText({ at: last.lastTurnAt, id: last.id }) } : {}),
        complete: true,
    };
}

export interface OpenedTurn {
    readonly question: string;
    readonly askedAt: Date;
    /** What the window was sent, to draw it from again. Empty for a question put to an agent. */
    readonly events: readonly AssistantStreamEvent[];
    /** The agent it was put to, and the run that holds the answer. `name` is `null` once the agent is gone. */
    readonly agent: { readonly id: string; readonly name: string | null; readonly runId: string } | null;
}

export interface OpenedChat extends ChatListItem {
    readonly turns: readonly OpenedTurn[];
    /** Turns before the first one here. */
    readonly earlier: number;
}

/** One chat of the caller's, to read and go on from. */
export async function openMyChat(ctx: RequestContext, chatId: string): Promise<OpenedChat> {
    assertCanRead(ctx);
    assertActingAsPerson(ctx, 'Reading your own saved chats');
    const now = await nowOf(ctx);
    return runInTenantContext(ctx, async (db) => {
        const chat = await AssistantChatRepository.find(db, ctx, chatId);
        if (chat === null) throw notFound('There is no such saved chat of yours.');
        if (!opens(now, chat)) {
            throw forbidden('Your access has changed since this chat, so it can no longer be opened.', { reason: ASSISTANT_CHAT_CLOSED });
        }
        const turns = await AssistantChatRepository.turnsOf(db, ctx, chat.id);
        const agentIds = [...new Set(turns.flatMap((t) => (t.agentId === null ? [] : [t.agentId])))];
        const names = new Map(
            agentIds.length === 0
                ? []
                : (
                      await db.registeredAgent.findMany({
                          where: { tenantId: ctx.tenantId, id: { in: agentIds } },
                          take: agentIds.length,
                          select: { id: true, name: true },
                      })
                  ).map((a) => [a.id, a.name] as const),
        );
        return {
            ...itemOf(chat, now),
            earlier: Math.max(0, (turns[0]?.position ?? 1) - 1),
            turns: turns.map((t) => ({
                question: t.chatQuestion,
                askedAt: t.createdAt,
                // Sealed again for this person: the words are the server's own, read from their row.
                events: t.chatAnswer === null ? [] : replayedEvents(t.chatAnswer, sealAssistantAnswer(ctx, t.chatAnswer), t.chatReplay),
                agent:
                    t.agentId === null || t.agentRunId === null
                        ? null
                        : { id: t.agentId, name: names.get(t.agentId) ?? null, runId: t.agentRunId },
            })),
        };
    });
}

export interface ExportedTurn {
    readonly chatId: string;
    readonly chatTitle: string;
    readonly askedAt: Date;
    readonly question: string;
    readonly answer: string | null;
    readonly attachments: readonly AnswerAttachment[];
    /** `true`: the answer is left out, because the chat used something this person can no longer open. */
    readonly closed: boolean;
    /** An agent answered it, and its run holds the answer. */
    readonly byAgent: boolean;
}

/** The caller's chats whole, a few turns at a time, chat by chat, for their own copy. */
export async function exportMyChats(ctx: RequestContext, after?: string): Promise<{ readonly turns: readonly ExportedTurn[]; readonly next?: string }> {
    assertCanRead(ctx);
    assertActingAsPerson(ctx, 'Downloading your own saved chats');
    const now = await nowOf(ctx);
    const from = after === undefined ? null : turnPlaceFrom(after);
    return runInTenantContext(ctx, async (db) => {
        const rows = await AssistantChatRepository.turnsAfter(db, ctx, from);
        const page = rows.slice(0, ASSISTANT_EXPORT_PAGE);
        const last = page.at(-1);
        return {
            turns: page.map((t) => {
                const closed = !opens(now, t.chat);
                return {
                    chatId: t.chatId,
                    chatTitle: t.chat.chatTitle,
                    askedAt: t.createdAt,
                    question: t.chatQuestion,
                    answer: closed ? null : t.chatAnswer,
                    attachments: closed || t.chatAnswer === null ? [] : replayedEvents(t.chatAnswer, '', t.chatReplay).flatMap((e) => (e.type === 'attachments' ? e.attachments : [])),
                    closed,
                    byAgent: t.agentId !== null,
                };
            }),
            ...(rows.length > page.length && last !== undefined ? { next: `${last.position}.${last.chatId}` } : {}),
        };
    });
}

/** Delete one chat of the caller's. One that is already gone is what they asked for. */
export async function deleteMyChat(ctx: RequestContext, chatId: string): Promise<{ readonly deleted: number }> {
    assertCanRead(ctx);
    assertActingAsPerson(ctx, 'Deleting your own saved chats');
    return { deleted: await runInTenantContext(ctx, (db) => AssistantChatRepository.delete(db, ctx, chatId)) };
}

export async function deleteAllMyChats(ctx: RequestContext): Promise<{ readonly deleted: number }> {
    assertCanRead(ctx);
    assertActingAsPerson(ctx, 'Deleting your own saved chats');
    return { deleted: await runInTenantContext(ctx, (db) => AssistantChatRepository.deleteAll(db, ctx)) };
}
