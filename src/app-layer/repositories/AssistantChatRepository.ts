/**
 * Saved chats with the assistant: the ONLY writer of `AssistantChat` and
 * `AssistantChatTurn` (`tests/guards/assistant-chat-single-write-seam.test.ts`).
 *
 * A person's queries run in `runInTenantContext`, where the database shows a row
 * to its person alone, and each names the person as well. The last two run
 * outside any request, on the global client, and are the daily sweep's.
 *
 * `chatTitle`, `chatQuestion`, `chatAnswer` and `chatReplay` are ciphertext at
 * rest, so none is ever in a `where` or an `orderBy`.
 */
import type { Prisma, PrismaClient } from '@prisma/client';

import type { PrismaTx } from '@/lib/db-context';
import type { RequestContext } from '../types';
import type { ChatCover } from '../ai/assistant/saved-turn';

/** A chat that reaches this is full, and the next question starts another. */
export const ASSISTANT_CHAT_MAX_TURNS = 200;
export const ASSISTANT_CHATS_PAGE = 30;
/** The turns a chat opens with: the newest. */
export const ASSISTANT_CHAT_TURNS_SHOWN = 50;
/** The turns a download reads at a time: one may carry a chart or a file of 300,000 characters. */
export const ASSISTANT_EXPORT_PAGE = 20;
/** The turns a search opens at a time. */
export const ASSISTANT_SEARCH_BATCH = 100;

const mine = (ctx: RequestContext) => ({ tenantId: ctx.tenantId, userId: ctx.userId });

const CHAT_SELECT = {
    id: true,
    chatTitle: true,
    coversCompliance: true,
    coversKeys: true,
    turnCount: true,
    createdAt: true,
    lastTurnAt: true,
} as const satisfies Prisma.AssistantChatSelect;

export type AssistantChatRow = Prisma.AssistantChatGetPayload<{ select: typeof CHAT_SELECT }>;

/** A place in a list ordered by a time and an id. */
export interface ChatPlace {
    readonly at: Date;
    readonly id: string;
}

export interface NewChatTurn {
    readonly question: string;
    readonly answer: string | null;
    readonly replay: string | null;
    readonly agent: { readonly id: string; readonly runId: string } | null;
}

export class AssistantChatRepository {
    /**
     * Write a turn into the caller's chat, or into a new one where there is no
     * such chat of theirs, or it is full. The chat's row is taken first, so two
     * windows on one chat write one after the other. `coverAtStart` is the cover of a
     * chat this turn begins, where that is more than the turn's own.
     */
    static async addTurn(
        db: PrismaTx,
        ctx: RequestContext,
        chatId: string | null,
        turn: NewChatTurn,
        chat: { readonly title: string; readonly cover: ChatCover; readonly coverAtStart?: ChatCover },
        now: Date,
    ): Promise<string> {
        const continued =
            chatId === null
                ? null
                : (
                      await db.assistantChat.updateMany({
                          where: { id: chatId, ...mine(ctx), turnCount: { lt: ASSISTANT_CHAT_MAX_TURNS } },
                          data: { turnCount: { increment: 1 }, lastTurnAt: now },
                      })
                  ).count === 1
                  ? await db.assistantChat.findFirst({ where: { id: chatId, ...mine(ctx) }, select: CHAT_SELECT })
                  : null;
        const cover = continued === null ? (chat.coverAtStart ?? chat.cover) : chat.cover;
        let held: { id: string; turnCount: number };
        if (continued === null) {
            held = await db.assistantChat.create({
                data: {
                    ...mine(ctx),
                    chatTitle: chat.title,
                    coversCompliance: cover.compliance,
                    coversKeys: [...cover.keys],
                    turnCount: 1,
                    createdAt: now,
                    lastTurnAt: now,
                },
                select: { id: true, turnCount: true },
            });
        } else {
            held = continued;
            const keys = [...new Set([...continued.coversKeys, ...cover.keys])];
            if ((cover.compliance && !continued.coversCompliance) || keys.length > continued.coversKeys.length) {
                await db.assistantChat.updateMany({
                    where: { id: continued.id, ...mine(ctx) },
                    data: { coversCompliance: continued.coversCompliance || cover.compliance, coversKeys: keys },
                });
            }
        }
        await db.assistantChatTurn.create({
            data: {
                ...mine(ctx),
                chatId: held.id,
                position: held.turnCount,
                chatQuestion: turn.question,
                chatAnswer: turn.answer,
                chatReplay: turn.replay,
                agentId: turn.agent?.id ?? null,
                agentRunId: turn.agent?.runId ?? null,
                createdAt: now,
            },
            select: { id: true },
        });
        return held.id;
    }

