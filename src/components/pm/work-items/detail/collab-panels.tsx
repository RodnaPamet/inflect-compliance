'use client';

/**
 * A PM work item's collaboration panels (Islestone module A3; Islestone's
 * `collab-panels.tsx`, same licensor, cut to A2's surfaces): comments,
 * watchers, relations, links and the Activity. Each reads its own key and
 * writes through `useWorkItemCollab`; what a reader may do with a comment is
 * the server's answer on the comment (`affordances`), never restated here. The
 * marked answer (A10c) is locked until it is cleared, and "Mark as answer" is
 * offered where the server says so.
 * A comment is written in the item-text editor, loaded when the person starts
 * writing, and shown with its mentions (A12d) and the agent it asked (6.3d;
 * `./comment-asks-agent.tsx`), whose session it leads to; in the Activity a person's mention is a name, never a chip, and what an
 * automation rule did names the rule (A35e). Files are attached while a comment
 * is written, and shown under it (A31c; `comment-files.tsx`, loaded only where
 * the deployment opened attachments).
 */
import { Heading } from '@inflect/ui/components/ui/typography';
import { useTranslations } from 'next-intl';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';

import { useIsGuest } from '@/components/guest/guest-view';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { Input } from '@/components/ui/input';
import { ShadedRow } from '@/components/ui/shaded-row';
import { TextLink } from '@/components/ui/text-link';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { AUTOMATION_PAGES } from '@/lib/pm/automation/types';
import { itemTextHasContent, type ItemTextDocument } from '@/lib/pm/item-text';
import { agentIdsOf } from '@/lib/pm/mention-token';
import { useCurrentUserId, useTenantHref } from '@/lib/tenant-context-provider';
import type { ActivityAutomation, ActivityFirmWait, RelationRow } from '@/lib/pm/work-items/types';

import { DraftedLine } from '../../answers/AnswerRecords';
import { ItemRichText } from '../../item-text/ItemRichText';
import { ItemTextBox, ItemTextPrompt } from '../../item-text/ItemTextBox';
import { useUsableRecipientLists } from '../../recipient-lists/use-recipient-lists';
import { useDelegateWrites } from '../data/use-delegate';
import { useWorkConfig } from '../data/use-work-config';
import { useWorkItemActivity, useWorkItemCollab, useWorkItemComments, useWorkItemLinks, useWorkItemRelations, useWorkItemWatchers } from '../data/use-work-item-collab';
import { useRereadWhileChecking } from '../data/use-attachments';
import { AddMemberPicker } from '../pickers';
import { WorkItemPicker } from '../WorkItemPicker';
import { ARRIVAL_CLASS, useArrival } from './arrive';
import { AskedLine, NewCommentText, type AskingItem } from './comment-asks-agent';
import type { CommentDraftFilesState } from './comment-files';
import { useWhoWrote } from './who-wrote';

const CommentDraftFiles = dynamic(() => import('./comment-files').then((m) => m.CommentDraftFiles), { ssr: false });
const CommentFiles = dynamic(() => import('./comment-files').then((m) => m.CommentFiles), { ssr: false });
const LinkPagePicker = dynamic(() => import('./page-panels').then((m) => m.LinkPagePicker), { ssr: false });

/** Whether a draft holds anything to send. */
const says = (doc: ItemTextDocument | null): doc is ItemTextDocument => doc !== null && itemTextHasContent(doc);

// ─── Comments ─────────────────────────────────────────────────────────────

/** The item's marked answer as the comments panel needs it (A10c). */
export interface CommentsAnswerProps {
    commentId: string | null;
    onMark: (commentId: string) => void;
}

/** A comment of the item, on the page. */
const commentElementId = (commentId: string) => `pm-comment-${commentId}`;

