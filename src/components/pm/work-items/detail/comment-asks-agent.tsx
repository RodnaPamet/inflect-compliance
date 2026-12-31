'use client';

/**
 * Asking an agent in a comment on a work item (Islestone module 6.3d): the box a
 * new comment is written in, whose `@` list offers the agents after the people to
 * whoever may hand the item to one, and which says what will follow before the
 * comment is posted; and the line under a posted comment that leads to the agent
 * session it is answered in.
 *
 * The agents are read when a person first writes an `@`, never with the page.
 * What the box says is the page's own reading: the server decides again when the
 * comment is posted, and one it refuses stays in the box.
 */
import { useTranslations } from 'next-intl';
import { useCallback, useMemo, useState } from 'react';

import { useIsGuest } from '@/components/guest/guest-view';
import { TextButton } from '@/components/ui/text-link';
import { agentStart, type AgentStart } from '@/lib/pm/delegate/doing';
import type { AskedAgent, DelegateOption, WorkItemDelegateDto } from '@/lib/pm/delegate/types';
import type { ItemTextDocument } from '@/lib/pm/item-text';
import { agentIdsOf } from '@/lib/pm/mention-token';
import { isClosedCategory } from '@/lib/pm/work-items/field-sets';
import type { WorkItemDetailData } from '@/lib/pm/work-items/types';

import { ItemTextBox } from '../../item-text/ItemTextBox';
import { useDelegateOptions, useWorkItemDelegate } from '../data/use-delegate';
import { useWorkConfig } from '../data/use-work-config';

/** What a comment's agent depends on: the item, who answers for it and whether it is open. */
export type AskingItem = Pick<WorkItemDetailData, 'id' | 'projectId' | 'assigneeId' | 'stateCategory'>;

const NONE: readonly string[] = [];
const SAYS_WHEN = { NOW: 'startsWhenPosted', NEXT_MONTH: 'startsNextMonth', ELSEWHERE: 'picksUpComment' } as const satisfies Record<AgentStart, string>;

/** What posting the comment will do with the agent it names: said as it is named, and again when that changes. */
function AskNote({ item, named, agent, delegate }: { item: AskingItem; named: readonly string[]; agent: DelegateOption | undefined; delegate: WorkItemDelegateDto | undefined }) {
    const tNote = useTranslations('modules.pm.workItems');
    const mayAssign = useWorkConfig().affordances.assign;
    const latest = delegate?.sessions[0];
    const live = latest && latest.endedAt === null ? latest : null;
    const follows = (): Array<{ text: string; warns?: boolean }> => {
        const [agentId, another] = named;
        if (agentId === undefined) return [];
        if (another !== undefined) return [{ text: tNote('delegate.oneAgent'), warns: true }];
        if (live) {
            const at = { agent: live.agent.name ?? tNote('delegateList.removedAgent') };
            if (live.agent.id !== agentId) return [{ text: tNote('delegate.held', at), warns: true }];
            if (live.run?.state === 'HELD_BY_GUARD') return [{ text: tNote('delegate.readsIfResumed', at), warns: true }];
            return [{ text: tNote('delegate.getsComment', at) }, ...(live.run ? [{ text: tNote('delegate.readsLater') }] : [])];
        }
        if (!agent) return [{ text: tNote('delegate.notReady'), warns: true }];
        const when = agentStart(agent);
        const starts = { text: tNote(`delegate.${SAYS_WHEN[when]}`, { agent: agent.name }), warns: when === 'NEXT_MONTH' };
        if (item.assigneeId !== null) return [starts];
        return mayAssign ? [starts, { text: tNote('delegate.becomesAssignee') }] : [{ text: tNote('delegate.needsAssignee'), warns: true }];
    };
    const lines = follows();
    return (
        // Always there, so a screen reader hears what is put in it.
        <div role="status" className={lines.length > 0 ? 'space-y-1 text-sm' : undefined} data-testid="pm-comment-ask-note">
            {lines.map(({ text, warns }) => (
                <p key={text} className={warns ? 'text-content-warning' : undefined}>
                    {text}
                </p>
            ))}
        </div>
    );
}

export function NewCommentText({ item, draft, onChange, onSubmit }: { item: AskingItem; draft: ItemTextDocument | null; onChange: (doc: ItemTextDocument) => void; onSubmit: () => void }) {
    const tComment = useTranslations('modules.pm.workItems');
    const { data: delegate } = useWorkItemDelegate(item.id);
    const may = delegate?.affordances.delegate === true && !isClosedCategory(item.stateCategory);
    const [wanted, setWanted] = useState(false);
    const want = useCallback(() => setWanted(true), []);
    const options = useDelegateOptions(may && wanted);
    const agents = useMemo(() => options.map((o) => ({ id: o.id, label: o.name })), [options]);
    const named = useMemo(() => (draft ? agentIdsOf(draft) : NONE), [draft]);
    return (
        <div className="space-y-tight">
            <ItemTextBox
                projectId={item.projectId}
                id={`comment-input-${item.id}`}
                initial={null}
                onChange={onChange}
                onSubmit={onSubmit}
                agents={agents}
                onAgentsWanted={may ? want : undefined}
                label={tComment('detail.commentPlaceholder')}
                placeholder={tComment('detail.commentPlaceholder')}
                autoFocus
            />
            {may && <AskNote item={item} named={named} agent={options.find((o) => o.id === named[0])} delegate={delegate} />}
        </div>
    );
}

/** Whom a posted comment asked, and the way to where the agent answers. */
export function AskedLine({ asked, onOpenSession }: { asked: AskedAgent; onOpenSession?: (sessionId: string) => void }) {
    const tAsked = useTranslations('modules.pm.workItems.delegate');
    // A guest is told that an agent was asked, and not which (8.4f).
    const guest = useIsGuest();
    return (
        <p className="flex flex-wrap items-center gap-tight text-xs text-content-muted">
            <span>{asked.name ? tAsked('asked', { agent: asked.name }) : tAsked(guest ? 'askedAnAgent' : 'askedRemoved')}</span>
            {onOpenSession && <TextButton onClick={() => onOpenSession(asked.sessionId)}>{tAsked('openSession')}</TextButton>}
        </p>
    );
}
