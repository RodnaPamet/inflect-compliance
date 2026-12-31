'use client';

/**
 * One execution in a sheet (Islestone module A35e; Islestone's
 * `ExecutionLogView.tsx`, sub-phase 5.1b, same licensor): its rule, its event,
 * the item it is about as the viewer may see it, how it ended and why, the
 * other executions of its cascade, and for a viewer who makes rules "Cancel
 * execution" while it has not ended, "Run again" once it has. Loaded when an
 * execution is opened.
 */
import { useTranslations } from 'next-intl';
import { Fragment, useMemo, useState } from 'react';

import Link, { TextLink } from '@/components/pm/links';
import { useWorkItemRefs } from '@/components/pm/pages/editor/use-page-references';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/hooks';
import { Sheet } from '@/components/ui/sheet';
import { TextButton } from '@/components/ui/text-link';
import { AUTOMATION_PAGES, type AutomationExecutionData } from '@/lib/pm/automation/types';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { Heading } from '@inflect/ui/components/ui/typography';
import { formatDateTime } from '@inflect/ui/lib/format-date';

import { ExecutionStatusBadge, useReasonWords } from './automation-parts';
import { triggerWords } from './rule-words';
import { automationRefusal, useAutomationWrites, useCascade, useExecution } from './use-automations';

interface ExecutionSheetProps {
    executionId: string;
    /** The viewer may cancel an execution and run a rule again. */
    manage: boolean;
    onClose: () => void;
    onOpen: (id: string) => void;
}

/** The item an execution is about, when its event names one: the entity itself, or the event's `workItemId`. */
export function executionItemId(e: Pick<AutomationExecutionData, 'entityType' | 'entityId' | 'payload'>): string | null {
    if (e.entityType === 'WorkItem') return e.entityId;
    const { data } = (e.payload ?? {}) as { data?: { workItemId?: unknown } | null };
    return typeof data?.workItemId === 'string' ? data.workItemId : null;
}

export function ExecutionSheet({ executionId, onClose, ...rest }: ExecutionSheetProps) {
    const t = useTranslations('modules.pm.automations');
    const { data: execution, error } = useExecution(executionId);
    const title = t('execution.title');
    return (
        <Sheet open onOpenChange={(next: boolean) => !next && onClose()} title={title} size="lg">
            <Sheet.Header title={title} />
            <Sheet.Body>
                <div className="space-y-section" data-testid="pm-automation-execution-sheet">
                    {execution ? (
                        <ExecutionDetails execution={execution} {...rest} />
                    ) : error ? (
                        <p role="alert" className="text-sm text-content-error">
                            {t('execution.notFound')}
                        </p>
                    ) : (
                        <p className="text-sm text-content-muted">{t('loading')}</p>
                    )}
                </div>
            </Sheet.Body>
        </Sheet>
    );
}

function ExecutionDetails({ execution, manage, onOpen }: Omit<ExecutionSheetProps, 'executionId' | 'onClose'> & { execution: AutomationExecutionData }) {
    const t = useTranslations('modules.pm.automations');
    const reasonWords = useReasonWords();
    const tenantHref = useTenantHref();
    const toast = useToast();
    const writes = useAutomationWrites();
    const [busy, setBusy] = useState(false);
    const { data: cascade } = useCascade(execution.rootExecutionId ?? execution.id);
    const others = (cascade?.items ?? []).filter((e) => e.id !== execution.id);
    const ended = execution.status !== 'PENDING' && execution.status !== 'RUNNING';
    const itemId = executionItemId(execution);

    const act = async (send: () => Promise<unknown>, done: string) => {
        setBusy(true);
        try {
            await send();
            toast.success(done);
        } catch (err) {
            toast.error(automationRefusal(err, t('writes.failed')));
        } finally {
            setBusy(false);
        }
    };
    const facts = [
        {
            label: t('col.rule'),
            value: (
                <TextLink href={tenantHref(AUTOMATION_PAGES.rule(execution.ruleId))} className="max-w-full wrap-anywhere">
                    {execution.ruleName}
                </TextLink>
            ),
        },
        { label: t('col.trigger'), value: triggerWords(t, execution.triggerEvent) },
        { label: t('execution.cause'), value: t(`cause.${execution.triggeredBy}`) },
        ...(itemId ? [{ label: t('execution.item'), value: <ItemLink itemId={itemId} /> }] : []),
        { label: t('col.depth'), value: execution.depth },
        { label: t('execution.started'), value: formatDateTime(execution.startedAt) },
        { label: t('execution.finished'), value: formatDateTime(execution.finishedAt) },
    ];

    return (
        <>
            <section aria-label={t('execution.summary')} className="space-y-default">
                <div className="flex flex-wrap items-center gap-tight">
                    <ExecutionStatusBadge status={execution.status} />
                    {execution.failureReason && <span className="text-sm text-content-muted">{reasonWords(execution.failureReason)}</span>}
                </div>
                {execution.failureDetail && <p className="text-sm">{execution.failureDetail}</p>}
                <dl className="grid grid-cols-1 gap-tight text-sm sm:grid-cols-[max-content_1fr] sm:gap-x-default">
                    {facts.map((f) => (
                        <Fragment key={f.label}>
                            <dt className="text-content-muted">{f.label}</dt>
                            <dd>{f.value}</dd>
                        </Fragment>
                    ))}
                </dl>
                {manage &&
                    (ended ? (
                        <Button variant="secondary" loading={busy} text={t('execution.runAgain')} onClick={() => void act(() => writes.runAgain(execution.ruleId, execution.id), t('execution.queued'))} />
                    ) : (
                        <Button variant="secondary" loading={busy} text={t('execution.cancel')} onClick={() => void act(() => writes.cancel(execution.id), t('execution.cancelled'))} />
                    ))}
            </section>
            <section aria-labelledby="pm-automation-cascade" className="space-y-default">
                <Heading level={2} id="pm-automation-cascade">
                    {t('execution.cascade')}
                </Heading>
                {others.length === 0 ? (
                    <p className="text-sm text-content-muted">{t('execution.alone')}</p>
                ) : (
                    <ul className="divide-y divide-border-subtle text-sm" aria-labelledby="pm-automation-cascade">
                        {others.map((e) => (
                            <li key={e.id} className="flex flex-wrap items-center justify-between gap-tight py-2">
                                <TextButton className="max-w-full text-left wrap-anywhere" onClick={() => onOpen(e.id)}>
                                    {t('execution.cascadeRow', { rule: e.ruleName, depth: e.depth })}
                                </TextButton>
                                <ExecutionStatusBadge status={e.status} />
                            </li>
                        ))}
                    </ul>
                )}
            </section>
        </>
    );
}

/** The execution's item by its key and title, as the viewer may see it now; one that is gone reads as one they may not see. */
function ItemLink({ itemId }: { itemId: string }) {
    const t = useTranslations('modules.pm.automations');
    const tenantHref = useTenantHref();
    const ids = useMemo(() => [itemId], [itemId]);
    const ref = useWorkItemRefs(ids).get(itemId);
    if (!ref) return <span className="text-content-muted">{t('execution.itemLoading')}</span>;
    if (ref.access !== 'read') return <span className="text-content-muted">{t('execution.itemHidden')}</span>;
    return (
        <Link href={tenantHref(`/pm/work-items/${encodeURIComponent(ref.key)}`)} className="text-content-emphasis hover:underline">
            {t('execution.itemLabel', { key: ref.key, title: ref.title })}
        </Link>
    );
}