export function CommentsPanel({
    item,
    canComment,
    answer,
    onWriting,
    arriveAt = null,
    onArrived,
    onOpenSession,
}: {
    item: AskingItem;
    canComment: boolean;
    answer: CommentsAnswerProps;
    /** Whether the person has a comment begun, or one open for editing: "Here now" says it, never the text (A28c). */
    onWriting?: (writing: boolean) => void;
    /** The comment the person asked to see, from the agent session it was written to (6.3d). */
    arriveAt?: string | null;
    onArrived?: () => void;
    /** Show the agent session a comment asked. */
    onOpenSession?: (sessionId: string) => void;
}) {
    const workItemId = item.id;
    const tComments = useTranslations('modules.pm.workItems');
    const nameOf = useWhoWrote();
    const { data, error, mutate } = useWorkItemComments(workItemId);
    const collab = useWorkItemCollab(workItemId);
    const { askedInComment } = useDelegateWrites(workItemId);
    const section = useRef<HTMLElement>(null);
    // One that is not among those shown leads to the comments themselves.
    useArrival(arriveAt, data, (id) => document.getElementById(commentElementId(id)) ?? section.current, onArrived);
    // Whoever may comment may send a file with it, and a guest who only comments may not (8.4g).
    const offers = useWorkConfig().affordances;
    const guest = useIsGuest();
    const files = offers.files === true && (!guest || offers.edit);
    useRereadWhileChecking(data?.items.some((c) => c.attachments?.some((a) => a.state === 'checking')) === true, mutate);
    const [writing, setWriting] = useState(false);
    const [draft, setDraft] = useState<ItemTextDocument | null>(null);
    const [draftFiles, setDraftFiles] = useState<CommentDraftFilesState>({ busy: false, uploadIds: [] });
    const [editing, setEditing] = useState<{ id: string; text: ItemTextDocument | null } | null>(null);
    const begun = says(draft) || editing !== null;
    // The agent the comment being edited asked stays in its text by name.
    const editedAgent = data?.items.find((c) => c.id === editing?.id)?.askedAgent;
    const editedAgents = useMemo(() => (editedAgent ? [{ id: editedAgent.id, label: editedAgent.name ?? tComments('delegateList.removedAgent') }] : []), [editedAgent, tComments]);
    useEffect(() => {
        onWriting?.(begun);
        return () => onWriting?.(false);
    }, [onWriting, begun]);
    const post = async () => {
        if (!says(draft) || draftFiles.busy) return;
        const posted = await collab.addComment(draft, draftFiles.uploadIds);
        // Refused too: another agent may have been put to work meanwhile, and the box says so.
        if (agentIdsOf(draft).length > 0) void askedInComment();
        if (!posted) return;
        setDraft(null);
        setWriting(false);
    };
    const saveEdit = async () => {
        if (editing && says(editing.text) && (await collab.editComment(editing.id, editing.text))) setEditing(null);
    };
    const editor = <NewCommentText item={item} draft={draft} onChange={setDraft} onSubmit={() => void post()} />;
    return (
        <section ref={section} aria-labelledby={`comments-${workItemId}`} className={`space-y-default ${ARRIVAL_CLASS}`}>
            <Heading level={3} as="h2" id={`comments-${workItemId}`}>
                {tComments('detail.comments')}
            </Heading>
            {canComment && (
                <div className="space-y-tight">
                    {writing && files ? (
                        <CommentDraftFiles workItemId={workItemId} onChange={setDraftFiles}>
                            {editor}
                        </CommentDraftFiles>
                    ) : writing ? (
                        editor
                    ) : (
                        <ItemTextPrompt id={`comment-open-${workItemId}`} label={tComments('detail.commentPlaceholder')} text={tComments('detail.commentPlaceholder')} onOpen={() => setWriting(true)} />
                    )}
                    <Button id={`comment-post-${workItemId}`} variant="secondary" size="sm" text={tComments('detail.postComment')} disabled={!says(draft) || draftFiles.busy} onClick={() => void post()} />
                </div>
            )}
            {error && <p role="alert">{tComments('detail.loadFailed')}</p>}
            {data && data.items.length === 0 && <p className="text-sm text-content-muted">{tComments('detail.noComments')}</p>}
            <ol className="space-y-default" aria-label={tComments('detail.comments')}>
                {(data?.items ?? []).map((c) => {
                    // The row's pointer is the newer of the two while a mark or a clear is on its way.
                    const isAnswer = answer.commentId === c.id;
                    const may = isAnswer ? undefined : c.affordances;
                    const author = nameOf(c.authorUserId, c.byAgent);
                    return (
                        <ShadedRow as="li" key={c.id} id={commentElementId(c.id)} className={`space-y-tight ${ARRIVAL_CLASS}`}>
                            <p className="text-xs text-content-muted">
                                <span className="font-medium text-content-default">{author}</span> · {formatDateTime(c.createdAt)}
                                {c.editedAt && <> · {tComments('detail.edited')}</>}
                                {isAnswer && <> · {tComments('answer.title')}</>}
                            </p>
                            {editing?.id === c.id ? (
                                <div className="space-y-tight">
                                    <ItemTextBox
                                        projectId={item.projectId}
                                        initial={c.body}
                                        onChange={(text) => setEditing({ id: c.id, text })}
                                        onSubmit={() => void saveEdit()}
                                        agents={editedAgents}
                                        label={tComments('detail.editComment')}
                                        autoFocus
                                    />
                                    <div className="flex gap-tight">
                                        <Button
                                            variant="secondary"
                                            size="sm"
                                            text={tComments('detail.save')}
                                            disabled={!says(editing.text)}
                                            onClick={() => void saveEdit()}
                                        />
                                        <Button variant="ghost" size="sm" text={tComments('detail.cancel')} onClick={() => setEditing(null)} />
                                    </div>
                                </div>
                            ) : (
                                <ItemRichText document={c.body} mentions={c.mentions} askedAgent={c.askedAgent} />
                            )}
                            {c.askedAgent && <AskedLine asked={c.askedAgent} onOpenSession={onOpenSession} />}
                            {c.drafted && <DraftedLine drafted={c.drafted} />}
                            {!!c.attachments?.length && <CommentFiles workItemId={workItemId} commentId={c.id} files={c.attachments} author={author} />}
                            {isAnswer && <p className="text-xs text-content-muted">{tComments('answer.locked')}</p>}
                            {editing?.id !== c.id && (may?.markAnswer || may?.edit || may?.delete) && (
                                <div className="flex flex-wrap gap-tight">
                                    {may.markAnswer && (
                                        <Button
                                            variant="ghost"
                                            size="sm"
                                            text={tComments('answer.mark')}
                                            aria-label={tComments('answer.markCommentBy', { name: author })}
                                            onClick={() => answer.onMark(c.id)}
                                        />
                                    )}
                                    {may.edit && <Button variant="ghost" size="sm" text={tComments('detail.edit')} onClick={() => setEditing({ id: c.id, text: c.body })} />}
                                    {may.delete && <Button variant="ghost" size="sm" text={tComments('detail.delete')} onClick={() => collab.deleteComment(c.id)} />}
                                </div>
                            )}
                        </ShadedRow>
                    );
                })}
            </ol>
        </section>
    );
}

