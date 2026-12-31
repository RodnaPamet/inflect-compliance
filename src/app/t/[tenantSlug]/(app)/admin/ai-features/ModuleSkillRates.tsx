'use client';

/**
 * What people decided about each thing a module's AI proposes, and which of them is paused
 * here because they mostly refused it (Islestone module, H7). Rendered inside the module's
 * own entry of `ModuleAgentUsageSection`. The numbers are over the same window as the
 * entry's, or since the skill was last let propose again.
 */
import { formatDate } from '@inflect/ui/lib/format-date';
import { useTranslations } from 'next-intl';
import { useState } from 'react';

import type { ModuleAgentUsage, ModuleAgentUsageRow, ModuleSkillUsage } from '@/app-layer/usecases/module-agent-usage';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { apiRefusalMessage } from '@/lib/api-error';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

interface ModuleSkillRatesProps {
    readonly module: ModuleAgentUsageRow['module'];
    readonly skills: readonly ModuleSkillUsage[];
    readonly rule: ModuleAgentUsage['skillRule'];
    readonly mayLift: boolean;
    /** Reads the page's numbers again. */
    readonly onChanged: () => Promise<unknown>;
}

export function ModuleSkillRates({ module, skills, rule, mayLift, onChanged }: ModuleSkillRatesProps) {
    const t = useTranslations('admin');
    const tp = useTranslations('agents');
    const apiUrl = useTenantApiUrl();
    const [lifting, setLifting] = useState<string | null>(null);
    const [failed, setFailed] = useState<string | null>(null);
    if (skills.length === 0) return null;

    const nameOf = ({ kind, skill }: ModuleSkillUsage) => kind === 'QUESTION'
        ? t(`moduleAgentUsage.question.${skill}` as Parameters<typeof t>[0])
        : tp(`proposals.moduleAction.${module}_${skill}` as Parameters<typeof tp>[0]);

    async function lift(skill: string) {
        setLifting(skill);
        setFailed(null);
        try {
            const res = await fetch(apiUrl('/admin/module-agent-usage'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ module, skill }),
            });
            if (!res.ok) {
                const body: unknown = res.status >= 500 ? null : await res.json().catch(() => null);
                setFailed(apiRefusalMessage(body, t('moduleAgentUsage.skills.liftFailed')));
            }
            // Also after a refusal: a colleague may have been faster.
            await onChanged();
        } catch {
            setFailed(t('moduleAgentUsage.skills.liftFailed'));
        } finally {
            setLifting(null);
        }
    }

    const shown = skills.filter((s) => s.proposed > 0 || s.paused);
    return (
        <div className="space-y-tight" data-testid={`module-skills-${module}`}>
            <p className="text-sm font-medium text-content-emphasis">{t('moduleAgentUsage.skills.title')}</p>
            <p className="max-w-3xl text-sm text-content-muted">
                {t('moduleAgentUsage.skills.rule', { days: rule.windowDays, percent: rule.refusedPercent, decided: rule.leastDecided })}
            </p>
            {failed && <InlineNotice variant="error"><span data-testid={`module-skills-failed-${module}`}>{failed}</span></InlineNotice>}
            {shown.length === 0 ? (
                <p className="text-sm text-content-muted" data-testid={`module-skills-empty-${module}`}>
                    {t('moduleAgentUsage.skills.empty', { days: rule.windowDays })}
                </p>
            ) : (
                <>
                    <ul className="space-y-tight text-sm">
                        {shown.map((s) => (
                            <li key={s.skill} className="space-y-tight" data-testid={`module-skill-${module}-${s.skill}`}>
                                <div className="flex flex-wrap items-center gap-tight">
                                    <span className="text-content-emphasis">{nameOf(s)}</span>
                                    {s.paused && <StatusBadge variant="warning">{t('moduleAgentUsage.skills.paused')}</StatusBadge>}
                                    <span className="text-content-muted">
                                        {t(s.kind === 'QUESTION' ? 'moduleAgentUsage.skills.draftCounts' : 'moduleAgentUsage.skills.counts', {
                                            proposed: s.proposed,
                                            approved: s.approved,
                                            edited: s.edited,
                                            refused: s.refused,
                                            waiting: s.waiting,
                                        })}
                                    </span>
                                </div>
                                {s.paused && (
                                    <div className="flex flex-wrap items-center gap-tight">
                                        <p className="max-w-3xl text-content-muted">
                                            {t('moduleAgentUsage.skills.pausedWhy', { date: formatDate(s.paused.at), refused: s.paused.refused, decided: s.paused.decided })}
                                        </p>
                                        {mayLift && (
                                            <Button
                                                variant="secondary"
                                                size="sm"
                                                onClick={() => void lift(s.skill)}
                                                disabled={lifting !== null}
                                                aria-label={t('moduleAgentUsage.skills.liftNamed', { skill: nameOf(s) })}
                                                data-testid={`module-skill-lift-${module}-${s.skill}`}
                                            >
                                                {t('moduleAgentUsage.skills.lift')}
                                            </Button>
                                        )}
                                    </div>
                                )}
                            </li>
                        ))}
                    </ul>
                    <p className="max-w-3xl text-sm text-content-muted">{t('moduleAgentUsage.skills.notCounted')}</p>
                </>
            )}
        </div>
    );
}
