'use client';

/**
 * One template beside the list (Inflect Business P11.3b2): what its newest
 * version holds, what applying it would do to this workspace's rule (read
 * from the server's own plan, field by field, with the fields this workspace
 * changed itself kept), what rolling back the latest act would do, and every
 * act here. Apply and Roll back each send the act the preview followed and
 * one command id, kept while the same act is sent again after a lost answer;
 * a stale refusal reads everything again and asks the person to act again.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Undo2 } from 'lucide-react';
import { RuleTemplateValues, templateFieldLabel, templateValueText } from '@/components/crm/RuleTemplateValues';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Sheet } from '@/components/ui/sheet';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { OUTCOME_VARIANT, newTemplateCommandId, outcomeOf } from '@/lib/crm/rule-template-screens';
import type { CrmTemplateField } from '@/lib/crm/rule-templates';
import { crmSend } from '@/lib/crm/send';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import {
    applyBody,
    applyHoldOf,
    rollbackBody,
    templateApplicationsPath,
    templateApplyPath,
    templateRollbackPath,
    type ActResultWire,
    type ApplicationListWire,
    type ApplyPlanWire,
    type RollbackPlanWire,
    type WorkspaceTemplateWire,
} from './rule-template-ui';

type Notice = { variant: 'success' | 'warning' | 'error'; text: string };
type Busy = 'apply' | 'rollback' | null;

export function TemplateSheet({
    template,
    onClose,
    onDone,
}: {
    template: WorkspaceTemplateWire;
    onClose: () => void;
    /** An act was recorded: the list shows `text` and reads again. */
    onDone: (text: string) => void;
}) {
    const t = useTranslations('modules');
    const apiUrl = useTenantApiUrl();
    const linked = template.latest?.linked === true;
    const plan = useTenantSWR<ApplyPlanWire>(templateApplyPath(template.id, template.latestVersion));
    const rollback = useTenantSWR<RollbackPlanWire>(linked ? templateRollbackPath(template.id) : null);
    const history = useTenantSWR<ApplicationListWire>(templateApplicationsPath(template.id));
    const [applyCommand, setApplyCommand] = useState(() => newTemplateCommandId('crm-template-apply'));
    const [rollbackCommand, setRollbackCommand] = useState(() => newTemplateCommandId('crm-template-rollback'));
    const [busy, setBusy] = useState<Busy>(null);
    const [notice, setNotice] = useState<Notice | null>(null);

    const fieldList = (fields: readonly CrmTemplateField[]) => fields.map((f) => templateFieldLabel(t, f)).join(', ');

    async function readAgain() {
        await Promise.all([plan.mutate(), rollback.mutate(), history.mutate()]);
    }

    async function act(kind: 'apply' | 'rollback') {
        const body =
            kind === 'apply'
                ? plan.data
                    ? applyBody(plan.data, applyCommand)
                    : null
                : rollback.data
                  ? rollbackBody(rollback.data, rollbackCommand)
                  : null;
        if (!body) return;
        setBusy(kind);
        setNotice(null);
        const url = apiUrl(kind === 'apply' ? templateApplyPath(template.id) : templateRollbackPath(template.id));
        const result = await crmSend<ActResultWire>(url, 'POST', body, t('crm.settings.saveFailed'));
        setBusy(null);
        if (result.ok) {
            // The next act is a new command; this one is done.
            if (kind === 'apply') setApplyCommand(newTemplateCommandId('crm-template-apply'));
            else setRollbackCommand(newTemplateCommandId('crm-template-rollback'));
            const application = result.body.application;
            const outcome = application ? outcomeOf(application.outcome) : null;
            const version = application?.templateVersion ?? plan.data?.version ?? template.latestVersion;
            const text =
                kind === 'apply'
                    ? outcome
                        ? t(`crm.settings.templates.done.${outcome}` as Parameters<typeof t>[0], { version })
                        : t('crm.settings.templates.done.NOTHING', { version })
                    : outcome
                      ? t(`crm.settings.templates.done.${outcome}` as Parameters<typeof t>[0], { version })
                      : t('crm.settings.templates.done.OTHER');
            setNotice({ variant: 'success', text });
            await readAgain();
            onDone(text);
        } else if (result.reason === 'CRM_STALE_VERSION') {
            await readAgain();
            setNotice({ variant: 'warning', text: t('crm.settings.templates.stale') });
        } else {
            setNotice({ variant: 'error', text: result.message });
        }
    }

    const applyPlan = plan.data ?? null;
    const hold = applyPlan ? applyHoldOf(applyPlan) : null;
    const rollbackPlan = linked ? (rollback.data ?? null) : null;
    const applications = history.data?.applications ?? [];

    return (
        <Sheet open onOpenChange={(next) => !next && busy === null && onClose()} size="lg" title={template.label}>
            <Sheet.Header title={template.label} description={t('crm.settings.templates.sheetDesc', { version: template.latestVersion })} />
            <Sheet.Body>
                <div className="space-y-section" id="crm-rule-template-sheet">
                    {notice && (
                        <InlineNotice variant={notice.variant} id="crm-rule-template-sheet-notice">
                            {notice.text}
                        </InlineNotice>
                    )}

                    <section className="space-y-default" aria-labelledby="crm-rule-template-values-heading">
                        <Heading level={3} id="crm-rule-template-values-heading">
                            {t('crm.settings.templates.valuesHeading', { version: template.latestVersion })}
                        </Heading>
                        <RuleTemplateValues values={template.current} id="crm-rule-template-values" />
                    </section>

                    <section className="space-y-default" aria-labelledby="crm-rule-template-apply-heading">
                        <Heading level={3} id="crm-rule-template-apply-heading">
                            {t('crm.settings.templates.applyHeading', { version: template.latestVersion })}
                        </Heading>
                        {plan.error && !applyPlan ? (
                            <InlineNotice variant="error" id="crm-rule-template-apply-error">
                                {t('crm.common.loadFailed')}
                            </InlineNotice>
                        ) : !applyPlan ? (
                            <p className="text-sm text-content-muted">{t('crm.settings.templates.loading')}</p>
                        ) : (
                            <>
                                <p className="text-sm text-content-muted" id="crm-rule-template-apply-kind">
                                    {t(`crm.settings.templates.applyKind.${applyPlan.kind}` as Parameters<typeof t>[0])}
                                </p>
                                {hold === 'RETIRED' && (
                                    <InlineNotice variant="warning" id="crm-rule-template-apply-retired">
                                        {t('crm.settings.templates.retiredHold')}
                                    </InlineNotice>
                                )}
                                {hold === 'NAME_TAKEN' && (
                                    <InlineNotice variant="warning" id="crm-rule-template-apply-name-taken">
                                        {t('crm.settings.templates.nameTaken', { name: applyPlan.next.label })}
                                    </InlineNotice>
                                )}
                                {applyPlan.kind === 'CREATE' ? (
                                    <RuleTemplateValues values={applyPlan.next} id="crm-rule-template-apply-next" />
                                ) : applyPlan.fields.length > 0 ? (
                                    <ul className="space-y-compact" id="crm-rule-template-apply-fields">
                                        {applyPlan.fields.map((change) => (
                                            <ShadedRow as="li" key={change.field} padding="none">
                                                <div className="space-y-tight p-3 text-sm">
                                                    <span className="flex flex-wrap items-center gap-tight">
                                                        <span className="font-semibold text-content-default">
                                                            {templateFieldLabel(t, change.field)}
                                                        </span>
                                                        {change.keptLocal && (
                                                            <StatusBadge variant="info" size="sm">
                                                                {t('crm.settings.templates.keptLocal')}
                                                            </StatusBadge>
                                                        )}
                                                    </span>
                                                    <span className="block break-words text-content-muted">
                                                        {t('crm.settings.templates.fieldLine', {
                                                            here: templateValueText(t, change.field, change.current),
                                                            template: templateValueText(t, change.field, change.template),
                                                            after: templateValueText(t, change.field, change.next),
                                                        })}
                                                    </span>
                                                </div>
                                            </ShadedRow>
                                        ))}
                                    </ul>
                                ) : null}
                                {hold === null && (
                                    <Button
                                        variant="primary"
                                        loading={busy === 'apply'}
                                        disabled={busy !== null}
                                        onClick={() => void act('apply')}
                                        id="crm-rule-template-apply"
                                    >
                                        {t('crm.settings.templates.apply', { version: applyPlan.version })}
                                    </Button>
                                )}
                            </>
                        )}
                    </section>

                    {linked && (
                        <section className="space-y-default" aria-labelledby="crm-rule-template-rollback-heading">
                            <Heading level={3} id="crm-rule-template-rollback-heading">
                                {t('crm.settings.templates.rollbackHeading')}
                            </Heading>
                            {rollback.error && !rollbackPlan ? (
                                <InlineNotice variant="error" id="crm-rule-template-rollback-error">
                                    {t('crm.common.loadFailed')}
                                </InlineNotice>
                            ) : !rollbackPlan ? (
                                <p className="text-sm text-content-muted">{t('crm.settings.templates.loading')}</p>
                            ) : (
                                <>
                                    <p className="text-sm text-content-muted" id="crm-rule-template-rollback-kind">
                                        {t(`crm.settings.templates.rollbackKind.${rollbackPlan.kind}` as Parameters<typeof t>[0], {
                                            version: rollbackPlan.restoresVersion ?? 0,
                                        })}
                                    </p>
                                    {rollbackPlan.keptLocal.length > 0 && (
                                        <p className="text-sm text-content-muted" id="crm-rule-template-rollback-kept">
                                            {t('crm.settings.templates.keptFields', { fields: fieldList(rollbackPlan.keptLocal) })}
                                        </p>
                                    )}
                                    {rollbackPlan.nameTaken ? (
                                        <InlineNotice variant="warning" id="crm-rule-template-rollback-name-taken">
                                            {t('crm.settings.templates.rollbackNameTaken')}
                                        </InlineNotice>
                                    ) : (
                                        <Button
                                            variant="secondary"
                                            icon={<Undo2 />}
                                            loading={busy === 'rollback'}
                                            disabled={busy !== null}
                                            onClick={() => void act('rollback')}
                                            id="crm-rule-template-rollback"
                                        >
                                            {t('crm.settings.templates.rollback')}
                                        </Button>
                                    )}
                                </>
                            )}
                        </section>
                    )}

                    <section className="space-y-default" aria-labelledby="crm-rule-template-history-heading">
                        <Heading level={3} id="crm-rule-template-history-heading">
                            {t('crm.settings.templates.historyHeading')}
                        </Heading>
                        {history.error && !history.data ? (
                            <InlineNotice variant="error" id="crm-rule-template-history-error">
                                {t('crm.common.loadFailed')}
                            </InlineNotice>
                        ) : applications.length === 0 ? (
                            <p className="text-sm text-content-muted" id="crm-rule-template-history-none">
                                {history.data ? t('crm.settings.templates.historyNone') : t('crm.settings.templates.loading')}
                            </p>
                        ) : (
                            <ul className="space-y-compact" id="crm-rule-template-history">
                                {applications.map((application) => {
                                    const outcome = outcomeOf(application.outcome);
                                    return (
                                        <ShadedRow as="li" key={application.id} padding="none">
                                            <div className="flex flex-wrap items-center gap-default p-3 text-sm">
                                                <span className="min-w-0 flex-1 space-y-tight">
                                                    <span className="block text-content-default">
                                                        {t(`crm.settings.templates.historyLine.${application.kind}` as Parameters<typeof t>[0], {
                                                            version: application.templateVersion,
                                                            when: formatDateTime(application.createdAt),
                                                        })}
                                                    </span>
                                                    {application.changed.length > 0 && (
                                                        <span className="block text-content-muted">
                                                            {t('crm.settings.templates.changedFields', { fields: fieldList(application.changed) })}
                                                        </span>
                                                    )}
                                                    {application.keptLocal.length > 0 && (
                                                        <span className="block text-content-muted">
                                                            {t('crm.settings.templates.keptFields', { fields: fieldList(application.keptLocal) })}
                                                        </span>
                                                    )}
                                                </span>
                                                <StatusBadge variant={outcome ? OUTCOME_VARIANT[outcome] : 'neutral'} size="sm">
                                                    {outcome
                                                        ? t(`crm.settings.templates.outcome.${outcome}` as Parameters<typeof t>[0])
                                                        : t('crm.settings.templates.outcomeOther')}
                                                </StatusBadge>
                                            </div>
                                        </ShadedRow>
                                    );
                                })}
                            </ul>
                        )}
                    </section>
                </div>
            </Sheet.Body>
        </Sheet>
    );
}
