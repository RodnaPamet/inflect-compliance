'use client';

/**
 * WHAT A CUT-OFF TEST IS MADE WITH (Infleqt Audit 7e): the client's movements, the last day
 * of the period, and how many days either side of it are looked at. A count may be named, so
 * the window can reach its day and its last documents are looked for.
 */
import { useEffect, useRef, useState } from 'react';

import { PageHeader } from '@/components/layout/PageHeader';
import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { EmptyState } from '@/components/ui/empty-state';
import { FormField } from '@/components/ui/form-field';
import { FormSection } from '@/components/ui/form-section';
import { InlineNotice } from '@/components/ui/inline-notice';
import { NumberStepper } from '@/components/ui/number-stepper';
import { Skeleton } from '@/components/ui/skeleton';
import { TextLink } from '@/components/ui/text-link';
import type { CutoffTestView, CutoffTestsView } from '@/app-layer/usecases/audit-inventory-cutoff';
import { apiPost } from '@/lib/api-client';
import { CUTOFF_DAYS_MAX, CUTOFF_DAYS_PROPOSED, CUTOFF_DAYS_TO_COUNT_MAX, windowOf, windowRefusal } from '@/lib/audit-inventory/cutoff';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useUnsavedChangesWarning, useUnsavedNavigationGuard } from '@/lib/hooks/use-unsaved-changes-warning';
import { extractMutationError } from '@/lib/mutations';
import { useGuardedPush } from '@/lib/nav/use-guarded-push';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

import { AuditPicker, useAuditChoice } from '../../../datasets/_components/AuditPicker';
import { datasetsHref } from '../../../datasets/_components/dataset-ui';
import { askHref } from '../../_components/inventory-ui';
import { FileChoice } from '../../valuation/new/Choices';
import { CUTOFF_PATH, cutoffHref, cutoffTestsPath, newCutoffHref, useCutoffCrumbs, useCutoffWords } from '../_components/cutoff-ui';

const NO_COUNT = '-';

