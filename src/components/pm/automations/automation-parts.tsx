'use client';

/**
 * What the Automations pages share (Islestone module A35e; Islestone's
 * `AutomationsPage.tsx`, sub-phase 5.1b, same licensor): the three tabs, each a
 * link to its own page, the status of a rule and of an execution, and the
 * address parameter that opens a record's sheet.
 */
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useCallback } from 'react';

import { StatusBadge } from '@/components/ui/status-badge';
import { AUTOMATION_PAGES, type AutomationExecutionStatusName } from '@/lib/pm/automation/types';
import { useTenantHref } from '@/lib/tenant-context-provider';

import type { RuleStatusKey } from './rule-words';

/** The three tabs as links, the current one marked. */
export function AutomationsTabs() {
    const t = useTranslations('modules.pm.automations.tabs');
    const tenantHref = useTenantHref();
    const pathname = usePathname();
    const tabs = [
        { key: 'rules', href: tenantHref(AUTOMATION_PAGES.rules) },
        { key: 'executions', href: tenantHref(AUTOMATION_PAGES.executions) },
        { key: 'analytics', href: tenantHref(AUTOMATION_PAGES.analytics) },
    ] as const;
    return (
        <nav aria-label={t('label')} className="flex gap-tight border-b border-border-subtle" data-testid="pm-automations-tabs">
            {tabs.map((tab) => {
                const current = pathname === tab.href;
                return (
                    <Link
                        key={tab.key}
                        href={tab.href}
                        aria-current={current ? 'page' : undefined}
                        className={
                            current
                                ? 'border-b-2 border-[var(--brand-default)] px-3 py-2 text-sm font-medium text-content-emphasis'
                                : 'border-b-2 border-transparent px-3 py-2 text-sm text-content-muted hover:text-content-emphasis'
                        }
                    >
                        {t(tab.key)}
                    </Link>
                );
            })}
        </nav>
    );
}

const RULE_VARIANT = { held: 'warning', DRAFT: 'neutral', ENABLED: 'success', DISABLED: 'neutral', ARCHIVED: 'neutral' } as const satisfies Record<RuleStatusKey, string>;

export function RuleStatusBadge({ status }: { status: RuleStatusKey }) {
    const tStatus = useTranslations('modules.pm.automations.status');
    return (
        <StatusBadge variant={RULE_VARIANT[status]} icon={null}>
            {tStatus(status)}
        </StatusBadge>
    );
}

const EXECUTION_VARIANT = {
    PENDING: 'neutral',
    RUNNING: 'info',
    SUCCEEDED: 'success',
    FAILED: 'error',
    SKIPPED: 'neutral',
    CANCELLED: 'neutral',
    TIMED_OUT: 'warning',
} as const satisfies Record<AutomationExecutionStatusName, string>;

export function ExecutionStatusBadge({ status }: { status: AutomationExecutionStatusName }) {
    const tExecution = useTranslations('modules.pm.automations.executionStatus');
    return (
        <StatusBadge variant={EXECUTION_VARIANT[status]} icon={null}>
            {tExecution(status)}
        </StatusBadge>
    );
}

/** Why an execution ended as it did, in words. A usecase's own reason may have none here: its code is shown, and the sheet adds the refusal's sentence. */
export function useReasonWords(): (code: string) => string {
    const tReason = useTranslations('modules.pm.automations.reason');
    return useCallback((code: string) => (tReason.has(code) ? tReason(code) : code), [tReason]);
}

/** The record a page's sheet is open on, kept in the address (`?rule=<id>`, `?execution=<id>`), so a bell or a link opens it; and how the rules are shown (`?view=flow`). */
export function useOpenInAddress(param: 'rule' | 'execution' | 'view'): [string | null, (id: string | null) => void] {
    const router = useRouter();
    const pathname = usePathname();
    const searchParams = useSearchParams();
    const open = useCallback(
        (id: string | null) => {
            const params = new URLSearchParams(searchParams?.toString() ?? '');
            if (id) params.set(param, id);
            else params.delete(param);
            const query = params.toString();
            router.replace(query ? `${pathname}?${query}` : (pathname ?? ''), { scroll: false });
        },
        [param, pathname, router, searchParams],
    );
    return [searchParams?.get(param) ?? null, open];
}
