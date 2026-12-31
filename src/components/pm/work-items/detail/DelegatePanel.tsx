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
 *
 * What an agent proposed says beside its entry how it stands (6.3e). One that
 * waits is shown before the entries, whichever session it is from, with what it
 * would change: the item's assignee decides it here, and everybody else reads
 * it. That section is always open, never inside an earlier session's fold,
 * since the control to approve stands under what it approves.
 *
 * An item no agent ever worked on shows nothing. `LazyDelegatePanel` in the
 * detail loads it apart from the page.
 */
import { Heading } from '@inflect/ui/components/ui/typography';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { useTranslations } from 'next-intl';
import dynamic from 'next/dynamic';
import { useId, useRef, useState, type FormEvent } from 'react';

import { useProposalQueueHref } from '@/components/agentic/use-proposal-queue-href';
import Link from '@/components/pm/links';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { ShadedRow } from '@/components/ui/shaded-row';
import { TextButton } from '@/components/ui/text-link';
import { Textarea } from '@/components/ui/textarea';
import { agentStart, delegateDoing, delegateTextMax } from '@/lib/pm/delegate/doing';
import { PROPOSAL_SAID, type DelegateEntryDto, type DelegateProposalDto, type DelegateSessionDto, type LiveDelegateStatus } from '@/lib/pm/delegate/types';
import { isClosedCategory } from '@/lib/pm/work-items/field-sets';
import type { WorkItemDetailData } from '@/lib/pm/work-items/types';
import { useTenantHref } from '@/lib/tenant-context-provider';

import { DelegateMark } from '../badges';
import { useDelegateOptions, useDelegateWrites, useRereadWhileRunning, useWorkItemDelegate, type DelegateWriteResult } from '../data/use-delegate';
import { memberLabel, useMembers, useWorkConfig } from '../data/use-work-config';
import { ARRIVAL_CLASS, useArrival } from './arrive';
import { HandOverDialog } from './HandOverDialog';

/** Loaded once something waits: an item's page seldom shows one. */
const ModuleProposalReview = dynamic(() => import('@/components/agentic/ModuleProposalReview').then((m) => m.ModuleProposalReview), { ssr: false });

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

/** How what an entry proposed stands (6.3e). One this read does not answer for keeps the sentence that holds for every one. */
function ProposalLine({ proposalId, proposal }: { proposalId: string; proposal: DelegateProposalDto | undefined }) {
    const tLine = useTranslations('modules.pm.workItems.delegate');
    const names = useNames();
    const href = useProposalQueueHref()(proposalId);
    const says = !proposal
        ? tLine('withProposal')
        : tLine(`proposal.${proposal.state}`, {
              who: names.person(proposal.state === 'AUTOMATIC' ? proposal.madeForUserId : proposal.decidedByUserId),
              date: formatDateTime(proposal.decidedAt),
          });
    return (
        <p className="flex flex-wrap gap-tight text-xs text-content-muted">
            <span>{says}</span>
            {href && (
                <Link href={href} className="underline">
                    {tLine('openProposal')}
                </Link>
            )}
        </p>
    );
}

type Proposals = readonly DelegateProposalDto[];

/** Which of the server's own sentences about a proposal this is (`PROPOSAL_SAID`); undefined for words an agent or a person wrote. */
const saidByServer = ({ proposalId, text }: DelegateEntryDto) =>
    proposalId === null ? undefined : (Object.keys(PROPOSAL_SAID) as Array<keyof typeof PROPOSAL_SAID>).find((key) => PROPOSAL_SAID[key] === text);

/** One entry: who wrote it, what it is, when, and its text. */
function Entry({ entry, session, proposals, onOpenComment }: { entry: DelegateEntryDto; session: DelegateSessionDto; proposals: Proposals; onOpenComment?: (commentId: string) => void }) {
    const tEntry = useTranslations('modules.pm.workItems.delegate');
    const names = useNames();
    const said = saidByServer(entry);
    return (
        <ShadedRow as="li" padding="sm" className="space-y-1">
            <p className="flex flex-wrap gap-tight text-xs text-content-muted">
                <span className="font-medium text-content-default">{entry.seq === 1 && session.startedByRule ? tEntry('byRule') : entry.authorUserId ? names.person(entry.authorUserId) : names.agent(session)}</span>
                {entry.kind !== 'PROMPT' && <span>{tEntry(`kind.${entry.kind}`)}</span>}
                <span>{formatDateTime(entry.createdAt)}</span>
                <FromComment entry={entry} onOpen={onOpenComment} />
            </p>
            <p className="wrap-anywhere whitespace-pre-wrap text-sm">{said ? tEntry(`said.${said}`) : entry.text}</p>
            {entry.unknownKeys && entry.unknownKeys.length > 0 && (
                <p className="wrap-anywhere text-xs text-content-muted">{tEntry('unknownKeys', { keys: entry.unknownKeys.join(', ') })}</p>
            )}
            {entry.proposalId && <ProposalLine proposalId={entry.proposalId} proposal={proposals.find((p) => p.id === entry.proposalId)} />}
        </ShadedRow>
    );
}

