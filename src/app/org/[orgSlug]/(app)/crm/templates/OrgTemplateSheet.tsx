'use client';

/**
 * One template beside the organization's list (Inflect Business P11.3b2):
 * its newest values, every version with the fields it changed, and where each
 * of the organization's workspaces stands with it (the version of its latest
 * act, its outcome, and whether its rule is still linked). Nothing of a
 * workspace's own rule is shown. An organization administrator writes the
 * next version, or retires or restores the template; each refreshes the page,
 * which reads the template again on the server.
 */
import { useState } from 'react';
import dynamic from 'next/dynamic';
import { useTranslations } from 'next-intl';
import { RuleTemplateValues, templateFieldLabel } from '@/components/crm/RuleTemplateValues';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Sheet } from '@/components/ui/sheet';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { OUTCOME_VARIANT, STANDING_VARIANT, outcomeOf } from '@/lib/crm/rule-template-screens';
import { crmSend } from '@/lib/crm/send';
import { useOrgApiUrl } from '@/lib/org-context-provider';
import { adoptionStandingOf, orgTemplateStatusApi, versionChanges, type OrgTemplateDetailWire, type OrgTemplateStatusWire } from './org-template-ui';

const TemplateFormModal = dynamic(() => import('./TemplateFormModal').then((m) => m.TemplateFormModal), { ssr: false });

type Notice = { variant: 'success' | 'warning' | 'error'; text: string };

