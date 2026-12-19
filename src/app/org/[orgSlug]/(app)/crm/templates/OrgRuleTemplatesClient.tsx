'use client';

/**
 * The organization's CRM rule templates, the list (Inflect Business P11.3b2):
 * every template, retired ones too, each with its newest version. A template
 * opens in a sheet beside the list, read on the server from `?template=`. An
 * organization administrator writes a new template here; nothing changes in a
 * workspace until a sales manager there applies it.
 */
import { useState } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { ChevronRight, Plus } from 'lucide-react';
import { DashboardLayout } from '@/components/layout/DashboardLayout';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { OrgTemplateSheet } from './OrgTemplateSheet';
import { orgTemplatesPagePath, type OrgTemplateDetailWire, type OrgTemplateWire } from './org-template-ui';

/** The form, loaded when it is first opened: the page opens with it closed. */
const TemplateFormModal = dynamic(() => import('./TemplateFormModal').then((m) => m.TemplateFormModal), { ssr: false });

export function OrgRuleTemplatesClient({
    orgSlug,
    canManage,
    templates,
    open,
    openMissing,
}: {
    orgSlug: string;
    canManage: boolean;
    templates: OrgTemplateWire[];
    /** The template named in the URL, read on the server, or null. */
    open: OrgTemplateDetailWire | null;
    /** The URL named a template this organization does not hold. */
    openMissing: boolean;
}) {
    const t = useTranslations('modules');
    const router = useRouter();
    const [adding, setAdding] = useState(false);
    const [notice, setNotice] = useState<string | null>(null);

    function openTemplate(templateId: string | null) {
        router.replace(orgTemplatesPagePath(orgSlug, templateId), { scroll: false });
    }

    return (
        <DashboardLayout
            data-testid="org-crm-rule-templates"
            header={{
                back: { href: `/org/${orgSlug}/crm`, label: t('crm.settings.templates.org.back') },
                title: t('crm.settings.templates.org.title'),
                description: t('crm.settings.templates.org.description'),
                actions: canManage ? (
                    <Button
                        variant="primary"
                        icon={<Plus />}
                        onClick={() => {
                            setNotice(null);
                            setAdding(true);
                        }}
                        id="org-crm-rule-templates-add"
                    >
                        {t('crm.settings.templates.org.add')}
                    </Button>
                ) : undefined,
            }}
        >
            {!canManage && (
                <p className="text-sm text-content-muted" id="org-crm-rule-templates-read-only">
                    {t('crm.settings.templates.org.readOnly')}
                </p>
            )}
            {openMissing ? (
                <InlineNotice variant="error" id="org-crm-rule-templates-missing">
                    {t('crm.settings.templates.org.loadFailed')}
                </InlineNotice>
            ) : notice ? (
                <InlineNotice variant="success" id="org-crm-rule-templates-notice">
                    {notice}
                </InlineNotice>
            ) : null}
            {templates.length === 0 ? (
                <EmptyState
                    title={t('crm.settings.templates.emptyTitle')}
                    description={canManage ? t('crm.settings.templates.org.emptyDesc') : t('crm.settings.templates.org.emptyDescReader')}
                />
            ) : (
                <ul className="space-y-compact" id="org-crm-rule-templates-list">
                    {templates.map((template) => (
                        <ShadedRow as="li" key={template.id} padding="none">
                            <button
                                type="button"
                                className="flex w-full flex-wrap items-center gap-default p-3 text-left text-sm"
                                onClick={() => {
                                    setNotice(null);
                                    openTemplate(template.id);
                                }}
                                id={`org-crm-rule-templates-open-${template.id}`}
                            >
                                <span className="min-w-0 flex-1 space-y-tight">
                                    <span className="block font-semibold text-content-default">{template.label}</span>
                                    <span className="block text-content-muted">
                                        {t('crm.settings.templates.rowWhat', {
                                            rule: template.current.values.label,
                                            days: template.current.values.idleDays,
                                            version: template.latestVersion,
                                        })}
                                    </span>
                                </span>
                                {template.status === 'RETIRED' && (
                                    <StatusBadge variant="neutral" size="sm">
                                        {t('crm.settings.templates.retired')}
                                    </StatusBadge>
                                )}
                                <ChevronRight className="size-4 text-content-muted" aria-hidden="true" />
                            </button>
                        </ShadedRow>
                    ))}
                </ul>
            )}
            {open && (
                <OrgTemplateSheet
                    key={open.id}
                    template={open}
                    canManage={canManage}
                    onClose={() => openTemplate(null)}
                    onChanged={() => router.refresh()}
                />
            )}
            {adding && (
                <TemplateFormModal
                    template={null}
                    onClose={() => setAdding(false)}
                    onDone={(text, templateId) => {
                        setAdding(false);
                        setNotice(text);
                        openTemplate(templateId);
                        router.refresh();
                    }}
                    onStale={() => setAdding(false)}
                />
            )}
        </DashboardLayout>
    );
}