    static async hasAny(db: PrismaTx, ctx: RequestContext): Promise<boolean> {
        return (await db.assistantChat.findFirst({ where: mine(ctx), select: { id: true } })) !== null;
    }

    /** One page, newest first, and one row more than the page where there is another. */
    static async list(db: PrismaTx, ctx: RequestContext, after: ChatPlace | null): Promise<AssistantChatRow[]> {
        return db.assistantChat.findMany({
            where: {
                ...mine(ctx),
                ...(after === null ? {} : { OR: [{ lastTurnAt: { lt: after.at } }, { lastTurnAt: after.at, id: { lt: after.id } }] }),
            },
            orderBy: [{ lastTurnAt: 'desc' }, { id: 'desc' }],
            take: ASSISTANT_CHATS_PAGE + 1,
            select: CHAT_SELECT,
        });
    }

    static async byIds(db: PrismaTx, ctx: RequestContext, ids: readonly string[]): Promise<AssistantChatRow[]> {
        return db.assistantChat.findMany({ where: { ...mine(ctx), id: { in: [...ids] } }, take: ids.length, select: CHAT_SELECT });
    }

    static async find(db: PrismaTx, ctx: RequestContext, chatId: string): Promise<AssistantChatRow | null> {
        return db.assistantChat.findFirst({ where: { id: chatId, ...mine(ctx) }, select: CHAT_SELECT });
    }

    /** The newest turns of a chat, oldest first. */
    static async turnsOf(db: PrismaTx, ctx: RequestContext, chatId: string) {
        const newest = await db.assistantChatTurn.findMany({
            where: { chatId, ...mine(ctx) },
            orderBy: { position: 'desc' },
            take: ASSISTANT_CHAT_TURNS_SHOWN,
            select: {
                id: true,
                position: true,
                chatQuestion: true,
                chatAnswer: true,
                chatReplay: true,
                agentId: true,
                agentRunId: true,
                createdAt: true,
            },
        });
        return newest.reverse();
    }

    /** A batch of the caller's turns for a search to open, newest first. Never the charts. */
    static async wordsBefore(db: PrismaTx, ctx: RequestContext, before: ChatPlace | null) {
        return db.assistantChatTurn.findMany({
            where: {
                ...mine(ctx),
                ...(before === null ? {} : { OR: [{ createdAt: { lt: before.at } }, { createdAt: before.at, id: { lt: before.id } }] }),
            },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: ASSISTANT_SEARCH_BATCH,
            select: { id: true, chatId: true, chatQuestion: true, chatAnswer: true, createdAt: true },
        });
    }

    /** A page of all the caller's turns, chat by chat, and one more where there is another. */
    static async turnsAfter(db: PrismaTx, ctx: RequestContext, after: { readonly chatId: string; readonly position: number } | null) {
        return db.assistantChatTurn.findMany({
            where: {
                ...mine(ctx),
                ...(after === null ? {} : { OR: [{ chatId: { gt: after.chatId } }, { chatId: after.chatId, position: { gt: after.position } }] }),
            },
            orderBy: [{ chatId: 'asc' }, { position: 'asc' }],
            take: ASSISTANT_EXPORT_PAGE + 1,
            select: { chatId: true, position: true, chatQuestion: true, chatAnswer: true, chatReplay: true, agentId: true, createdAt: true, chat: { select: CHAT_SELECT } },
        });
    }

    static async delete(db: PrismaTx, ctx: RequestContext, chatId: string): Promise<number> {
        return (await db.assistantChat.deleteMany({ where: { id: chatId, ...mine(ctx) } })).count;
    }

    static async deleteAll(db: PrismaTx, ctx: RequestContext): Promise<number> {
        return (await db.assistantChat.deleteMany({ where: mine(ctx) })).count;
    }

    // ── The daily sweep's ──

    /** The workspaces that hold any chat. */
    static async tenantsWithChats(db: Pick<PrismaClient, 'assistantChat'>, tenantId?: string): Promise<string[]> {
        const rows = await db.assistantChat.groupBy({ by: ['tenantId'], where: tenantId ? { tenantId } : {}, _count: { _all: true } });
        return rows.map((r) => r.tenantId);
    }

    /** One workspace's chats whose last turn is older than `cutoff`: how many, and deleted unless it is a dry run. */
    static async purgeOlderThan(db: Pick<PrismaClient, 'assistantChat'>, tenantId: string, cutoff: Date, dryRun: boolean): Promise<number> {
        const where = { tenantId, lastTurnAt: { lt: cutoff } };
        return dryRun ? db.assistantChat.count({ where }) : (await db.assistantChat.deleteMany({ where })).count;
    }
}