export function NewCutoffClient({ tenantSlug, initialAuditId }: { tenantSlug: string; initialAuditId?: string }) {
    const words = useCutoffWords();
    const { t, tInventory, tData, number, day } = words;
    const push = useGuardedPush();
    const apiUrl = useTenantApiUrl();
    const { audits, auditId, choose, error: auditsFailed } = useAuditChoice(initialAuditId, (id) => newCutoffHref(tenantSlug, id), true);
    const crumbs = useCutoffCrumbs(tenantSlug, auditId ? { id: auditId } : undefined);
    const view = useTenantSWR<CutoffTestsView>(auditId ? cutoffTestsPath(auditId) : null, { keepPreviousData: false, revalidateOnFocus: false, revalidateOnReconnect: false });
    const choices = view.data?.choices;

    const [fileId, setFileId] = useState<string | undefined>();
    const [periodEnd, setPeriodEnd] = useState<string | undefined>();
    const [before, setBefore] = useState(CUTOFF_DAYS_PROPOSED);
    const [after, setAfter] = useState(CUTOFF_DAYS_PROPOSED);
    const [countId, setCountId] = useState(NO_COUNT);
    const [touched, setTouched] = useState(false);
    const [busy, setBusy] = useState(false);
    const [said, setSaid] = useState<string | null>(null);
    const [madeId, setMadeId] = useState<string | null>(null);
    const sent = useRef<{ body: string; key: string } | null>(null);

    const usable = choices?.movements.filter(({ why }) => why === null) ?? [];
    const file = choices?.movements.find(({ datasetId }) => datasetId === fileId) ?? usable[0] ?? choices?.movements[0];
    // Proposed: the newest stock list's day, else the last day of the file.
    const end = periodEnd ?? choices?.listDays[0] ?? file?.periodEnd;
    const counts = choices?.counts.filter(({ setAside }) => !setAside) ?? [];
    const count = counts.find((one) => one.countId === countId) ?? null;
    const reach = end ? windowRefusal(end, before, after, count?.countedOn ?? null) : 'DAYS_INVALID';
    const window = end ? windowOf(end, before, after) : null;

    useUnsavedChangesWarning(touched && madeId === null);
    useUnsavedNavigationGuard(touched && madeId === null, t('form.leaveConfirm'));
    useEffect(() => {
        if (madeId !== null) push(cutoffHref(tenantSlug, madeId));
    }, [madeId, push, tenantSlug]);
    const answer = () => (setTouched(true), setSaid(null));

    async function send() {
        if (!file || file.why !== null || !end || reach !== null) return;
        const body = { auditId: view.data!.audit.id, datasetId: file.datasetId, periodEndOn: end, daysBefore: before, daysAfter: after, countId: count?.countId ?? null };
        const json = JSON.stringify(body);
        // An answer that was lost on the way is asked for again with the same key.
        if (sent.current?.body !== json) sent.current = { body: json, key: crypto.randomUUID() };
        setBusy(true);
        setSaid(null);
        try {
            setMadeId((await apiPost<CutoffTestView>(apiUrl(CUTOFF_PATH), { ...body, commandKey: sent.current.key })).id);
        } catch (err) {
            setSaid(words.refusal(err));
            setBusy(false);
        }
    }

    const failed = auditsFailed ?? (view.data ? undefined : view.error);
    const most = count ? Math.max(CUTOFF_DAYS_MAX, CUTOFF_DAYS_TO_COUNT_MAX) : CUTOFF_DAYS_MAX;
    return (
        <div className="space-y-section" id="cutoff-new-page">
            <PageHeader back={{ smart: true }} breadcrumbs={[...crumbs, { label: t('form.crumb') }]} title={t('form.title')} description={t('form.description')} />
            {audits?.length === 0 ? (
                <EmptyState title={tData('list.noAuditsTitle')} description={t('form.needsOpenAudit')} primaryAction={{ label: tData('list.toAudits'), href: `/t/${tenantSlug}/audits` }} />
            ) : (
                <AuditPicker
                    audits={audits}
                    auditId={auditId}
                    onChoose={(id) => {
                        choose(id);
                        setFileId(undefined);
                        setPeriodEnd(undefined);
                        setCountId(NO_COUNT);
                    }}
                />
            )}
            {failed && (
                <InlineNotice variant="error" id="cutoff-new-failed">
                    {extractMutationError(failed, tData('loadFailed'))}
                </InlineNotice>
            )}
            {auditId && !failed && !view.data && <Skeleton className="h-64" />}
            {view.data && !view.data.can.make && (
                <InlineNotice variant="info" id="cutoff-new-refused">
                    {t(view.data.closed ? 'refused.AUDIT_CLOSED' : 'form.mayNot')}
                </InlineNotice>
            )}
            {view.data?.can.make && choices && (
                <form
                    className="space-y-section"
                    noValidate
                    onSubmit={(e) => {
                        e.preventDefault();
                        void send();
                    }}
                >
                    <fieldset disabled={busy} className="min-w-0 space-y-section border-0 p-0">
                        <FormSection title={t('form.whatSection')}>
                            {choices.movements.length === 0 ? (
                                <InlineNotice variant="info" id="cutoff-no-movements">
                                    {t('form.movementsMissing')} {auditId && <TextLink href={askHref(tenantSlug, auditId, 'MOVEMENTS')}>{tInventory('askAction.MOVEMENTS')}</TextLink>}
                                </InlineNotice>
                            ) : (
                                <FileChoice
                                    id="cutoff-file"
                                    label={t('form.file')}
                                    files={choices.movements.map(({ datasetId, label, periodStart, periodEnd: last }) => ({ datasetId, label: `${label}, ${periodStart ? `${day(periodStart)} – ` : ''}${day(last)}` }))}
                                    chosen={file?.datasetId}
                                    error={file?.why ? tInventory(`why.${file.why}`) : undefined}
                                    onChoose={(id) => (answer(), setFileId(id))}
                                />
                            )}
                            {file?.why === 'DOCUMENT_NUMBER_MISSING' && auditId && (
                                <p className="text-sm text-content-muted">
                                    <TextLink href={datasetsHref(tenantSlug, auditId)}>{t('form.toData')}</TextLink>
                                </p>
                            )}
                        </FormSection>

                        <FormSection title={t('form.windowSection')} description={t('form.windowText')}>
                            <FormField label={t('form.periodEnd')} description={choices.listDays.length > 0 ? t('form.periodEndHint') : undefined} required className="max-w-xs">
                                <DatePicker id="cutoff-period-end" value={end ? parseYMD(end) : null} onChange={(next) => next && (answer(), setPeriodEnd(toYMD(next)!))} />
                            </FormField>
                            {counts.length > 0 && (
                                <FileChoice
                                    id="cutoff-count"
                                    label={t('form.count')}
                                    files={[{ datasetId: NO_COUNT, label: t('form.noCount') }, ...counts.map((one) => ({ datasetId: one.countId, label: `${t('form.countName', { number: one.number, label: one.label })}, ${day(one.countedOn)}` }))]}
                                    chosen={countId}
                                    onChoose={(id) => (answer(), setCountId(id))}
                                />
                            )}
                            <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                                <FormField label={t('form.daysBefore')} required>
                                    <NumberStepper id="cutoff-days-before" value={before} onChange={(next) => (answer(), setBefore(next))} min={1} max={most} />
                                </FormField>
                                <FormField label={t('form.daysAfter')} required>
                                    <NumberStepper id="cutoff-days-after" value={after} onChange={(next) => (answer(), setAfter(next))} min={1} max={most} />
                                </FormField>
                            </div>
                            {window && reach === null && (
                                <p className="text-sm text-content-muted" id="cutoff-window">
                                    {t('form.window', { from: day(window.from), to: day(window.to) })}
                                </p>
                            )}
                            {reach !== null && end && (
                                <p role="alert" className="text-sm text-content-error" id="cutoff-window-error">
                                    {t('refused.DAYS_INVALID', { max: number(CUTOFF_DAYS_MAX) })}
                                </p>
                            )}
                        </FormSection>
                    </fieldset>
                    {said && (
                        <InlineNotice variant="error" id="cutoff-new-said">
                            {said}
                        </InlineNotice>
                    )}
                    <div className="flex flex-wrap gap-compact">
                        <Button type="submit" variant="primary" loading={busy} disabled={busy || !file || file.why !== null || reach !== null} id="cutoff-make">
                            {t('form.make')}
                        </Button>
                    </div>
                </form>
            )}
        </div>
    );
}