// ─── Activity ─────────────────────────────────────────────────────────────

/** The rule that wrote an entry, in the place of its actor; a link for a reader of rules. */
function AutomationActor({ automation }: { automation: ActivityAutomation }) {
    const tRule = useTranslations('modules.pm.workItems.activity');
    const tenantHref = useTenantHref();
    const name = tRule('automation', { name: automation.name ?? tRule('automationRuleGone') });
    if (!automation.linkable) return <span className="font-medium">{name}</span>;
    return (
        <Link href={tenantHref(AUTOMATION_PAGES.rule(automation.ruleId))} className="font-medium hover:underline">
            {name}
        </Link>
    );
}

/** How a change speaks of the firm an item waited on, or waits on now; null where it speaks of none. */
function firmWaitPhrase(t: (key: string, values: Record<string, string>) => string, { from, to, toPerson }: ActivityFirmWait): string | null {
    if (from && to) return t('activity.firmWaitMoved', { from, to });
    if (to) return t('activity.firmWaitBegan', { name: to });
    if (from) return t(toPerson ? 'activity.firmWaitToPerson' : 'activity.firmWaitEnded', { name: from });
    return null;
}

export function ActivityPanel({ workItemId }: { workItemId: string }) {
    const tActivity = useTranslations('modules.pm.workItems');
    const tAction = useTranslations('auditCodes.action');
    const nameOf = useWhoWrote();
    const config = useWorkConfig();
    const { items, error, hasOlder, loadingOlder, showOlder } = useWorkItemActivity(workItemId);
    const stateName = (id: unknown) => (typeof id === 'string' ? config.stateById.get(id)?.name : undefined);
    return (
        <section aria-labelledby={`activity-${workItemId}`} className="space-y-default">
            <Heading level={3} as="h2" id={`activity-${workItemId}`}>
                {tActivity('detail.activity')}
            </Heading>
            {error && <p role="alert">{tActivity('detail.loadFailed')}</p>}
            <ol className="space-y-tight" aria-label={tActivity('detail.activity')}>
                {items.map((e) => {
                    let phrase: string;
                    if (e.kind === 'comment') phrase = tActivity('activity.commented');
                    else {
                        const details = (e.detailsJson ?? {}) as { fromStateId?: unknown; toStateId?: unknown };
                        const from = stateName(details.fromStateId);
                        const to = stateName(details.toStateId);
                        phrase = e.action === 'WORK_ITEM_STATE_CHANGED' && from && to ? tActivity('activity.stateChangedFromTo', { from, to }) : tAction(e.action);
                        if (e.firmWait) {
                            // A close ends the wait, so its entry says both.
                            const ofFirm = firmWaitPhrase(tActivity, e.firmWait);
                            if (e.action === 'WORK_ITEM_WAITING_ON_CHANGED') phrase = ofFirm ?? phrase;
                            else if (e.firmWait.from) phrase = tActivity('activity.firmWaitEndedToo', { what: phrase, name: e.firmWait.from });
                        }
                    }
                    return (
                        <li key={`${e.kind}-${e.id}`} className="text-sm text-content-default">
                            {e.automation ? <AutomationActor automation={e.automation} /> : <span className="font-medium">{nameOf(e.actorUserId, e.byAgent)}</span>} {phrase}
                            <span className="text-content-muted"> · {formatDateTime(e.createdAt)}</span>
                            {e.kind === 'comment' && e.comment.body && <ItemRichText document={e.comment.body} askedAgent={e.comment.askedAgent} className="mt-1" />}
                            {e.kind === 'comment' && e.comment.drafted && <DraftedLine drafted={e.comment.drafted} />}
                        </li>
                    );
                })}
            </ol>
            {hasOlder && <Button variant="ghost" size="sm" text={tActivity('activity.older')} loading={loadingOlder} onClick={showOlder} />}
        </section>
    );
}

