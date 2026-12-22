'use client';

/**
 * Every read and write of the Automations pages (Islestone module A35e;
 * Islestone's `data/use-automations.ts`, sub-phase 5.1b, same licensor), at the
 * routes' own paths (`AUTOMATION_PATHS`). The rule reads hear the
 * `automationRule` change notice; an execution has none, since one a second
 * would flood the stream, so the log is read again every 15 seconds while it is
 * shown. Archiving a rule goes through the undo toast: the rule leaves the list
 * at once and the DELETE is sent when the window closes. Every change of a rule
 * names the version it was read at (`If-Match`).
 */
import { useTranslations } from 'next-intl';
import { useCallback, useMemo } from 'react';
import { useSWRConfig } from 'swr';
import useSWRInfinite from 'swr/infinite';

import { useLiveRevalidate } from '@/components/pm/live/live-updates';
import { useToast, useToastWithUndo } from '@/components/ui/hooks';
import { apiGet } from '@/lib/api-client';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import type { RuleSaveBody } from '@/lib/pm/automation/rule-draft';
import {
    AUTOMATION_PATHS,
    type AutomationAnalyticsData,
    type AutomationDryRunData,
    type AutomationExecutionData,
    type AutomationExecutionPage,
    type AutomationExecutionStatusName,
    type AutomationRuleData,
    type AutomationRuleList,
} from '@/lib/pm/automation/types';
import { ApiClientError, pmSend } from '@/lib/pm/data/api-client';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

const RULE_KINDS = ['automationRule'] as const;
/** How often a shown execution log is read again. */
export const EXECUTION_LOG_REFRESH_MS = 15_000;
const EXECUTION_PAGE_SIZE = 50;
/** A rule's sheet shows its newest executions alone. */
const RECENT_EXECUTIONS = 10;
/** The analytics reads, whatever their window. */
const ANALYTICS_PREFIX = '/pm/automation-analytics';

/** The refusal a person reads: the server's sentence, or `otherwise`. */
export const automationRefusal = (err: unknown, otherwise: string): string => (err instanceof ApiClientError && err.reason ? err.reason : otherwise);

// ─── Reads ────────────────────────────────────────────────────────────────

/** The workspace's live rules, read again on every rule notice. */
export function useAutomationRules() {
    useLiveRevalidate(RULE_KINDS, () => [`${AUTOMATION_PATHS.rules}$`]);
    return useTenantSWR<AutomationRuleList>(AUTOMATION_PATHS.rules, { keepPreviousData: true });
}

/** One rule, read again when it changes. */
export function useAutomationRule(id: string) {
    const path = AUTOMATION_PATHS.rule(id);
    useLiveRevalidate(RULE_KINDS, (notice) => (notice.kind === 'automationRule' && notice.id === id ? [`${path}$`] : null));
    return useTenantSWR<AutomationRuleData>(path);
}

export interface ExecutionFilters {
    ruleId?: string;
    status?: AutomationExecutionStatusName;
    /** One cascade: its first execution and everything that followed from it. */
    rootExecutionId?: string;
}

function executionsPath(filters: ExecutionFilters, limit: number, cursor: string | null = null): string {
    const params = new URLSearchParams({ limit: String(limit) });
    if (filters.ruleId) params.set('ruleId', filters.ruleId);
    if (filters.status) params.set('status', filters.status);
    if (filters.rootExecutionId) params.set('rootExecutionId', filters.rootExecutionId);
    if (cursor) params.set('cursor', cursor);
    return `${AUTOMATION_PATHS.executions}?${params.toString()}`;
}

/** A rule's newest executions (its sheet). */
export const useRecentExecutions = (ruleId: string) => useTenantSWR<AutomationExecutionPage>(executionsPath({ ruleId }, RECENT_EXECUTIONS), { refreshInterval: EXECUTION_LOG_REFRESH_MS });

/** The executions of one cascade, as many as a page holds. */
export const useCascade = (rootExecutionId: string) => useTenantSWR<AutomationExecutionPage>(executionsPath({ rootExecutionId }, EXECUTION_PAGE_SIZE));

/** One execution, read again until it has ended. */
export function useExecution(id: string) {
    const path = AUTOMATION_PATHS.execution(id);
    return useTenantSWR<AutomationExecutionData>(path, { refreshInterval: (latest) => (latest && latest.finishedAt !== null ? 0 : EXECUTION_LOG_REFRESH_MS) });
}