function Entries({ session, proposals, onOpenComment }: { session: DelegateSessionDto; proposals: Proposals; onOpenComment?: (commentId: string) => void }) {
    const tEntries = useTranslations('modules.pm.workItems.delegate');
    const names = useNames();
    return (
        <>
            {session.earlierEntries > 0 && <p className="text-xs text-content-muted">{tEntries('earlierEntries', { count: session.earlierEntries })}</p>}
            {session.entries.length > 0 && (
                <ol className="space-y-tight" aria-label={tEntries('entriesOf', { agent: names.agent(session) })}>
                    {session.entries.map((entry) => (
                        <Entry key={entry.id} entry={entry} session={session} proposals={proposals} onOpenComment={onOpenComment} />
                    ))}
                </ol>
            )}
        </>
    );
}

/** What waits for a person, of every session shown (6.3e): what each would change, and the item's assignee's decision on it. */
function WaitingProposals({
    waiting,
    sessions,
    mayDecide,
    onDecide,
}: {
    waiting: Proposals;
    sessions: readonly DelegateSessionDto[];
    mayDecide: boolean;
    onDecide: ReturnType<typeof useDelegateWrites>['decide'];
}) {
    const tWaiting = useTranslations('modules.pm.workItems.delegate');
    const names = useNames();
    const queueHref = useProposalQueueHref();
    const headingId = useId();
    const shown = waiting.flatMap(({ review, ...proposal }) => (review ? [{ ...proposal, review }] : []));
    return (
        <section aria-labelledby={headingId} className="space-y-tight">
            <Heading level={3} id={headingId}>
                {tWaiting('proposals')}
            </Heading>
            {shown.map((p) => {
                const session = sessions.find((s) => s.id === p.sessionId);
                return (
                    <ModuleProposalReview
                        key={p.id}
                        proposal={p}
                        review={p.review}
                        from={tWaiting('proposedBy', { agent: session ? names.agent(session) : '-' })}
                        mayDecide={mayDecide}
                        whoDecides={tWaiting('assigneeDecides')}
                        queueHref={queueHref(p.id)}
                        onDecide={(decision) => onDecide(p.id, decision)}
                    />
                );
            })}
            {waiting.length > shown.length && <p className="text-xs text-content-muted">{tWaiting('moreProposals', { count: waiting.length - shown.length })}</p>}
        </section>
    );
}

/**
 * The answer to a question, or a further word. The text stays in the box until
 * it is sent. An agent that runs here has one run at a time, so what is written
 * while it works is read when that run ends, and the box says so. Where the
 * plan's AI is used up for the month the answer would start nothing (8.1c).
 */
function MessageForm({ asked, session, monthUsedUp, onSend }: { asked: boolean; session: DelegateSessionDto; monthUsedUp: boolean; onSend: (text: string) => Promise<DelegateWriteResult> }) {
    const tForm = useTranslations('modules.pm.workItems.delegate');
    const [text, setText] = useState('');
    const [error, setError] = useState<string | null>(null);
    const [sending, setSending] = useState(false);
    const max = delegateTextMax(session.runsHere);
    const agent = useNames().agent(session);
    // A run the guard stopped does not end by itself, and stopping it ends the session.
    const readsWhen = !session.run || asked ? null : session.run.state === 'HELD_BY_GUARD' ? tForm('readsIfResumed', { agent }) : tForm('readsLater');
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
            {monthUsedUp && <p className="text-sm text-content-warning">{tForm('startsNextMonth', { agent })}</p>}
            <FormField label={asked ? tForm('answer') : tForm('message')} description={readsWhen ? `${readsWhen} ${tForm('textMax', { max })}` : tForm('textMax', { max })}>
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
const NOTED = ['WAITING_FOR_APPROVAL', 'HELD_BY_GUARD', 'PAUSED', 'BUSY'] as const;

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
    // A container of the release before answers without them.
    const proposals = data!.proposals ?? [];
    const waiting = proposals.filter((p) => p.state === 'WAITING');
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
                        {noted === 'HELD_BY_GUARD' && affordances.steer && affordances.delegate && ` ${tPanel('stopAfterGuard')}`}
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
            {waiting.length > 0 && <WaitingProposals waiting={waiting} sessions={data!.sessions} mayDecide={affordances.decide === true} onDecide={writes.decide} />}
            <Entries session={latest} proposals={proposals} onOpenComment={onOpenComment} />
            {live && affordances.steer && <MessageForm key={latest.id} asked={asks} session={latest} monthUsedUp={data!.monthUsedUp === true} onSend={writes.send} />}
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
                                <Entries session={session} proposals={proposals} onOpenComment={onOpenComment} />
                            </div>
                        </details>
                    ))}
                </div>
            )}
            {handingOver && delegate && (
                <HandOverDialog
                    agentName={delegate.name ?? names.agent(latest)}
                    starts={agentStart(again ?? latest)}
                    stops={null}
                    unassigned={item.assigneeId === null && mayAssign}
                    onClose={() => setHandingOver(false)}
                    onHandOver={(text) => writes.handOver(item.version, delegate.id, text)}
                />
            )}
        </section>
    );
}