// ─── Relations ────────────────────────────────────────────────────────────

const RELATION_CHOICES = ['BLOCKS', 'BLOCKED_BY', 'RELATES', 'DUPLICATES'] as const;
type RelationChoice = (typeof RELATION_CHOICES)[number];

export function relationLabelKey(row: RelationRow, direction: 'outgoing' | 'incoming'): string {
    if (row.type === 'RELATES') return 'relation.relatesTo';
    if (row.type === 'BLOCKS') return direction === 'outgoing' ? 'relation.blocks' : 'relation.blockedBy';
    return direction === 'outgoing' ? 'relation.duplicates' : 'relation.duplicatedBy';
}

export function RelationsPanel({ workItemId, canEdit }: { workItemId: string; canEdit: boolean }) {
    const tRelations = useTranslations('modules.pm.workItems');
    const { data } = useWorkItemRelations(workItemId);
    const collab = useWorkItemCollab(workItemId);
    const [choice, setChoice] = useState<RelationChoice>('BLOCKS');
    const [other, setOther] = useState<{ id: string; label: string } | null>(null);
    const choiceOptions: ComboboxOption[] = RELATION_CHOICES.map((c) => ({ value: c, label: tRelations(`relation.choice.${c}`) }));
    const rows = [...(data?.outgoing ?? []).map((r) => ({ row: r, direction: 'outgoing' as const })), ...(data?.incoming ?? []).map((r) => ({ row: r, direction: 'incoming' as const }))];
    const add = async () => {
        if (!other) return;
        const ok = choice === 'BLOCKED_BY' ? await collab.addBlockedBy(other.id) : await collab.addRelation(choice, other.id);
        if (ok) setOther(null);
    };
    return (
        <section aria-labelledby={`relations-${workItemId}`} className="space-y-default">
            <Heading level={3} as="h2" id={`relations-${workItemId}`}>
                {tRelations('detail.relations')}
            </Heading>
            <ul className="space-y-tight" aria-label={tRelations('detail.relations')}>
                {rows.map(({ row, direction }) => (
                    <li key={row.id} className="flex items-center justify-between gap-tight text-sm">
                        <span>
                            <span className="text-content-muted">{tRelations(relationLabelKey(row, direction))}</span> {row.item.hidden ? tRelations('detail.hiddenItem') : `${row.item.key} ${row.item.title}`}
                        </span>
                        {canEdit && (
                            <Button
                                variant="ghost"
                                size="sm"
                                text={tRelations('detail.remove')}
                                aria-label={tRelations('detail.removeRelation', { key: row.item.hidden ? '' : row.item.key })}
                                onClick={() => collab.removeRelation(row, direction)}
                            />
                        )}
                    </li>
                ))}
            </ul>
            {data && rows.length === 0 && <p className="text-sm text-content-muted">{tRelations('detail.noRelations')}</p>}
            {canEdit && (
                <div className="flex flex-wrap items-center gap-tight">
                    <Combobox
                        selected={choiceOptions.find((o) => o.value === choice) ?? null}
                        setSelected={(o) => o && setChoice(o.value as RelationChoice)}
                        options={choiceOptions}
                        hideSearch
                        caret
                        buttonProps={{ 'aria-label': tRelations('detail.relationType') }}
                    />
                    <WorkItemPicker excludeId={workItemId} value={other} onChange={setOther} label={tRelations('detail.relatedItem')} />
                    <Button variant="secondary" text={tRelations('detail.addRelation')} disabled={!other} onClick={() => void add()} />
                </div>
            )}
        </section>
    );
}