/** The execution log, newest first, a page at a time ("Load more"). */
export function useExecutionLog(filters: ExecutionFilters) {
    const apiUrl = useTenantApiUrl();
    const getKey = useCallback(
        (index: number, previous: AutomationExecutionPage | null) => {
            if (index > 0 && !previous?.pageInfo.nextCursor) return null;
            return apiUrl(executionsPath(filters, EXECUTION_PAGE_SIZE, index === 0 ? null : previous!.pageInfo.nextCursor));
        },
        [apiUrl, filters],
    );
    const { data, error, isLoading, size, setSize } = useSWRInfinite<AutomationExecutionPage, ApiClientError | Error>(getKey, (url: string) => apiGet<AutomationExecutionPage>(url), {
        revalidateFirstPage: true,
        revalidateOnFocus: true,
        refreshInterval: EXECUTION_LOG_REFRESH_MS,
    });
    const items = useMemo(() => (data ?? []).flatMap((p) => p.items), [data]);
    return { items, error, isLoading, hasMore: data?.at(-1)?.pageInfo.hasNextPage ?? false, loadMore: () => void setSize(size + 1) };
}

/** The Analytics tab's figures over a window of days. */
export function useAutomationAnalytics(days: number) {
    useLiveRevalidate(RULE_KINDS, () => [ANALYTICS_PREFIX]);
    return useTenantSWR<AutomationAnalyticsData>(AUTOMATION_PATHS.analytics(days), { keepPreviousData: true });
}

// ─── Writes ───────────────────────────────────────────────────────────────

type RuleVersion = Pick<AutomationRuleData, 'id' | 'version'>;

/** Every read that can show a change is made again after it. A refusal is thrown for the caller to show. */
export function useAutomationWrites() {
    const apiUrl = useTenantApiUrl();
    const { mutate } = useSWRConfig();
    const triggerUndo = useToastWithUndo();
    const toast = useToast();
    const t = useTranslations('modules.pm.automations.writes');

    return useMemo(() => {
        const listKey = apiUrl(AUTOMATION_PATHS.rules);
        const roots = [listKey, apiUrl(AUTOMATION_PATHS.executions), apiUrl(ANALYTICS_PREFIX)];
        const reread = () => mutate((key) => typeof key === 'string' && roots.some((root) => key.startsWith(root)));
        const setList = (change: (data: AutomationRuleList | undefined) => AutomationRuleList | undefined) => mutate<AutomationRuleList>(listKey, change, { revalidate: false });
        const change = async (rule: RuleVersion, body: Partial<RuleSaveBody>) => {
            const key = apiUrl(AUTOMATION_PATHS.rule(rule.id));
            const saved = await pmSend<AutomationRuleData>('PATCH', key, body, { ifMatch: rule.version });
            await mutate(key, saved, { revalidate: false });
            await reread();
            return saved;
        };
        const send = async <T,>(method: 'POST' | 'PATCH', path: string, body: unknown): Promise<T> => {
            const answer = await pmSend<T>(method, apiUrl(path), body);
            await reread();
            return answer;
        };
        return {
            /** Read again what a refused change was made on. */
            reread: () => void reread(),
            create: (body: RuleSaveBody) => send<AutomationRuleData>('POST', AUTOMATION_PATHS.rules, body),
            update: change,
            /** Turn on, which also takes a held rule off hold, or off. */
            setStatus: (rule: RuleVersion, status: 'ENABLED' | 'DISABLED') => change(rule, { status }),
            archive(rule: RuleVersion & Pick<AutomationRuleData, 'name'>) {
                let before: AutomationRuleList | undefined;
                void setList((data) => {
                    before = data;
                    return data && { ...data, rules: data.rules.filter((r) => r.id !== rule.id) };
                });
                triggerUndo({
                    message: t('archived', { name: rule.name }),
                    undoMessage: t('undo'),
                    action: () => pmSend('DELETE', apiUrl(AUTOMATION_PATHS.rule(rule.id)), undefined, { ifMatch: rule.version }),
                    undoAction: () => void setList(() => before),
                    onCommit: () => void reread(),
                    onError: (err) => {
                        void setList(() => before).then(() => reread());
                        toast.error(automationRefusal(err, t('failed')));
                    },
                });
            },
            /** "Run again": an earlier execution's event, for this rule alone. */
            runAgain: (ruleId: string, executionId: string) => send<{ executionId: string }>('POST', AUTOMATION_PATHS.reTrigger(ruleId), { executionId }),
            /** "Run now" on a work item. */
            runNow: (ruleId: string, workItemId: string) => send<{ executionId: string }>('POST', AUTOMATION_PATHS.reTrigger(ruleId), { workItemId }),
            /** Cancel an execution that has not ended. */
            cancel: (executionId: string) => send<AutomationExecutionData>('PATCH', AUTOMATION_PATHS.execution(executionId), { status: 'CANCELLED' }),
            /** "Test": what the rule would do; nothing is written, so nothing is read again. */
            dryRun: (ruleId: string, body: { workItemId?: string }) => pmSend<AutomationDryRunData>('POST', apiUrl(AUTOMATION_PATHS.dryRun(ruleId)), body),
        };
    }, [apiUrl, mutate, t, toast, triggerUndo]);
}
