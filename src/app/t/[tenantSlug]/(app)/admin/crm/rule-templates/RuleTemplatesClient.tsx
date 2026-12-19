'use client';

/**
 * CRM's rule templates in this workspace, the list (Inflect Business P11.3b2):
 * every template the organization offers, with its newest version and where
 * this workspace stands with it. A template opens in a sheet that previews
 * what applying its newest version would do here, applies it, and rolls back
 * the latest act.
 *
 * The list is the templates route (`GET /admin/crm/rule-templates`); the
 * first answer is the server's.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { ChevronRight } from 'lucide-react';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { TemplateSheet } from './TemplateSheet';
import { STANDING_VARIANT } from '@/lib/crm/rule-template-screens';
import { TEMPLATES_PATH, newerVersionOf, standingOf, type TemplateListWire } from './rule-template-ui';

export function RuleTemplatesClient({ initial }: { initial: TemplateListWire }) {
    const t = useTranslations('modules');
    const { tenantSlug } = useTenantContext();
    const { data, error, mutate } = useTenantSWR<TemplateListWire>(TEMPLATES_PATH, { fallbackData: initial });
    const [openId, setOpenId] = useState<string | null>(null);
    const [notice, setNotice] = useState<string | null>(null);
    const templates = data?.templates ?? [];
    // A retired template leaves the list once nothing here is linked to it.
    const open = openId ? (templates.find((tpl) => tpl.id === openId) ?? null) : null;

    return (
        <div className="space-y-section">
            <p className="text-sm text-content-muted max-w-2xl">
                {t('crm.settings.templates.rulesNote')}{' '}
                <Link
                    href={`/t/${tenantSlug}/admin/crm/automation-rules`}
                    className="font-medium text-content-info hover:underline"
                    id="crm-rule-templates-rules-link"
                >
                    {t('crm.settings.templates.openRules')}
                </Link>
            </p>
            {error && !data ? (
                <InlineNotice variant="error" id="crm-rule-templates-error">
                    {t('crm.common.loadFailed')}
                </InlineNotice>
            ) : notice ? (
                <InlineNotice variant="success" id="crm-rule-templates-notice">
                    {notice}
                </InlineNotice>
            ) : null}
            {templates.length === 0 ? (
                <EmptyState title={t('crm.settings.templates.emptyTitle')} description={t('crm.settings.templates.emptyDesc')} />
            ) : (
                <ul className="space-y-compact" id="crm-rule-templates-list">
                    {templates.map((template) => {
                        const { standing, version } = standingOf(template);
                        const newer = newerVersionOf(template);
                        return (
                            <ShadedRow as="li" key={template.id} padding="none">
                                <button
                                    type="button"
                                    className="flex w-full flex-wrap items-center gap-default p-3 text-left text-sm"
                                    onClick={() => {
                                        setNotice(null);
                                        setOpenId(template.id);
                                    }}
                                    id={`crm-rule-templates-open-${template.id}`}
                                >
                                    <span className="min-w-0 flex-1 space-y-tight">
                                        <span className="block font-semibold text-content-default">{template.label}</span>
                                        <span className="block text-content-muted">
                                            {t('crm.settings.templates.rowWhat', {
                                                rule: template.current.label,
                                                days: template.current.idleDays,
                                                version: template.latestVersion,
                                            })}
                                        </span>
                                    </span>
                                    {template.status === 'RETIRED' && (
                                        <StatusBadge variant="neutral" size="sm">
                                            {t('crm.settings.templates.retired')}
                                        </StatusBadge>
                                    )}
                                    {newer !== null && (
                                        <StatusBadge variant="info" size="sm">
                                            {t('crm.settings.templates.newer', { version: newer })}
                                        </StatusBadge>
                                    )}
                                    <StatusBadge variant={STANDING_VARIANT[standing]} size="sm">
                                        {t(`crm.settings.templates.standing.${standing}` as Parameters<typeof t>[0], { version: version ?? 0 })}
                                    </StatusBadge>
                                    <ChevronRight className="size-4 text-content-muted" aria-hidden="true" />
                                </button>
                            </ShadedRow>
                        );
                    })}
                </ul>
            )}
            {open && (
                <TemplateSheet
                    template={open}
                    onClose={() => setOpenId(null)}
                    onDone={(text) => {
                        setNotice(text);
                        void mutate();
                    }}
                />
            )}
        </div>
    );
}