// ─── Links ────────────────────────────────────────────────────────────────

export function LinksPanel({ workItemId, canEdit }: { workItemId: string; canEdit: boolean }) {
    const tLinks = useTranslations('modules.pm.workItems');
    const { data } = useWorkItemLinks(workItemId);
    const collab = useWorkItemCollab(workItemId);
    const tenantHref = useTenantHref();
    const [location, setLocation] = useState('');
    const [title, setTitle] = useState('');
    const add = async () => {
        const url = location.trim();
        if (!url) return;
        if (await collab.addLink(url, title.trim() || null)) {
            setLocation('');
            setTitle('');
        }
    };
    return (
        <section aria-labelledby={`links-${workItemId}`} className="space-y-default">
            <Heading level={3} as="h2" id={`links-${workItemId}`}>
                {tLinks('detail.links')}
            </Heading>
            <ul className="space-y-tight" aria-label={tLinks('detail.links')}>
                {(data ?? []).map((l) => {
                    // A page's link never shows an id: its title now, or that the reader may not see it (A26c).
                    const name = l.type === 'PAGE' ? (l.title ?? tLinks('detail.noAccessPage')) : l.title || l.location;
                    return (
                        <li key={l.id} className="flex items-center justify-between gap-tight text-sm">
                            {l.type !== 'PAGE' ? (
                                <TextLink external href={l.location} target="_blank" rel="noopener noreferrer nofollow" className="min-w-0">
                                    <span className="truncate">{name}</span>
                                </TextLink>
                            ) : l.access === 'read' ? (
                                <TextLink href={tenantHref(`/pm/pages/${encodeURIComponent(l.location)}`)} className="min-w-0">
                                    <span className="truncate">{name}</span>
                                </TextLink>
                            ) : (
                                <span className="text-content-muted">{name}</span>
                            )}
                            {canEdit && <Button variant="ghost" size="sm" text={tLinks('detail.remove')} aria-label={tLinks('detail.removeLink', { title: name })} onClick={() => collab.removeLink(l)} />}
                        </li>
                    );
                })}
            </ul>
            {data && data.length === 0 && <p className="text-sm text-content-muted">{tLinks('detail.noLinks')}</p>}
            {canEdit && (
                <div className="flex flex-wrap items-center gap-tight">
                    <Input aria-label={tLinks('detail.linkUrl')} placeholder={tLinks('detail.linkUrlPlaceholder')} value={location} onChange={(e) => setLocation(e.target.value)} maxLength={2_000} />
                    <Input aria-label={tLinks('detail.linkTitle')} placeholder={tLinks('detail.linkTitle')} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={500} />
                    <Button variant="secondary" text={tLinks('detail.addLink')} disabled={!location.trim()} onClick={() => void add()} />
                    <LinkPagePicker workItemId={workItemId} />
                </div>
            )}
        </section>
    );
}

