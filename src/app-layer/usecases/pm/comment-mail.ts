/**
 * What an email about a work item's comment carries (Islestone module A38a;
 * Islestone's `commentReplyAddressesInTx`, `commentTextForEmailInTx` and
 * `commentersAmong` in `usecases/comment-email.ts`, sub-phase 5.4d, same
 * licensor; its owner decision 714): the comment's text, and for each person
 * who may comment their own reply address for the item. Nothing at all while the
 * deployment keeps comment by email closed (`PM_EMAIL_COMMENTS`).
 */
import { CommentEmailRepository } from '@/app-layer/repositories/pm/CommentEmailRepository';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import { CommentRepository } from '@/app-layer/repositories/pm/WorkItemCollabRepository';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import type { RequestContext } from '@/app-layer/types';
import { readModuleAgentNames } from '@/app-layer/usecases/module-agents';
import type { PrismaTx } from '@/lib/db-context';
import { readWorkspaceLocale, workspaceTranslator } from '@/lib/i18n/workspace-text';
import { commentEmailText, type CommentEmailText } from '@/lib/pm/comment-email/comment-text';
import { isPmEmailCommentsOpen } from '@/lib/pm/comment-email/switch';
import { commentTokenFor, commentTokenHash, mintCommentAddressId } from '@/lib/pm/comment-email/token';
import { commentAddress } from '@/lib/pm/intake/email/address';
import { pmIntakeEmailDomain } from '@/lib/pm/intake/email/switch';
import { agentIdsOf, mentionIdsOf } from '@/lib/pm/mention-token';

import { itemTextFromStored } from './item-text';

/** An address lives this long after the last email that carried it. */
export const COMMENT_ADDRESS_LIFETIME_DAYS = 90;

const DAY = 24 * 60 * 60 * 1000;

export interface CommentMail {
    text: CommentEmailText | null;
    /** Each person's reply address, for those who may comment. */
    replyTo: ReadonlyMap<string, string>;
}

const NOTHING: CommentMail = { text: null, replyTo: new Map() };

/**
 * The comment's text, its mentions named as the item's page names them: also somebody without a seat (8.1d), and
 * somebody deactivated, but for a guest. By their address only an active member, and only where `forGuest` is not set:
 * a guest is told no agent's name either (8.4f). Null once it is deleted.
 */
async function textOf(db: PrismaTx, ctx: RequestContext, workItemId: string, commentId: string, forGuest: boolean): Promise<CommentEmailText | null> {
    const comment = await CommentRepository.getWithBody(db, ctx, workItemId, commentId);
    const document = comment ? itemTextFromStored(comment.body, comment.bodyJson) : null;
    if (!document) return null;
    // Whose names stand in the text already: nobody is chosen, so no project is asked.
    const contacts = await PmMemberRepository.contactsOf(db, ctx, mentionIdsOf(document));
    const known = (id: string): string | null => {
        const person = contacts.get(id);
        if (!person || !(person.active || !forGuest)) return null;
        return person.name || (!forGuest && person.active ? person.email : null);
    };
    const agents = await readModuleAgentNames(db, ctx, forGuest ? [] : agentIdsOf(document));
    const t = await workspaceTranslator(await readWorkspaceLocale(db, ctx.tenantId), 'modules.pm.emails.notice');
    return commentEmailText(document, {
        person: (id) => known(id) ?? t('commented.unknownPerson'),
        agent: (id) => agents.get(id) ?? t('commented.unknownAgent'),
    });
}

/**
 * Each person's address for the item, made or reused. The item is read `FOR KEY
 * SHARE`, then the people, a member's removal's own order (its items, then the
 * membership): a person removed in flight is skipped, never met by the row's
 * cascading key. An expired address is replaced, so it gets a new token; a live
 * one is kept and its expiry moved on.
 */
async function replyAddressesInTx(db: PrismaTx, ctx: RequestContext, item: { id: string; projectId: string }, userIds: readonly string[], now: Date): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const { id: workItemId, projectId } = item;
    const commenters = await PmMemberRepository.activeUserIdsWho(db, ctx, projectId, userIds, (p) => p.pm_work_items.comment);
    if (commenters.size === 0) return out;
    await WorkItemRepository.lockForKeyShare(db, ctx, [workItemId]);
    const present = [...(await PmMemberRepository.lockActiveUserIds(db, ctx, projectId, [...commenters]))];
    if (present.length === 0) return out;
    const expiresAt = new Date(now.getTime() + COMMENT_ADDRESS_LIFETIME_DAYS * DAY);
    await CommentEmailRepository.removeExpiredAddresses(db, ctx, workItemId, present, now);
    await CommentEmailRepository.insertAddresses(
        db,
        ctx,
        present.map((userId) => {
            const id = mintCommentAddressId();
            return { id, userId, workItemId, tokenHash: commentTokenHash(commentTokenFor(id)), expiresAt };
        }),
    );
    const rows = await CommentEmailRepository.addressesOf(db, ctx, workItemId, present);
    await CommentEmailRepository.extendAddresses(db, ctx, rows.map((r) => r.id), expiresAt);
    const domain = pmIntakeEmailDomain();
    for (const r of rows) out.set(r.userId, commentAddress(commentTokenFor(r.id), domain));
    return out;
}

/** What the emails of one comment carry to `userIds`, those who take it at once; nothing while closed, or once the comment is deleted. */
export async function commentMailInTx(db: PrismaTx, ctx: RequestContext, item: { id: string; projectId: string }, commentId: string, userIds: readonly string[], now: Date = new Date()): Promise<CommentMail> {
    if (!isPmEmailCommentsOpen() || userIds.length === 0) return NOTHING;
    // One text for all of them: with a guest among them (8.4g), who is of another company, it holds nobody's address and no agent's name.
    const forGuest = (await PmMemberRepository.viewersAmong(db, ctx, userIds)).some((v) => v.role === 'GUEST');
    const text = await textOf(db, ctx, item.id, commentId, forGuest);
    if (!text) return NOTHING;
    return { text, replyTo: await replyAddressesInTx(db, ctx, item, userIds, now) };
}
