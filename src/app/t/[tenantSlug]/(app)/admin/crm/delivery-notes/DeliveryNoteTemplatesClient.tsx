'use client';

/**
 * CRM's delivery-note templates, the list (Inflect Business P10.3b): every
 * template the workspace keeps, archived ones too, with its latest version,
 * how many custom fields that version asks for and how many notes were
 * printed from it. A template opens in a sheet with its versions, a sample
 * PDF of each in either language, and the changes a sales manager may make.
 *
 * The list is the templates route (`GET /admin/crm/delivery-note-templates`);
 * the first answer is the server's.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { ChevronRight, Plus } from 'lucide-react';
import type { CrmDeliveryNoteTemplateView } from '@/app-layer/usecases/crm/delivery-note-templates';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { DELIVERY_TEMPLATES_PATH, type Wire } from '@/lib/crm/delivery-note/screens';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { DeliveryNoteTemplateSheet } from './DeliveryNoteTemplateSheet';
import { TemplateDefinitionModal } from './TemplateDefinitionModal';

export type DeliveryNoteTemplateWire = Wire<CrmDeliveryNoteTemplateView>;
type ListWire = { templates: DeliveryNoteTemplateWire[] };
type Notice = { variant: 'success' | 'warning'; text: string };

export function DeliveryNoteTemplatesClient({ initial }: { initial: ListWire }) {
    const t = useTranslations('modules');
    const { data, error, mutate } = useTenantSWR<ListWire>(DELIVERY_TEMPLATES_PATH, { fallbackData: initial });
    const [adding, setAdding] = useState(false);
    const [openId, setOpenId] = useState<string | null>(null);
    const [notice, setNotice] = useState<Notice | null>(null);
    const templates = data?.templates ?? [];

    return (
        <div className="space-y-section">
            <div className="flex flex-wrap items-center justify-between gap-default">
                <p className="text-sm text-content-muted max-w-2xl">{t('crm.settings.deliveryNotes.versionNote')}</p>
                <Button
                    variant="secondary"
                    icon={<Plus />}
                    onClick={() => {
                        setNotice(null);
                        setAdding(true);
                    }}
                    id="crm-delivery-templates-add"
                >
                    {t('crm.settings.deliveryNotes.add')}
                </Button>
            </div>
            {error && !data ? (
                <InlineNotice variant="error" id="crm-delivery-templates-error">
                    {t('crm.common.loadFailed')}
                </InlineNotice>
            ) : notice ? (
                <InlineNotice variant={notice.variant} id="crm-delivery-templates-notice">
                    {notice.text}
                </InlineNotice>
            ) : null}
            {templates.length === 0 ? (
                <EmptyState title={t('crm.settings.deliveryNotes.emptyTitle')} description={t('crm.settings.deliveryNotes.emptyDesc')} />
            ) : (
                <ul className="space-y-compact" id="crm-delivery-templates-list">
                    {templates.map((template) => (
                        <ShadedRow as="li" key={template.id} padding="none">
                            <button
                                type="button"
                                className="flex w-full flex-wrap items-center gap-default p-3 text-left text-sm"
                                onClick={() => {
                                    setNotice(null);
                                    setOpenId(template.id);
                                }}
                                id={`crm-delivery-templates-open-${template.id}`}
                            >
                                <span className="min-w-0 flex-1 space-y-tight">
                                    <span className="block font-semibold text-content-default">{template.templateLabel}</span>
                                    <span className="block text-content-muted">
                                        {t('crm.settings.deliveryNotes.rowSummary', {
                                            version: template.latestVersion,
                                            fields: template.definition.fields.length,
                                            notes: template.noteCount,
                                        })}
                                    </span>
                                </span>
                                <StatusBadge variant={template.retiredAt ? 'neutral' : 'success'} size="sm">
                                    {template.retiredAt ? t('crm.settings.deliveryNotes.status.archived') : t('crm.settings.deliveryNotes.status.offered')}
                                </StatusBadge>
                                <ChevronRight className="size-4 text-content-muted" aria-hidden="true" />
                            </button>
                        </ShadedRow>
                    ))}
                </ul>
            )}
            {adding && (
                <TemplateDefinitionModal
                    target={{ mode: 'create' }}
                    onClose={() => setAdding(false)}
                    onDone={(text) => {
                        setAdding(false);
                        setNotice({ variant: 'success', text });
                        void mutate();
                    }}
                    onStale={(text) => {
                        setAdding(false);
                        setNotice({ variant: 'warning', text });
                        void mutate();
                    }}
                />
            )}
            {openId && (
                <DeliveryNoteTemplateSheet
                    templateId={openId}
                    onClose={() => setOpenId(null)}
                    onChanged={() => void mutate()}
                />
            )}
        </div>
    );
}
