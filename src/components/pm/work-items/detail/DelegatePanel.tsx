'use client';

/**
 * A PM work item's agent sessions on its Overview (Islestone module 6.3b;
 * Islestone's ADR 0003): the session at work, or the last one, with everything
 * the agent and people wrote in it, in order; a box to answer it; stopping it,
 * handing the item over again, taking the agent off; and the earlier sessions.
 * Of an agent that runs here (6.3c2) it says what its run is doing, leads whoever
 * may open agent runs to it, and says why one could not start or how it ended.
 *
 * An agent's words are shown as text, never as markup, and its name stands
 * beside each. A person's words written in a comment (6.3d) lead back to it. What
 * the reader may do is the server's answer (`affordances`).
 * An item no agent ever worked on shows nothing. `LazyDelegatePanel` in the
 * detail loads it apart from the page.
 */
import { Heading } from '@inflect/ui/components/ui/typography';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useId, useRef, useState, type FormEvent } from 'react';

import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { ShadedRow } from '@/components/ui/shaded-row';
import { TextButton } from '@/components/ui/text-link';
import { Textarea } from '@/components/ui/textarea';
import { mayReadAgentActivity } from '@/lib/permissions';
import { delegateDoing, delegateTextMax } from '@/lib/pm/delegate/doing';
import type { DelegateEntryDto, DelegateSessionDto, LiveDelegateStatus } from '@/lib/pm/delegate/types';
import { isClosedCategory } from '@/lib/pm/work-items/field-sets';
import type { WorkItemDetailData } from '@/lib/pm/work-items/types';
import { usePermissions, useTenantHref } from '@/lib/tenant-context-provider';

import { DelegateMark } from '../badges';
import { useDelegateOptions, useDelegateWrites, useRereadWhileRunning, useWorkItemDelegate, type DelegateWriteResult } from '../data/use-delegate';
import { memberLabel, useMembers, useWorkConfig } from '../data/use-work-config';
import { ARRIVAL_CLASS, useArrival } from './arrive';
import { HandOverDialog } from './HandOverDialog';

function useNames() {
    const tNames = useTranslations('modules.pm.workItems');
    const { byId } = useMembers();
    return {
        person: (userId: string | null) => (userId ? memberLabel(byId.get(userId)) : null) ?? tNames('detail.formerMember'),
        agent: (session: DelegateSessionDto) => session.agent.name ?? tNames('delegateList.removedAgent'),
    };
}

/** That a person's words were written in a comment (6.3d), and the way back to it while it is there. */
function FromComment({ entry: { commentId, commentDeleted }, onOpen }: { entry: DelegateEntryDto; onOpen?: (commentId: string) => void }) {
    const tFrom = useTranslations('modules.pm.workItems.delegate');
    if (!commentId) return null;
    if (commentDeleted) return <span>{tFrom('inDeletedComment')}</span>;
    return (
        <>
            <span>{tFrom('inComment')}</span>
            {onOpen && <TextButton onClick={() => onOpen(commentId)}>{tFrom('openComment')}</TextButton>}
        </>
    );
}

/** One entry: who wrote it, what it is, when, and its text. */
function Entry({ entry, session, onOpenComment }: { entry: DelegateEntryDto; session: DelegateSessionDto; onOpenComment?: (commentId: string) => void }) {
    const tEntry = useTranslations('modules.pm.workItems.delegate');
    const names = useNames();
    const tenantHref = useTenantHref();
    const mayOpenProposal = mayReadAgentActivity(usePermissions().admin);
    return (
        <ShadedRow as="li" padding="sm" className="space-y-1">
            <p className="flex flex-wrap gap-tight text-xs text-content-muted">
                <span className="font-medium text-content-default">{entry.seq === 1 && session.startedByRule ? tEntry('byRule') : entry.authorUserId ? names.person(entry.authorUserId) : names.agent(session)}</span>
                {entry.kind !== 'PROMPT' && <span>{tEntry(`kind.${entry.kind}`)}</span>}
                <span>{formatDateTime(entry.createdAt)}</span>
                <FromComment entry={entry} onOpen={onOpenComment} />
            </p>
            <p className="wrap-anywhere whitespace-pre-wrap text-sm">{entry.text}</p>
            {entry.proposalId &&
                (mayOpenProposal ? (
                    <Link href={tenantHref(`/agents/proposals?proposal=${encodeURIComponent(entry.proposalId)}`)} className="text-sm underline">
                        {tEntry('openProposal')}
                    </Link>
                ) : (
                    <p className="text-xs text-content-muted">{tEntry('withProposal')}</p>
                ))}
        </ShadedRow>
    );
}

