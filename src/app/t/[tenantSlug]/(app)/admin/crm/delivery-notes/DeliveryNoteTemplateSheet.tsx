'use client';

/**
 * One delivery-note template (Inflect Business P10.3b): what its latest
 * version asks for (custom fields, closing lines, whether lines show their
 * warehouse and lot), every version with a sample PDF of each in either
 * language, and, while it is offered, a new version, a new name or archiving.
 *
 * A version is never changed: a new one is written beside it, and every note
 * already printed keeps the version it was printed from. Each change names the
 * template's version on screen; a stale refusal reads the template again and
 * asks the person to make the change again. Nothing here prints a note.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { FileText, Pencil, Plus } from 'lucide-react';
import type { CrmDeliveryNoteTemplateDetail } from '@/app-layer/usecases/crm/delivery-note-templates';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Sheet } from '@/components/ui/sheet';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { formatDate } from '@inflect/ui/lib/format-date';
import {
    DELIVERY_NOTE_LOCALES,
    DELIVERY_TEMPLATE_LABEL_MAX,
    deliveryTemplatePath,
    deliveryTemplatePreviewPath,
    templateChangeBody,
    type Wire,
} from '@/lib/crm/delivery-note/screens';
import { crmSend } from '@/lib/crm/send';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { SettingsNameModal } from '../SettingsNameModal';
import { ArchiveTemplateDialog } from './ArchiveTemplateDialog';
import { TemplateDefinitionModal } from './TemplateDefinitionModal';

type DetailWire = Wire<CrmDeliveryNoteTemplateDetail>;
type Notice = { variant: 'success' | 'warning' | 'error'; text: string };

/** The stale refusals a template change can meet. */
const STALE_REASONS = new Set(['CRM_STALE_VERSION', 'CRM_DELIVERY_TEMPLATE_RETIRED']);