// ─── Watchers ─────────────────────────────────────────────────────────────

export function WatchersPanel({ workItemId, projectId, canEdit }: { workItemId: string; projectId: string; canEdit: boolean }) {
    const tWatchers = useTranslations('modules.pm.workItems');
    const me = useCurrentUserId();
    const nameOf = useWhoWrote();
    const { data } = useWorkItemWatchers(workItemId);
    const collab = useWorkItemCollab(workItemId);
    const { data: lists } = useUsableRecipientLists(canEdit ? projectId : null);
    const watching = (data ?? []).some((w) => w.userId === me);
    return (
        <section aria-labelledby={`watchers-${workItemId}`} className="space-y-default">
            <div className="flex items-center justify-between gap-tight">
                <Heading level={3} as="h2" id={`watchers-${workItemId}`}>
                    {tWatchers('detail.watchers')}
                </Heading>
                <Button
                    id={`watch-toggle-${workItemId}`}
                    variant="secondary"
                    size="sm"
                    text={watching ? tWatchers('detail.unwatch') : tWatchers('detail.watch')}
                    onClick={() => (watching ? collab.removeWatcher(me, true) : void collab.watch(me, true))}
                />
            </div>
            <ul className="space-y-tight" aria-label={tWatchers('detail.watchers')}>
                {(data ?? []).map((w) => (
                    <li key={w.userId} className="flex items-center justify-between gap-tight text-sm">
                        <span>{nameOf(w.userId)}</span>
                        {canEdit && w.userId !== me && (
                            <Button variant="ghost" size="sm" text={tWatchers('detail.remove')} aria-label={tWatchers('detail.removeWatcher', { name: nameOf(w.userId) })} onClick={() => collab.removeWatcher(w.userId, false)} />
                        )}
                    </li>
                ))}
            </ul>
            {data && data.length === 0 && <p className="text-sm text-content-muted">{tWatchers('detail.noWatchers')}</p>}
            {canEdit && data && <AddMemberPicker projectId={projectId} label={tWatchers('detail.addWatcher')} exclude={data.map((w) => w.userId)} onAdd={(userId) => void collab.watch(userId, false)} />}
            {canEdit && (lists ?? []).length > 0 && (
                <Combobox
                    id={`watchers-recipient-list-${workItemId}`}
                    selected={null}
                    setSelected={(o) => {
                        const list = lists?.find((l) => l.id === o?.value);
                        if (list) void collab.addRecipientList(list);
                    }}
                    options={(lists ?? []).map((l) => ({ value: l.id, label: l.name }))}
                    caret
                    placeholder={tWatchers('detail.addRecipientList')}
                    searchPlaceholder={tWatchers('detail.searchRecipientLists')}
                    buttonProps={{ 'aria-label': tWatchers('detail.addRecipientList') }}
                />
            )}
        </section>
    );
}