function Entries({ session, onOpenComment }: { session: DelegateSessionDto; onOpenComment?: (commentId: string) => void }) {
    const tEntries = useTranslations('modules.pm.workItems.delegate');
    const names = useNames();
    return (
        <>
            {session.earlierEntries > 0 && <p className="text-xs text-content-muted">{tEntries('earlierEntries', { count: session.earlierEntries })}</p>}
            {session.entries.length > 0 && (
                <ol className="space-y-tight" aria-label={tEntries('entriesOf', { agent: names.agent(session) })}>
                    {session.entries.map((entry) => (
                        <Entry key={entry.id} entry={entry} session={session} onOpenComment={onOpenComment} />
                    ))}
                </ol>
            )}
        </>
    );
}

/**
 * The answer to a question, or a further word. The text stays in the box until
 * it is sent. An agent that runs here has one run at a time, so what is written
 * while it works is read when that run ends, and the box says so.
 */
function MessageForm({ asked, session, onSend }: { asked: boolean; session: DelegateSessionDto; onSend: (text: string) => Promise<DelegateWriteResult> }) {
    const tForm = useTranslations('modules.pm.workItems.delegate');
    const [text, setText] = useState('');
    const [error, setError] = useState<string | null>(null);
    const [sending, setSending] = useState(false);
    const max = delegateTextMax(session.runsHere);
    const submit = async (e: FormEvent) => {
        e.preventDefault();
        if (!text.trim()) return;
        setSending(true);
        const failure = await onSend(text);
        setSending(false);
        setError(failure);
        if (!failure) setText('');
    };
    return (
        <form onSubmit={submit} className="space-y-tight">
            <FormField label={asked ? tForm('answer') : tForm('message')} description={session.run && !asked ? `${tForm('readsLater')} ${tForm('textMax', { max })}` : tForm('textMax', { max })}>
                <Textarea id="pm-delegate-message" rows={3} maxLength={max} value={text} onChange={(e) => setText(e.target.value)} />
            </FormField>
            {error && (
                <p role="alert" className="text-sm text-content-error">
                    {error}
                </p>
            )}
            <Button id="pm-delegate-send-btn" type="submit" variant={asked ? 'primary' : 'secondary'} size="sm" text={tForm('send')} disabled={!text.trim()} loading={sending} />
        </form>
    );
}

/** Who handed the item over, and when: a person, or a rule (6.3d) and with whose rights, since that person did nothing then. */
function HandedOver({ session }: { session: DelegateSessionDto }) {
    const tHanded = useTranslations('modules.pm.workItems.delegate');
    const by = { who: useNames().person(session.startedByUserId), date: formatDateTime(session.createdAt) };
    const rule = session.startedByRule;
    return <p className="text-xs text-content-muted">{!rule ? tHanded('handedOver', by) : rule.name ? tHanded('handedOverByRule', { rule: rule.name, ...by }) : tHanded('handedOverByARule', by)}</p>;
}

/** What the session's runs here have used of the budgets that count them (6.3f); of an agent that runs elsewhere nothing is known. */
function TokensUsed({ session }: { session: DelegateSessionDto }) {
    const tTokens = useTranslations('modules.pm.workItems.delegate');
    return session.tokensUsed ? <p className="text-xs text-content-muted">{tTokens('tokensUsed', { tokens: session.tokensUsed })}</p> : null;
}

/** What a run's state means for whoever reads it, where the badge's word is not enough. */
const NOTED = ['WAITING_FOR_APPROVAL', 'PAUSED', 'BUSY'] as const;

/** An earlier session, on the page. */
const sessionElementId = (sessionId: string) => `pm-delegate-session-${sessionId}`;

