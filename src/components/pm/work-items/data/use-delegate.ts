'use client';

/**
 * A PM work item's agent and its sessions on the item's page (Islestone module
 * 6.3b): the read (`GET …/pm/work-items/:id/delegate`, one SWR key the page and
 * the sheet share, read again by the `delegate` part notice as the agent works)
 * and every write a person makes there. Each write is answered with the fresh
 * delegate, which replaces the cached one. What the page offers comes from the
 * answer's `affordances`; nothing here decides who may.
 *
 * An agent that runs here is read again at a slow beat too while it works
 * (6.3c2, `useRereadWhileRunning`).
 *
 * Handing over and taking off name the item's version, so a person never
 * replaces an agent somebody else has put on the item meanwhile.
 */
import { useTranslations } from 'next-intl';
import { useEffect, useMemo } from 'react';

import { useToast } from '@/components/ui/hooks';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import type { ModuleProposalDecision } from '@/lib/modules/agent-proposal-view';
import { ApiClientError, pmSend } from '@/lib/pm/data/api-client';
import { delegateDoing } from '@/lib/pm/delegate/doing';
import type { DelegateOption, WorkItemDelegateDto } from '@/lib/pm/delegate/types';
import type { WorkItemDetailData } from '@/lib/pm/work-items/types';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

import { DELEGATES_IN_USE_PATH } from './use-delegates-in-use';
import { useRefusalText } from './use-field-sets';
import { itemPaths } from './use-work-item-collab';
import { toRow } from './use-work-item-mutations';
import { useWorkItemCache, workItemDetailPath } from './work-item-cache';

/** The delegate's path under the item (tenant-relative). */
export const delegatePath = (itemId: string) => `${workItemDetailPath(itemId)}/delegate`;

export function useWorkItemDelegate(itemId: string) {
    return useTenantSWR<WorkItemDelegateDto>(delegatePath(itemId));
}

/** How often the item's page reads an agent that runs here again: one at work, and one that waits for a person or a place. */
export const RUN_REREAD_MS = { atWork: 10_000, waiting: 60_000 } as const;

/**
 * Read the delegate again while its agent runs here and is not waiting for an
 * answer. What the session itself goes through (an entry, a question, its end)
 * is told by the `delegate` part notice, whoever wrote it, a job too. That its
 * run began, waits for an approval or was paused is the engine's own, which
 * tells the module nothing, so only a read finds it. A hidden tab, an ended
 * session and a read that failed are left alone. A timer of its own: SWR asks a
 * function `refreshInterval` only when it mounts, before the first answer.
 */
export function useRereadWhileRunning({ data, error, mutate }: Pick<ReturnType<typeof useWorkItemDelegate>, 'data' | 'error' | 'mutate'>) {
    const latest = data?.sessions[0];
    const doing = latest ? delegateDoing(latest) : null;
    const running = latest?.runsHere === true && latest.endedAt === null && latest.status !== 'AWAITING_INPUT' && !error;
    const every = !running ? 0 : doing === 'STARTING' || doing === 'WORKING' ? RUN_REREAD_MS.atWork : RUN_REREAD_MS.waiting;
    useEffect(() => {
        if (every === 0) return;
        const timer = setInterval(() => {
            if (!document.hidden) void mutate();
        }, every);
        return () => clearInterval(timer);
    }, [every, mutate]);
}

const NO_OPTIONS: readonly DelegateOption[] = [];

/** The agents an item can be handed to now; read only for a person who may hand one over. */
export function useDelegateOptions(may: boolean): readonly DelegateOption[] {
    return useTenantSWR<{ items: DelegateOption[] }>(may ? '/pm/delegates' : null).data?.items ?? NO_OPTIONS;
}

/** A write's outcome: null when it was saved, else the sentence to show. */
export type DelegateWriteResult = string | null;

export function useDelegateWrites(itemId: string) {
    const cache = useWorkItemCache();
    const apiUrl = useTenantApiUrl();
    const toast = useToast();
    const tWrites = useTranslations('modules.pm.workItems.delegate');
    const refusalText = useRefusalText();

    return useMemo(() => {
        const path = delegatePath(itemId);
        const url = (sub = '') => apiUrl(`${path}${sub}`);

        /** The item (its assignee, its version, its row in every list) and what is read beside it. */
        async function readAgain() {
            const fresh = (await cache.revalidateItem(itemId)) as WorkItemDetailData | undefined;
            if (fresh) cache.applyRow(toRow(fresh));
            void cache.revalidatePath(itemPaths(itemId).activity);
            // Who an agent asks is not on the row, so the client cannot place it there.
            cache.revalidateLists((f) => f.agentAsks !== undefined);
        }

        /** Send a write; its answer is the fresh delegate. A refusal reads everything again and returns the reason. */
        async function write(send: () => Promise<WorkItemDelegateDto>): Promise<DelegateWriteResult> {
            try {
                const answer = await send();
                await cache.setPath<WorkItemDelegateDto>(path, () => answer);
                await readAgain();
                return null;
            } catch (err) {
                void cache.revalidatePath(path);
                void readAgain();
                if (!(err instanceof ApiClientError)) throw err;
                return refusalText(err, tWrites('failed'));
            }
        }

        /** A write from a button: a refusal is a toast. */
        async function act(send: () => Promise<WorkItemDelegateDto>): Promise<void> {
            const failure = await write(send);
            if (failure) toast.error(failure);
        }

        return {
            /** Hand the item to an agent, with what the person asks of it (`PUT …/delegate`). */
            async handOver(version: number, agentId: string, text: string): Promise<DelegateWriteResult> {
                const failure = await write(() => pmSend<WorkItemDelegateDto>('PUT', url(), { agentId, text: text.trim() ? text : null }, { ifMatch: version }));
                if (!failure) void cache.revalidatePath(DELEGATES_IN_USE_PATH);
                return failure;
            },

            /** After a comment that named an agent was posted (6.3d), or refused since the item changed meanwhile. */
            async askedInComment(): Promise<void> {
                void cache.revalidatePath(path);
                void cache.revalidatePath(DELEGATES_IN_USE_PATH);
                await readAgain();
            },

            /** Write to the agent at work. */
            send(text: string): Promise<DelegateWriteResult> {
                return write(() => pmSend<WorkItemDelegateDto>('POST', url('/messages'), { text }));
            },

            /**
             * Approve or reject what the item's agent proposed (6.3e). A refusal comes back with the answer
             * itself, since the review words the queue's own refusals.
             */
            async decide(proposalId: string, decision: ModuleProposalDecision): Promise<{ error: unknown; text: string } | null> {
                let error: unknown = null;
                const text = await write(() =>
                    pmSend<WorkItemDelegateDto>('POST', url(`/proposals/${encodeURIComponent(proposalId)}/${decision}`)).catch((err: unknown) => {
                        error = err;
                        throw err;
                    }),
                );
                // What was approved may be a comment here, or a work item in any list.
                void cache.revalidatePath(itemPaths(itemId).comments);
                if (text === null && decision === 'approve') cache.revalidateLists();
                return text === null ? null : { error, text };
            },

            /** Stop the agent; it stays the item's delegate. */
            stop(): Promise<void> {
                return act(() => pmSend<WorkItemDelegateDto>('POST', url('/stop')));
            },

            /** Take the agent off the item, stopping it when it is at work. */
            takeOff(version: number): Promise<void> {
                return act(() => pmSend<WorkItemDelegateDto>('DELETE', url(), undefined, { ifMatch: version }));
            },
        };
    }, [itemId, cache, apiUrl, toast, tWrites, refusalText]);
}
