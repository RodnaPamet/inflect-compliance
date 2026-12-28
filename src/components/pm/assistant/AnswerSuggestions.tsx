'use client';

/**
 * What an answer of the assistant suggested changing in the PM module, where the
 * person asked for it (Islestone module 6.4c): each suggestion with the change it
 * would make and, under that, the decision; then how it was decided, with the way
 * to the item. The assistant sends ids alone. The change, who may decide it and
 * how it stands are read as the person (`GET /pm/suggestions`), and a decision is
 * the review queue's own (`usecases/pm/suggestions.ts`).
 *
 * Nothing here folds away: whoever can press Approve has the change above it
 * (`ModuleProposalReview`).
 *
 * Where nothing can be read (a server of the release before, a lost key), the
 * assistant's own note stands instead, which leads to the review queue.
 */
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';

import { ModuleProposalReview, useModuleProposalKind, type ProposalDecisionRefusal } from '@/components/agentic/ModuleProposalReview';
import { useProposalQueueHref } from '@/components/agentic/use-proposal-queue-href';
import { AnswerLink, type ModuleSuggestionsProps } from '@/components/assistant/answer-links';
import { MILESTONE_PATHS } from '@/components/pm/milestones/use-milestones';
import { useRefusalText } from '@/components/pm/work-items/data/use-field-sets';
import { memberLabel, useMembers } from '@/components/pm/work-items/data/use-work-config';
import { itemPaths } from '@/components/pm/work-items/data/use-work-item-collab';
import { useWorkItemCache } from '@/components/pm/work-items/data/work-item-cache';
import { TEXT_LINK_HIT_AREA } from '@/components/ui/text-link';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import type { ModuleProposalDecision } from '@/lib/modules/agent-proposal-view';
import { ApiClientError, pmSend } from '@/lib/pm/data/api-client';
import { SUGGESTIONS_MAX, type SuggestionDto, type SuggestionsDto } from '@/lib/pm/suggestions/types';
import { useTenantApiUrl, useTenantContext, useTenantHref } from '@/lib/tenant-context-provider';

/** When one approved without its change being confirmed is read again: its write may still run, as after an answer that was lost. */
const REREAD_MS = 5_000;

export function AnswerSuggestions({ ids, onFollow, fallback }: ModuleSuggestionsProps) {
    const tSays = useTranslations('modules.pm.assistant.suggestions');
    const asked = ids.slice(0, SUGGESTIONS_MAX);
    const { data, error, mutate } = useTenantSWR<SuggestionsDto>(`/pm/suggestions?ids=${asked.map(encodeURIComponent).join(',')}`);
    const queueHref = useProposalQueueHref();
    const apiUrl = useTenantApiUrl();
    const cache = useWorkItemCache();
    const refusalText = useRefusalText();
    /** The last one decided here, whose outcome takes the focus its button had. */
    const [decided, setDecided] = useState<string | null>(null);
    /** Why a decision was refused, for one that waits no longer and has no buttons left to say it under. */
    const [refused, setRefused] = useState<Readonly<Record<string, string>>>({});

    const unsure = data?.suggestions.some((s) => s.state === 'APPROVED' && !s.made) ?? false;
    useEffect(() => {
        if (!unsure) return undefined;
        const timer = setTimeout(() => void mutate(), REREAD_MS);
        return () => clearTimeout(timer);
    }, [unsure, mutate]);

    if (!data) return error ? fallback : <p className="text-xs text-content-muted">{tSays('loading')}</p>;

    const decide = async (id: string, decision: ModuleProposalDecision): Promise<ProposalDecisionRefusal | null> => {
        setDecided(id);
        try {
            const now = (await pmSend<SuggestionsDto>('POST', apiUrl(`/pm/suggestions/${encodeURIComponent(id)}/${decision}`))).suggestions;
            await mutate((held) => ({ suggestions: (held?.suggestions ?? []).flatMap((s) => (s.id === id ? now : [s])) }), { revalidate: false });
            if (decision === 'approve') {
                // The item may be open under the assistant, and in any list.
                cache.revalidateLists();
                const item = now[0]?.item;
                if (item) {
                    void cache.revalidateItem(item.id);
                    void cache.revalidatePath(itemPaths(item.id).comments);
                    void cache.revalidatePath(itemPaths(item.id).activity);
                }
                const project = now[0]?.project;
                if (project) void cache.revalidatePath(MILESTONE_PATHS.list(project.id));
            }
            return null;
        } catch (err) {
            // The answer may be lost and the decision made, or somebody else was first: how it stands is read, not guessed.
            const text = err instanceof ApiClientError ? refusalText(err, tSays('failed')) : tSays('answerLost');
            setRefused((held) => ({ ...held, [id]: text }));
            await mutate();
            return { error: err, text };
        }
    };

    const { suggestions } = data;
    // Waiting ones past the number one read opens, and ids past the number one read takes.
    const later = suggestions.filter((s) => s.state === 'WAITING' && !s.review).length + (ids.length - asked.length);
    const gone = asked.length - suggestions.length;
    return (
        <section aria-label={tSays('label')} className="space-y-tight" data-testid="pm-answer-suggestions">
            {suggestions.map((s) =>
                s.state !== 'WAITING' ? (
                    <Outcome key={s.id} suggestion={s} refused={refused[s.id]} takesFocus={decided === s.id} onFollow={onFollow} />
                ) : s.review ? (
                    <ModuleProposalReview
                        key={s.id}
                        proposal={s}
                        review={s.review}
                        from={tSays('from')}
                        mayDecide={s.mayDecide}
                        whoDecides={tSays('whoDecides')}
                        queueHref={queueHref(s.id)}
                        onDecide={(decision) => decide(s.id, decision)}
                    />
                ) : null,
            )}
            {later > 0 && <p className="text-xs text-content-muted">{tSays('more', { count: later })}</p>}
            {gone > 0 && <p className="text-xs text-content-muted">{tSays('gone', { count: gone })}</p>}
        </section>
    );
}