export function DelegatePanel({
    item,
    arriveAt = null,
    onArrived,
    onOpenComment,
}: {
    item: WorkItemDetailData;
    /** The session the person asked to see, from the comment that asked its agent (6.3d). */
    arriveAt?: string | null;
    onArrived?: () => void;
    onOpenComment?: (commentId: string) => void;
}) {
    const tPanel = useTranslations('modules.pm.workItems.delegate');
    const read = useWorkItemDelegate(item.id);
    useRereadWhileRunning(read);
    const { data, error } = read;
    const writes = useDelegateWrites(item.id);
    const names = useNames();
    const tenantHref = useTenantHref();
    const mayAssign = useWorkConfig().affordances.assign;
    const headingId = useId();
    const [handingOver, setHandingOver] = useState(false);
    const panel = useRef<HTMLElement>(null);
    // A session just begun may not be in the read the page had, so one that is not there waits for the read under way.
    const settled = data && (!read.isValidating || data.sessions.some((s) => s.id === arriveAt)) ? data : null;
    useArrival(
        arriveAt,
        settled,
        (id) => {
            const before = document.getElementById(sessionElementId(id));
            if (!(before instanceof HTMLDetailsElement)) return panel.current;
            before.open = true;
            return before.querySelector('summary');
        },
        onArrived,
    );

    const [latest, ...earlier] = data?.sessions ?? [];
    const mayHandOverAgain = latest !== undefined && latest.endedAt !== null && data?.affordances.delegate === true && data.delegate?.ready === true && !isClosedCategory(item.stateCategory);
    // The agent may have come to run here since its last session, or no longer does.
    const again = useDelegateOptions(mayHandOverAgain).find((a) => a.id === data?.delegate?.id);
    if (!latest) return error && item.delegate ? <p role="alert">{tPanel('loadFailed')}</p> : null;

    const { delegate, affordances } = data!;
    const live = latest.endedAt === null;
    const asks = latest.status === 'AWAITING_INPUT';
    const doing = delegateDoing(latest);
    const noted = NOTED.find((state) => state === doing);
    const endLine = (s: DelegateSessionDto) => {
        if (!s.endReason) return '';
        const ended = tPanel(`ended.${s.endReason}`, { date: formatDateTime(s.endedAt), who: names.person(s.endedByUserId) });
        return s.endReason === 'NOT_STARTED' && s.startRefusal ? `${ended}. ${tPanel(`notStarted.${s.startRefusal}`)}` : ended;
    };

    return (
        <section ref={panel} aria-labelledby={headingId} className={`space-y-default ${ARRIVAL_CLASS}`} data-testid="pm-delegate-panel">
            <div className="space-y-tight">
                <Heading level={3} as="h2" id={headingId}>
                    {tPanel('title')}
                </Heading>
                <div className="text-sm">
                    <DelegateMark delegate={{ agentId: latest.agent.id, name: latest.agent.name, status: live ? (latest.status as LiveDelegateStatus) : null }} doing={doing} />
                </div>
                <HandedOver session={latest} />
                <TokensUsed session={latest} />
                {!live && <p className="text-sm text-content-muted">{endLine(latest)}</p>}
                {!live && delegate && !delegate.ready && <p className="text-sm text-content-muted">{tPanel('notReady')}</p>}
                {asks && (
                    <p role="status" className="text-sm text-content-warning">
                        {tPanel('waits', { agent: names.agent(latest) })}
                    </p>
                )}
                {noted && (
                    <p role="status" className={noted === 'BUSY' ? 'text-sm text-content-muted' : 'text-sm text-content-warning'}>
                        {tPanel(`runNote.${noted}`, { agent: names.agent(latest) })}
                    </p>
                )}
                {latest.run?.id && (
                    <p>
                        <Link href={tenantHref(`/agents/runs/${encodeURIComponent(latest.run.id)}`)} className="text-sm underline">
                            {tPanel('openRun')}
                        </Link>
                    </p>
                )}
            </div>
            <Entries session={latest} onOpenComment={onOpenComment} />
            {live && affordances.steer && <MessageForm key={latest.id} asked={asks} session={latest} onSend={writes.send} />}
            <div className="flex flex-wrap gap-tight">
                {live && affordances.steer && <Button id="pm-delegate-stop-btn" variant="secondary" size="sm" text={tPanel('stop')} onClick={() => void writes.stop()} />}
                {mayHandOverAgain && <Button id="pm-delegate-again-btn" variant="secondary" size="sm" text={tPanel('handOverAgain')} onClick={() => setHandingOver(true)} />}
                {/* Somebody who may hand work over takes the agent off in the properties; the item's assignee does it here. */}
                {delegate && affordances.steer && !affordances.delegate && <Button id="pm-delegate-off-btn" variant="ghost" size="sm" text={tPanel('takeOff')} onClick={() => void writes.takeOff(item.version)} />}
            </div>
            {earlier.length > 0 && (
                <div className="space-y-tight">
                    <Heading level={3}>{tPanel('earlierSessions')}</Heading>
                    {earlier.map((session) => (
                        <details key={session.id} id={sessionElementId(session.id)} className="rounded-md border border-border-subtle p-2">
                            <summary className="cursor-pointer text-sm">
                                {names.agent(session)}: {endLine(session)}
                            </summary>
                            <div className="mt-2 space-y-tight">
                                <TokensUsed session={session} />
                                <Entries session={session} onOpenComment={onOpenComment} />
                            </div>
                        </details>
                    ))}
                </div>
            )}
            {handingOver && delegate && (
                <HandOverDialog
                    agentName={delegate.name ?? names.agent(latest)}
                    runsHere={again?.runsHere ?? latest.runsHere}
                    stops={null}
                    unassigned={item.assigneeId === null && mayAssign}
                    onClose={() => setHandingOver(false)}
                    onHandOver={(text) => writes.handOver(item.version, delegate.id, text)}
                />
            )}
        </section>
    );
}
