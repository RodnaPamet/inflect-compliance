/**
 * WHAT ONE PERSON TELLS THE ASSISTANT ABOUT THEMSELVES.
 *
 * Standing instructions, up to 2,000 characters, that go with each of their
 * questions: a language, a length, what they work on. The owner decides whether
 * the workspace has them at all (`assistant-settings.ts`); each person writes
 * their own, and nobody else reads them.
 *
 * ── THEIRS ALONE ───────────────────────────────────────────────────────────
 *
 * Every verb is the signed-in person's: a key or an agent carries somebody's
 * `userId`, and must not read what they wrote. The database holds the same line
 * (`assistant_own_rows`, against `app.user_id`), so a query that forgot the
 * person finds nothing. No audit row is written for a change: the trail is read
 * by others, and that somebody changed their own preference is theirs too.
 *
 * ── WISHES, NEVER RULES ────────────────────────────────────────────────────
 *
 * They reach the model as marked text in the person's own message, not in the
 * system prompt (`ai/assistant/standing-text.ts`), after the same input guard a
 * question passes. That is asked here when they are written, so a refusal is
 * read beside the text, and again with each question, because the guard's rules
 * change and a refusal later must not wait for a save.
 *
 * Beside them is the person's own switch for saved chats (`assistant-chats.ts`).
 *
 * Taking them away is always possible, also where the feature is off and for
 * somebody who no longer has the assistant.
 */
import { assertNoReviewRequired, guardUntrustedInput } from '@/app-layer/ai/guard';
import { ASSISTANT_INSTRUCTIONS_MAX_CHARS } from '@/app-layer/ai/assistant/limits';
import { AssistantChatRepository } from '@/app-layer/repositories/AssistantChatRepository';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { badRequest, forbidden, ForbiddenError } from '@/lib/errors/types';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { assistantAccessOf, requireAssistantAccess } from '@/lib/server/assistant-access.server';
import type { RequestContext } from '../types';
import { assertCanRead } from '../policies/common';
import { assertActingAsPerson } from '../policies/person-only.policies';
import { ASSISTANT_SETTINGS_SELECT, assistantSettingsFrom, type AssistantSettings } from './assistant-settings';

/** Which text a refusal is about, for the guard's row and for the screen. */
export const INSTRUCTIONS_GUARD_SOURCE = 'assistant:instructions';
export const ASSISTANT_INSTRUCTIONS_REFUSED = 'ASSISTANT_INSTRUCTIONS_REFUSED' as const;
export const ASSISTANT_INSTRUCTIONS_OFF = 'ASSISTANT_INSTRUCTIONS_OFF' as const;

export interface MyAssistant {
    /** Whether this person has the assistant in this workspace now. */
    readonly available: boolean;
    /** Whether the owner lets people write instructions. */
    readonly instructionsAllowed: boolean;
    readonly instructions: string;
    /** Whether the owner lets chats be saved, and for how long after their last turn. */
    readonly chatsAllowed: boolean;
    readonly chatKeepDays: number;
    /** This person's own switch. Theirs are saved where both are on. */
    readonly savesChats: boolean;
    readonly hasChats: boolean;
}

/** What the assistant is and has of a person: something of theirs is kept, whatever is allowed now. */
export const keepsSomething = (mine: MyAssistant): boolean => mine.instructions !== '' || mine.hasChats;

/** What a turn takes of the workspace's switches and the asker's own text. */
export interface AssistantStanding {
    readonly settings: AssistantSettings;
    /** `null` where there are none, they are not allowed, or no person is asking. */
    readonly instructions: string | null;
    /** Whether what this person asks is saved for them. */
    readonly savesChats: boolean;
}

const PROFILE_SELECT = { personalInstructions: true, savesChats: true } as const;

const own = (ctx: RequestContext) => ({ tenantId_userId: { tenantId: ctx.tenantId, userId: ctx.userId } });

async function assertInstructionsPass(ctx: RequestContext, text: string): Promise<void> {
    const outcome = await guardUntrustedInput(ctx, text, { source: INSTRUCTIONS_GUARD_SOURCE });
    try {
        assertNoReviewRequired(outcome);
    } catch (err) {
        // The guard's own message, so that it still reads as a guard refusal, with the text it is about.
        throw new ForbiddenError(err instanceof Error ? err.message : String(err), { reason: ASSISTANT_INSTRUCTIONS_REFUSED });
    }
}

/** The caller's own page. */
export async function getMyAssistant(ctx: RequestContext): Promise<MyAssistant> {
    assertCanRead(ctx);
    assertActingAsPerson(ctx, 'Reading your own assistant settings');
    const [access, stored] = await Promise.all([
        assistantAccessOf(ctx),
        runInTenantContext(ctx, async (db) => ({
            settings: assistantSettingsFrom(
                await db.tenantSecuritySettings.findUnique({ where: { tenantId: ctx.tenantId }, select: ASSISTANT_SETTINGS_SELECT }),
            ),
            profile: await db.assistantProfile.findUnique({ where: own(ctx), select: PROFILE_SELECT }),
            hasChats: await AssistantChatRepository.hasAny(db, ctx),
        })),
    ]);
    return {
        available: access !== null,
        instructionsAllowed: stored.settings.instructions,
        instructions: stored.profile?.personalInstructions ?? '',
        chatsAllowed: stored.settings.chats,
        chatKeepDays: stored.settings.chatKeepDays,
        savesChats: stored.profile?.savesChats ?? true,
        hasChats: stored.hasChats,
    };
}

