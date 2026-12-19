'use client';

/**
 * CRM's rules, the list (Inflect Business P11.3a2): every idle-deal rule the
 * workspace keeps, on, paused or archived, with what it does in one line. A
 * rule opens in a sheet with its revisions, runs and follow-ups; a new rule is
 * made in a dialog that previews it first, and starts paused.
 *
 * The list is the rules route (`GET /admin/crm/automation-rules`), archived
 * ones included; the first answer is the server's.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { ChevronRight, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { RuleFormModal, type PipelineOption } from './RuleFormModal';
import { RuleSheet } from './RuleSheet';
import { RULE_STATUS_VARIANT, RULES_LIST_PATH, type RuleWire } from './automation-rule-ui';

type Notice = { variant: 'success' | 'warning'; text: string };
type ListWire = { rules: RuleWire[] };

export function AutomationRulesClient({ initial, pipelines }: { initial: ListWire; pipelines: PipelineOption[] }) {
    const t = useTranslations('modules');
    const { data, error, mutate } = useTenantSWR<ListWire>(RULES_LIST_PATH, { fallbackData: initial });
    const [adding, setAdding] = useState(false);
    const [openId, setOpenId] = useState<string | null>(null);
    const [notice, setNotice] = useState<Notice | null>(null);
    const rules = data?.rules ?? [];
    const pipelineName = (id: string | null) =>
        id === null
            ? t('crm.settings.automation.everyPipeline')
            : (pipelines.find((p) => p.id === id)?.name ?? t('crm.settings.automation.pipelineGone'));

    return (
        <div className="space-y-section">
            <div className="flex flex-wrap items-center justify-between gap-default">
                <p className="text-sm text-content-muted max-w-2xl">{t('crm.settings.automation.taskNote')}</p>
                <Button
                    variant="secondary"
                    icon={<Plus />}
                    onClick={() => {
                        setNotice(null);
                        setAdding(true);
                    }}
                    id="crm-automation-rules-add"
                >
                    {t('crm.settings.automation.add')}
                </Button>
            </div>
            {error && !data ? (
                <InlineNotice variant="error" id="crm-automation-rules-error">
                    {t('crm.common.loadFailed')}
                </InlineNotice>
            ) : notice ? (
                <InlineNotice variant={notice.variant} id="crm-automation-rules-notice">
                    {notice.text}
                </InlineNotice>
            ) : null}
            {rules.length === 0 ? (
                <EmptyState title={t('crm.settings.automation.emptyTitle')} description={t('crm.settings.automation.emptyDesc')} />
            ) : (
                <ul className="space-y-compact" id="crm-automation-rules-list">
                    {rules.map((rule) => (
                        <ShadedRow as="li" key={rule.id} padding="none">
                            <button
                                type="button"
                                className="flex w-full flex-wrap items-center gap-default p-3 text-left text-sm"
                                onClick={() => {
                                    setNotice(null);
                                    setOpenId(rule.id);
                                }}
                                id={`crm-automation-rules-open-${rule.id}`}
                            >
                                <span className="min-w-0 flex-1 space-y-tight">
                                    <span className="block font-semibold text-content-default">{rule.label}</span>
                                    <span className="block text-content-muted">
                                        {t('crm.settings.automation.rowWhat', {
                                            days: rule.current.config.idleDays,
                                            pipeline: pipelineName(rule.current.config.pipelineId),
                                        })}
                                    </span>
                                    <span className="block text-content-muted">
                                        {t('crm.settings.automation.rowLimits', {
                                            cooldown: rule.current.config.cooldownDays,
                                            limit: rule.current.config.dailyLimit,
                                            revision: rule.current.revision,
                                        })}
                                    </span>
                                </span>
                                <StatusBadge variant={RULE_STATUS_VARIANT[rule.status]} size="sm">
                                    {t(`crm.settings.automation.status.${rule.status}` as Parameters<typeof t>[0])}
                                </StatusBadge>
                                <ChevronRight className="size-4 text-content-muted" aria-hidden="true" />
                            </button>
                        </ShadedRow>
                    ))}
                </ul>
            )}
            {adding && (
                <RuleFormModal
                    rule={null}
                    pipelines={pipelines}
                    onClose={() => setAdding(false)}
                    onDone={(text, ruleId) => {
                        setAdding(false);
                        setNotice({ variant: 'success', text });
                        void mutate();
                        if (ruleId) setOpenId(ruleId);
                    }}
                    onStale={() => {
                        setAdding(false);
                        void mutate();
                    }}
                />
            )}
            {openId && (
                <RuleSheet
                    ruleId={openId}
                    pipelines={pipelines}
                    onClose={() => setOpenId(null)}
                    onChanged={() => void mutate()}
                />
            )}
        </div>
    );
}