export function DeliveryNoteTemplateSheet({
    templateId,
    onClose,
    onChanged,
}: {
    templateId: string;
    onClose: () => void;
    /** A change was saved: the list reads again. */
    onChanged: () => void;
}) {
    const t = useTranslations('modules');
    const apiUrl = useTenantApiUrl();
    const { data, error, mutate } = useTenantSWR<DetailWire>(deliveryTemplatePath(templateId));
    const [dialog, setDialog] = useState<'version' | 'rename' | null>(null);
    const [archiving, setArchiving] = useState(false);
    const [notice, setNotice] = useState<Notice | null>(null);
    const template = data?.template ?? null;
    const title = template?.templateLabel ?? t('crm.settings.deliveryNotes.loading');
    const offered = !!template && !template.retiredAt && !!data?.can.change;
    const kindName = (kind: string) => t(`crm.settings.deliveryNotes.kind.${kind}` as Parameters<typeof t>[0]);
    const localeName = (locale: string) => t(`crm.quotes.locale.${locale}` as Parameters<typeof t>[0]);

    function changed(text: string) {
        setDialog(null);
        setNotice({ variant: 'success', text });
        void mutate();
        onChanged();
    }

    function stale() {
        setDialog(null);
        setNotice({ variant: 'warning', text: t('crm.settings.deliveryNotes.stale') });
        void mutate();
        onChanged();
    }

    async function rename(name: string): Promise<string | null> {
        if (!template) return null;
        const result = await crmSend<DetailWire>(
            apiUrl(deliveryTemplatePath(template.id)),
            'PATCH',
            templateChangeBody(template.version, { templateLabel: name }),
            t('crm.settings.saveFailed'),
        );
        if (result.ok) {
            changed(t('crm.settings.deliveryNotes.renamed', { name: result.body.template.templateLabel }));
            return null;
        }
        if (result.reason && STALE_REASONS.has(result.reason)) {
            stale();
            return null;
        }
        if (result.reason === 'CRM_DELIVERY_TEMPLATE_LABEL_TAKEN') return t('crm.settings.deliveryNotes.labelTaken');
        return result.message;
    }

    async function archive() {
        if (!template) return;
        const result = await crmSend<DetailWire>(
            apiUrl(deliveryTemplatePath(template.id)),
            'PATCH',
            templateChangeBody(template.version, { retired: true }),
            t('crm.settings.saveFailed'),
        );
        if (result.ok) changed(t('crm.settings.deliveryNotes.archived', { name: result.body.template.templateLabel }));
        else if (result.reason && STALE_REASONS.has(result.reason)) stale();
        else setNotice({ variant: 'error', text: result.message });
    }

    return (
        <Sheet open onOpenChange={(next) => !next && onClose()} size="lg" title={title}>
            <Sheet.Header title={title} description={template ? t('crm.settings.deliveryNotes.sheetDesc', { version: template.latestVersion }) : undefined} />
            <Sheet.Body>
                <div className="space-y-section" id="crm-delivery-template-sheet">
                    {error && !data ? (
                        <InlineNotice variant="error" id="crm-delivery-template-error">
                            {t('crm.common.loadFailed')}
                        </InlineNotice>
                    ) : !data || !template ? (
                        <p className="text-sm text-content-muted">{t('crm.settings.deliveryNotes.loading')}</p>
                    ) : (
                        <>
                            {notice && (
                                <InlineNotice variant={notice.variant} id="crm-delivery-template-notice">
                                    {notice.text}
                                </InlineNotice>
                            )}
                            {template.retiredAt && (
                                <InlineNotice variant="info" id="crm-delivery-template-archived">
                                    {t('crm.settings.deliveryNotes.archivedHint', { date: formatDate(template.retiredAt) })}
                                </InlineNotice>
                            )}

                            {offered && (
                                <div className="flex flex-wrap items-center gap-compact" id="crm-delivery-template-actions">
                                    <Button variant="secondary" size="sm" icon={<Plus />} onClick={() => setDialog('version')} id="crm-delivery-template-new-version">
                                        {t('crm.settings.deliveryNotes.newVersion')}
                                    </Button>
                                    <Button variant="secondary" size="sm" icon={<Pencil />} onClick={() => setDialog('rename')} id="crm-delivery-template-rename">
                                        {t('crm.settings.deliveryNotes.rename')}
                                    </Button>
                                    <Button variant="secondary" size="sm" onClick={() => setArchiving(true)} id="crm-delivery-template-archive">
                                        {t('crm.settings.deliveryNotes.archive')}
                                    </Button>
                                </div>
                            )}

                            <section aria-labelledby="crm-delivery-template-fields-title" className="space-y-default">
                                <div className="space-y-tight">
                                    <Heading level={3} id="crm-delivery-template-fields-title">
                                        {t('crm.settings.deliveryNotes.fieldsTitle')}
                                    </Heading>
                                    <p className="text-sm text-content-muted">{t('crm.settings.deliveryNotes.fieldsIntro')}</p>
                                </div>
                                {template.definition.fields.length === 0 ? (
                                    <p className="text-sm text-content-muted" id="crm-delivery-template-no-fields">
                                        {t('crm.settings.deliveryNotes.noFieldsHint')}
                                    </p>
                                ) : (
                                    <ol className="space-y-compact" id="crm-delivery-template-fields">
                                        {template.definition.fields.map((f) => (
                                            <ShadedRow as="li" key={f.key} className="flex flex-wrap items-baseline justify-between gap-compact text-sm">
                                                <span className="min-w-0 space-y-tight">
                                                    <span className="block text-content-default">{f.labelEn}</span>
                                                    <span className="block text-content-muted">{f.labelBg}</span>
                                                </span>
                                                <span className="flex flex-wrap items-center gap-compact">
                                                    <StatusBadge variant="neutral" size="sm">
                                                        {kindName(f.kind)}
                                                    </StatusBadge>
                                                    {f.required && (
                                                        <StatusBadge variant="info" size="sm">
                                                            {t('crm.settings.deliveryNotes.required')}
                                                        </StatusBadge>
                                                    )}
                                                </span>
                                            </ShadedRow>
                                        ))}
                                    </ol>
                                )}
                                <dl className="grid grid-cols-1 gap-x-4 gap-y-1 text-sm sm:grid-cols-[auto_1fr]" id="crm-delivery-template-layout">
                                    <dt className="text-content-muted">{t('crm.settings.deliveryNotes.closingLineEn')}</dt>
                                    <dd className="text-content-default">{template.definition.closingLineEn ?? '—'}</dd>
                                    <dt className="text-content-muted">{t('crm.settings.deliveryNotes.closingLineBg')}</dt>
                                    <dd className="text-content-default">{template.definition.closingLineBg ?? '—'}</dd>
                                    <dt className="text-content-muted">{t('crm.settings.deliveryNotes.linesShow')}</dt>
                                    <dd className="text-content-default">
                                        {[
                                            template.definition.showWarehouse ? t('crm.settings.deliveryNotes.lineWarehouse') : null,
                                            template.definition.showLot ? t('crm.settings.deliveryNotes.lineLot') : null,
                                        ]
                                            .filter(Boolean)
                                            .join(', ') || t('crm.settings.deliveryNotes.lineNeither')}
                                    </dd>
                                </dl>
                            </section>

                            <section aria-labelledby="crm-delivery-template-versions-title" className="space-y-default">
                                <div className="space-y-tight">
                                    <Heading level={3} id="crm-delivery-template-versions-title">
                                        {t('crm.settings.deliveryNotes.versionsTitle')}
                                    </Heading>
                                    <p className="text-sm text-content-muted">{t('crm.settings.deliveryNotes.versionsIntro')}</p>
                                </div>
                                <ol className="space-y-compact" id="crm-delivery-template-versions">
                                    {data.versions.map((v) => (
                                        <ShadedRow
                                            as="li"
                                            key={v.id}
                                            className="flex flex-wrap items-center justify-between gap-compact text-sm"
                                            id={`crm-delivery-template-version-${v.versionNumber}`}
                                        >
                                            <span className="min-w-0 text-content-default">
                                                {t('crm.settings.deliveryNotes.versionRow', {
                                                    version: v.versionNumber,
                                                    fields: v.fieldCount,
                                                    date: formatDate(v.createdAt),
                                                })}
                                            </span>
                                            <span className="flex flex-wrap items-center gap-compact">
                                                {DELIVERY_NOTE_LOCALES.map((locale) => (
                                                    <a
                                                        key={locale}
                                                        href={apiUrl(deliveryTemplatePreviewPath(template.id, locale, v.versionNumber))}
                                                        target="_blank"
                                                        rel="noopener noreferrer"
                                                        className="inline-flex items-center gap-1 text-content-emphasis underline"
                                                        id={`crm-delivery-template-sample-${v.versionNumber}-${locale}`}
                                                    >
                                                        <FileText className="size-4" aria-hidden="true" />
                                                        {t('crm.settings.deliveryNotes.sample', { language: localeName(locale) })}
                                                    </a>
                                                ))}
                                            </span>
                                        </ShadedRow>
                                    ))}
                                </ol>
                            </section>

                            {dialog === 'version' && (
                                <TemplateDefinitionModal
                                    target={{
                                        mode: 'version',
                                        templateId: template.id,
                                        templateLabel: template.templateLabel,
                                        expectedVersion: template.version,
                                        definition: template.definition,
                                    }}
                                    onClose={() => setDialog(null)}
                                    onDone={changed}
                                    onStale={() => stale()}
                                />
                            )}
                            <SettingsNameModal
                                open={dialog === 'rename'}
                                title={t('crm.settings.deliveryNotes.renameTitle')}
                                description={t('crm.settings.deliveryNotes.renameBody')}
                                label={t('crm.settings.deliveryNotes.labelField')}
                                initialName={template.templateLabel}
                                maxLength={DELIVERY_TEMPLATE_LABEL_MAX}
                                onClose={() => setDialog(null)}
                                onSubmit={rename}
                            />
                            <ArchiveTemplateDialog open={archiving} setOpen={setArchiving} name={template.templateLabel} onConfirm={archive} />
                        </>
                    )}
                </div>
            </Sheet.Body>
        </Sheet>
    );
}