/** Replace the caller's instructions. Empty text removes them. */
export async function setMyInstructions(ctx: RequestContext, text: string): Promise<MyAssistant> {
    assertCanRead(ctx);
    assertActingAsPerson(ctx, 'Writing your own instructions for the assistant');
    const clean = sanitizePlainText(text).trim();
    if (clean === '') {
        await runInTenantContext(ctx, (db) =>
            db.assistantProfile.updateMany({ where: { tenantId: ctx.tenantId, userId: ctx.userId }, data: { personalInstructions: null } }),
        );
        return getMyAssistant(ctx);
    }
    if (clean.length > ASSISTANT_INSTRUCTIONS_MAX_CHARS) {
        throw badRequest(`Instructions can be up to ${ASSISTANT_INSTRUCTIONS_MAX_CHARS} characters.`);
    }
    await requireAssistantAccess(ctx);
    const settings = await runInTenantContext(ctx, async (db) =>
        assistantSettingsFrom(await db.tenantSecuritySettings.findUnique({ where: { tenantId: ctx.tenantId }, select: ASSISTANT_SETTINGS_SELECT })),
    );
    if (!settings.instructions) {
        throw forbidden('An owner of this workspace has not turned on personal instructions.', { reason: ASSISTANT_INSTRUCTIONS_OFF });
    }
    await assertInstructionsPass(ctx, clean);
    await runInTenantContext(ctx, async (db) => {
        if (!(await holdOwnMembership(db, ctx))) throw forbidden(NO_LONGER_HERE);
        await db.assistantProfile.upsert({
            where: own(ctx),
            create: { tenantId: ctx.tenantId, userId: ctx.userId, personalInstructions: clean },
            update: { personalInstructions: clean },
        });
    });
    return getMyAssistant(ctx);
}

/**
 * Hold the caller's membership until this transaction ends, and say whether they
 * are still a member. What is kept of a person is deleted when their membership
 * ends, by a trigger, so a write that began before must not land after: an ending
 * either waits for it and takes it along, or has happened and there is nothing to
 * write to.
 */
export async function holdOwnMembership(db: PrismaTx, ctx: RequestContext): Promise<boolean> {
    const held = await db.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "TenantMembership" WHERE "tenantId" = ${ctx.tenantId} AND "userId" = ${ctx.userId} AND "status" = 'ACTIVE' FOR SHARE`;
    return held.length > 0;
}

const NO_LONGER_HERE = 'You are no longer a member of this workspace.';

/** The caller's own switch. Off saves nothing they ask from now on, and deletes nothing. */
export async function setMySavesChats(ctx: RequestContext, savesChats: boolean): Promise<MyAssistant> {
    assertCanRead(ctx);
    assertActingAsPerson(ctx, 'Choosing whether your own chats are saved');
    await runInTenantContext(ctx, async (db) => {
        if (!(await holdOwnMembership(db, ctx))) throw forbidden(NO_LONGER_HERE);
        await db.assistantProfile.upsert({
            where: own(ctx),
            create: { tenantId: ctx.tenantId, userId: ctx.userId, savesChats },
            update: { savesChats },
        });
    });
    return getMyAssistant(ctx);
}

/** The workspace's switches and the caller's own, with nothing guarded: `instructions` as they are stored. */
export async function readAssistantChoices(ctx: RequestContext): Promise<AssistantStanding> {
    const person = !ctx.apiKeyId && !ctx.agentId;
    return runInTenantContext(ctx, async (db) => {
        const settings = assistantSettingsFrom(
            await db.tenantSecuritySettings.findUnique({ where: { tenantId: ctx.tenantId }, select: ASSISTANT_SETTINGS_SELECT }),
        );
        const profile =
            person && (settings.instructions || settings.chats)
                ? await db.assistantProfile.findUnique({ where: own(ctx), select: PROFILE_SELECT })
                : null;
        return {
            settings,
            instructions: settings.instructions ? profile?.personalInstructions || null : null,
            savesChats: person && settings.chats && (profile?.savesChats ?? true),
        };
    });
}

/**
 * What goes with this question. Instructions the guard no longer admits refuse
 * the question by name: answering without them would look as though they had been
 * followed.
 */
export async function readAssistantStanding(ctx: RequestContext): Promise<AssistantStanding> {
    const standing = await readAssistantChoices(ctx);
    if (standing.instructions !== null) await assertInstructionsPass(ctx, standing.instructions);
    return standing;
}