export function OrgTemplateSheet({
    template,
    canManage,
    onClose,
    onChanged,
}: {
    template: OrgTemplateDetailWire;
    canManage: boolean;
    onClose: () => void;
    /** The template changed: the page reads it again. */
    onChanged: () => void;
}) {
    const t = useTranslations('modules');
    const orgApi = useOrgApiUrl();
    const [busy, setBusy] = useState(false);
    const [versioning, setVersioning] = useState(false);
    const [notice, setNotice] = useState<Notice | null>(null);
    const retired = template.status === 'RETIRED';
    const changes = versionChanges(template.versions);
    const fieldList = (fields: readonly Parameters<typeof templateFieldLabel>[1][]) => fields.map((f) => templateFieldLabel(t, f)).join(', ');

    async function setStatus(status: 'ACTIVE' | 'RETIRED') {
        setBusy(true);
        setNotice(null);
        const result = await crmSend<OrgTemplateStatusWire>(orgApi(orgTemplateStatusApi(template.id)), 'PUT', { status }, t('crm.settings.saveFailed'));
        setBusy(false);
        if (result.ok) {
            setNotice({
                variant: 'success',
                text:
                    status === 'RETIRED'
                        ? t('crm.settings.templates.org.retiredDone', { name: template.label })
                        : t('crm.settings.templates.org.restoredDone', { name: template.label }),
            });
            onChanged();
        } else {
            setNotice({ variant: 'error', text: result.message });
        }
    }

    return (
        <Sheet open onOpenChange={(next) => !next && !busy && onClose()} size="lg" title={template.label}>
            <Sheet.Header title={template.label} description={t('crm.settings.templates.sheetDesc', { version: template.latestVersion })} />
            <Sheet.Body>
                <div className="space-y-section" id="org-crm-rule-template-sheet">
                    {notice && (
                        <InlineNotice variant={notice.variant} id="org-crm-rule-template-notice">
                            {notice.text}
                        </InlineNotice>
                    )}
                    {retired && (
                        <InlineNotice variant="warning" id="org-crm-rule-template-retired">
                            {t('crm.settings.templates.org.retiredBody')}
                        </InlineNotice>
                    )}
                    {canManage && (
                        <div className="flex flex-wrap gap-default" id="org-crm-rule-template-actions">
                            {!retired && (
                                <Button variant="secondary" disabled={busy} onClick={() => setVersioning(true)} id="org-crm-rule-template-new-version">
                                    {t('crm.settings.templates.org.newVersion')}
                                </Button>
                            )}
                            <Button
                                variant="secondary"
                                loading={busy}
                                disabled={busy}
                                onClick={() => void setStatus(retired ? 'ACTIVE' : 'RETIRED')}
                                id={retired ? 'org-crm-rule-template-restore' : 'org-crm-rule-template-retire'}
                            >
                                {retired ? t('crm.settings.templates.org.restore') : t('crm.settings.templates.org.retire')}
                            </Button>
                        </div>
                    )}

                    <section className="space-y-default" aria-labelledby="org-crm-rule-template-values-heading">
                        <Heading level={3} id="org-crm-rule-template-values-heading">
                            {t('crm.settings.templates.valuesHeading', { version: template.latestVersion })}
                        </Heading>
                        <RuleTemplateValues values={template.current.values} id="org-crm-rule-template-values" />
                    </section>

                    <section className="space-y-default" aria-labelledby="org-crm-rule-template-adoption-heading">
                        <div className="space-y-tight">
                            <Heading level={3} id="org-crm-rule-template-adoption-heading">
                                {t('crm.settings.templates.org.adoptionHeading')}
                            </Heading>
                            <p className="text-sm text-content-muted">{t('crm.settings.templates.org.adoptionBody')}</p>
                        </div>
                        {template.adoption.length === 0 ? (
                            <p className="text-sm text-content-muted" id="org-crm-rule-template-adoption-none">
                                {t('crm.settings.templates.org.adoptionNone')}
                            </p>
                        ) : (
                            <ul className="space-y-compact" id="org-crm-rule-template-adoption">
                                {template.adoption.map((adoption) => {
                                    const standing = adoptionStandingOf(adoption);
                                    const outcome = outcomeOf(adoption.outcome);
                                    return (
                                        <ShadedRow as="li" key={adoption.workspaceId} padding="none">
                                            <div className="flex flex-wrap items-center gap-default p-3 text-sm">
                                                <span className="min-w-0 flex-1 space-y-tight">
                                                    <span className="block break-words font-semibold text-content-default">{adoption.workspaceName}</span>
                                                    <span className="block text-content-muted">
                                                        {t('crm.settings.templates.org.adoptionLine', {
                                                            version: adoption.templateVersion,
                                                            when: formatDateTime(adoption.at),
                                                        })}
                                                    </span>
                                                </span>
                                                <StatusBadge variant={outcome ? OUTCOME_VARIANT[outcome] : 'neutral'} size="sm">
                                                    {outcome
                                                        ? t(`crm.settings.templates.outcome.${outcome}` as Parameters<typeof t>[0])
                                                        : t('crm.settings.templates.outcomeOther')}
                                                </StatusBadge>
                                                <StatusBadge variant={STANDING_VARIANT[standing]} size="sm">
                                                    {t(`crm.settings.templates.standing.${standing}` as Parameters<typeof t>[0], {
                                                        version: adoption.templateVersion,
                                                    })}
                                                </StatusBadge>
                                            </div>
                                        </ShadedRow>
                                    );
                                })}
                            </ul>
                        )}
                    </section>

                    <section className="space-y-default" aria-labelledby="org-crm-rule-template-versions-heading">
                        <Heading level={3} id="org-crm-rule-template-versions-heading">
                            {t('crm.settings.templates.org.versionsHeading')}
                        </Heading>
                        <ul className="space-y-compact" id="org-crm-rule-template-versions">
                            {template.versions.map((version) => {
                                const changed = changes.get(version.version) ?? [];
                                return (
                                    <ShadedRow as="li" key={version.id} padding="none">
                                        <div className="space-y-tight p-3 text-sm">
                                            <span className="block text-content-default">
                                                {t('crm.settings.templates.org.versionLine', {
                                                    version: version.version,
                                                    when: formatDateTime(version.createdAt),
                                                })}
                                            </span>
                                            {changed.length > 0 && (
                                                <span className="block text-content-muted">
                                                    {t('crm.settings.templates.changedFields', { fields: fieldList(changed) })}
                                                </span>
                                            )}
                                        </div>
                                    </ShadedRow>
                                );
                            })}
                        </ul>
                    </section>
                </div>
            </Sheet.Body>
            {versioning && (
                <TemplateFormModal
                    template={template}
                    onClose={() => setVersioning(false)}
                    onDone={(text) => {
                        setVersioning(false);
                        setNotice({ variant: 'success', text });
                        onChanged();
                    }}
                    onStale={() => {
                        setVersioning(false);
                        setNotice({ variant: 'warning', text: t('crm.settings.templates.org.stale') });
                        onChanged();
                    }}
                />
            )}
        </Sheet>
    );
}