/** How one that waits no longer was decided, and the item it made or changed, or the project of a plan. */
function Outcome({ suggestion, refused, takesFocus, onFollow }: { suggestion: SuggestionDto; refused?: string; takesFocus: boolean; onFollow: () => void }) {
    const tOutcome = useTranslations('modules.pm.assistant.suggestions');
    const tItem = useTranslations('modules.pm.workItems.detail');
    const tenantHref = useTenantHref();
    const { state, decidedByUserId, decidedAt, made, item, project } = suggestion;
    const yours = useTenantContext().userId === decidedByUserId;
    const { byId, isLoading } = useMembers(decidedByUserId !== null && !yours);
    const box = useRef<HTMLDivElement>(null);
    useEffect(() => {
        // The button that was pressed is gone. A person who moved on meanwhile stays where they are.
        const active = document.activeElement;
        if (takesFocus && box.current && (active === null || active.contains(box.current))) box.current.focus();
    }, [takesFocus]);

    const kind = useModuleProposalKind(suggestion);
    const who = isLoading ? '…' : ((decidedByUserId && memberLabel(byId.get(decidedByUserId))) || tItem('formerMember'));
    const date = formatDateTime(decidedAt);
    const stands =
        state === 'APPROVED' || state === 'REJECTED'
            ? yours
                ? tOutcome(`yours.${state}`, { date })
                : tOutcome(`outcome.${state}`, { who, date })
            : state === 'EXPIRED' || state === 'HELD_BACK'
              ? tOutcome(`outcome.${state}`)
              : // What an agent wrote by itself has no asker, so none is ever read here.
                null;
    return (
        <div ref={box} tabIndex={-1} data-testid={`pm-suggestion-${suggestion.id}`} data-state={state} className="space-y-1 rounded-md border border-border-subtle p-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-border-focus">
            <p className="text-xs text-content-muted">{kind}</p>
            <p className="wrap-anywhere text-content-default">{stands}</p>
            {state === 'APPROVED' && !made && (
                <p className="wrap-anywhere text-content-warning">
                    {tOutcome('unconfirmed')} {refused}
                </p>
            )}
            {state === 'APPROVED' && item && (
                <AnswerLink href={tenantHref(`/pm/work-items/${encodeURIComponent(item.key)}`)} onFollow={onFollow} className={`block ${TEXT_LINK_HIT_AREA}`}>
                    <span className="font-mono text-xs">{item.key}</span> {item.title}
                </AnswerLink>
            )}
            {state === 'APPROVED' && project && (
                <AnswerLink href={tenantHref(`/pm/projects/${encodeURIComponent(project.keyPrefix)}`)} onFollow={onFollow} className={`block ${TEXT_LINK_HIT_AREA}`}>
                    <span className="font-mono text-xs">{project.keyPrefix}</span> {project.name}
                </AnswerLink>
            )}
        </div>
    );
}
