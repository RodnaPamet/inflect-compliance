'use client';

/**
 * ONE CUT-OFF TEST (Infleqt Audit 7e): its window, the documents booked near the period end,
 * nearest first, the day the goods of each really moved, the documents nobody booked, and
 * what the test comes to: a correction to the stock at the period end, net and gross, in the
 * file's currency. The program concludes nothing.
 */
import { useCallback, useMemo, useState } from 'react';
import { FilePlus2 } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { EntityDetailLayout } from '@/components/layout/EntityDetailLayout';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { KPIStat } from '@/components/ui/metric';
import { MetaStrip } from '@/components/ui/meta-strip';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns, DataTable } from '@/components/ui/table';
import { TableTitleButton } from '@/components/ui/table-title-cell';
import { TextLink } from '@/components/ui/text-link';
import { Heading } from '@/components/ui/typography';
import type { CutoffDocumentView, CutoffDocumentsPageView, CutoffTestView } from '@/app-layer/usecases/audit-inventory-cutoff';
import { apiGet } from '@/lib/api-client';
import { CUTOFF_FLOWS } from '@/lib/audit-inventory/cutoff';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { extractMutationError } from '@/lib/mutations';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

import { datasetHref } from '../../../datasets/_components/dataset-ui';
import { RequestsReopened } from '../../../datasets/_components/RequestReopenedNotice';
import { countHref } from '../../counts/_components/count-ui';
import { OUTCOME_VARIANT, cutoffDocumentsPath, cutoffTestPath, standingOfCutoff, useCutoffCrumbs, useCutoffWords } from '../_components/cutoff-ui';
import { CutoffRaisedMark, RaisedMark, SourceFollowUpDialog, useCutoffFollowUpActions, useFollowUpDialog, useFollowUps, type CutoffRaise } from '../../_components/follow-ups';
import type { FollowUpKind } from '@/lib/audit-inventory/follow-ups';
import { SetCutoffAside } from './CutoffAside';
import { CutoffConclusion, type CutoffAt } from './CutoffConclusion';
import { CutoffDocumentSheet, type OpenDocument } from './CutoffDocumentSheet';

function HowMade({ tenantSlug, test }: { tenantSlug: string; test: CutoffTestView }) {
    const words = useCutoffWords();
    const { t, tData, day, moment, number } = words;
    return (
        <div className="space-y-1 text-sm text-content-muted wrap-anywhere" id="cutoff-how-made">
            <p>
                {t('result.file')}: {test.dataset.deleted ? t('result.deleted', { label: test.dataset.label }) : <TextLink href={datasetHref(tenantSlug, test.dataset.id)}>{test.dataset.label}</TextLink>}.{' '}
                {t('result.window', { end: day(test.periodEndOn), from: day(test.fromOn), to: day(test.toOn) })} {t('result.made', { name: test.madeBy.name ?? tData('someone'), at: moment(test.madeAt) })}
            </p>
            {test.count && (
                <p>
                    {t('result.count')}: <TextLink href={countHref(tenantSlug, test.count.id)}>{t('form.countName', { number: test.count.number, label: test.count.label })}</TextLink>, {day(test.count.countedOn)}.
                </p>
            )}
            {test.linesWithoutNumber > 0 && <p id="cutoff-without-number">{t('result.withoutNumber', { lines: number(test.linesWithoutNumber), value: test.linesWithoutNumberValue === null ? t('valueNotKnown') : words.cents(test.linesWithoutNumberValue, test.currency) })}</p>}
            <p>{t('result.supplierUnknown')}</p>
        </div>
    );
}

function Found({ test }: { test: CutoffTestView }) {
    const words = useCutoffWords();
    const { t, number, cents } = words;
    const { figures, currency } = test;
    return (
        <section className="space-y-default" aria-labelledby="cutoff-found-heading" id="cutoff-found">
            <Heading level={2} id="cutoff-found-heading">
                {t('result.found')}
            </Heading>
            <div className="grid grid-cols-1 gap-default md:grid-cols-3">
                <ShadedRow id="cutoff-found-checked">
                    <KPIStat label={t('result.checked')} value={t('result.checkedOf', { checked: number(figures.checked.documents), documents: number(figures.inScope.documents) })} description={t('result.valueOf', { checked: cents(figures.checked.value, currency), all: cents(figures.inScope.value, currency) })} />
                </ShadedRow>
                <ShadedRow id="cutoff-found-errors">
                    <KPIStat label={t('result.errors')} value={number(figures.errors)} description={[figures.notBooked > 0 ? t('result.notBooked', { count: number(figures.notBooked) }) : null, figures.errorsWithoutValue > 0 ? t('result.errorsWithoutValue', { count: number(figures.errorsWithoutValue) }) : null].filter(Boolean).join(' ') || undefined} />
                </ShadedRow>
                <ShadedRow id="cutoff-found-correction">
                    <KPIStat label={t('result.net')} value={words.correction(figures.net, currency)} description={t('result.gross', { amount: cents(figures.gross, currency) })} />
                </ShadedRow>
            </div>
            <p className="text-sm text-content-muted">{t('result.correctionMeans')}</p>
            {figures.notProduced > 0 && <p className="text-sm text-content-default">{t('result.notProduced', { count: number(figures.notProduced) })}</p>}
        </section>
    );
}

/** The last receipt and issue noted at the count, found in the file or not. */
function LastDocuments({ test }: { test: CutoffTestView }) {
    const { t, day } = useCutoffWords();
    if (test.lastDocuments.length === 0) return null;
    return (
        <section className="space-y-default" aria-labelledby="cutoff-last-heading" id="cutoff-last-documents">
            <Heading level={2} id="cutoff-last-heading">
                {t('last.title')}
            </Heading>
            <ul className="space-y-tight text-sm">
                {test.lastDocuments.map((one) => (
                    <ShadedRow as="li" key={`${one.flow} ${one.place} ${one.docNo}`} className="space-y-tight">
                        <span className="block text-content-emphasis wrap-anywhere">{t(`last.${one.flow}`, { docNo: one.docNo, place: one.place || t('last.noPlace') })}</span>
                        <span className="block text-content-default">
                            {one.bookedOn === null ? t('last.unreadable') : one.bookedOn.length === 0 ? t('last.notInFile') : t('last.booked', { days: one.bookedOn.map(day).join(', ') })}
                        </span>
                    </ShadedRow>
                ))}
            </ul>
        </section>
    );
}

/** Numbers missing from a run, as a question. */
function Missing({ test }: { test: CutoffTestView }) {
    const { t } = useCutoffWords();
    const flows = CUTOFF_FLOWS.filter((flow) => (test.missingNumbers[flow]?.length ?? 0) > 0);
    if (flows.length === 0) return null;
    return (
        <InlineNotice variant="info" id="cutoff-missing-numbers" title={t('missing.title')}>
            {flows.map((flow) => (
                <p key={flow} className="wrap-anywhere">
                    {t(`missing.${flow}`, { numbers: test.missingNumbers[flow]!.join(', ') })}
                </p>
            ))}
            <p>{t('missing.text')}</p>
        </InlineNotice>
    );
}

function useDocuments(testId: string) {
    const apiUrl = useTenantApiUrl();
    const first = useTenantSWR<CutoffDocumentsPageView>(cutoffDocumentsPath(testId), { keepPreviousData: false });
    const [further, setFurther] = useState<CutoffDocumentsPageView[]>([]);
    const [state, setState] = useState<'loading' | 'failed' | null>(null);
    const pages = useMemo(() => (first.data ? [first.data, ...further] : []), [first.data, further]);
    const next = pages.at(-1)?.nextAfter ?? null;
    const more = useCallback(async () => {
        if (next === null || state === 'loading') return;
        setState('loading');
        try {
            const page = await apiGet<CutoffDocumentsPageView>(apiUrl(cutoffDocumentsPath(testId, next)));
            setFurther((known) => [...known, page]);
            setState(null);
        } catch {
            setState('failed');
        }
    }, [apiUrl, testId, next, state]);
    const { mutate } = first;
    const readAgain = useCallback(() => {
        setFurther([]);
        void mutate();
    }, [mutate]);
    return { documents: pages.flatMap((page) => page.documents), unreadable: first.data?.unreadable ?? null, error: first.data ? undefined : first.error, loading: !first.data && !first.error, hasMore: next !== null, more, state, readAgain };
}

/** A document as a finding or a request names it: its number, the days and what the check found. */
function useDocumentLine(test: CutoffTestView) {
    const words = useCutoffWords();
    const { t, day } = words;
    return useCallback(
        (r: { docNo: string; flow: string; bookedOn: string | null; check: CutoffDocumentView['check'] }) =>
            [
                `${r.docNo}, ${t(`flow.${r.flow}`)}`,
                r.bookedOn === null ? t('notBooked.title') : `${t('documents.booked')} ${day(r.bookedOn)}`,
                ...(r.check?.movedOn ? [t('documents.moved', { day: day(r.check.movedOn) })] : []),
            ].join(', ') + (r.check ? `: ${t(`outcome.${r.check.outcome}`)}${r.check.correction ? `, ${words.correction(r.check.correction, test.currency)}` : ''}` : ''),
        [t, day, words, test.currency],
    );
}
const isErrorRow = (r: { check: CutoffDocumentView['check'] }) => r.check?.isError ?? false;

function Documents({ test, docs, onOpen, raise }: { test: CutoffTestView; docs: ReturnType<typeof useDocuments>; onOpen: (open: OpenDocument | 'FIND') => void; /** Given to whoever may raise a finding or ask the client. */ raise?: CutoffRaise }) {
    const words = useCutoffWords();
    const { t, tData, day, number } = words;
    const lineOf = useDocumentLine(test);
    const batchActions = useCutoffFollowUpActions<CutoffDocumentView>(raise, isErrorRow, lineOf);
    const columns = useMemo(
        () =>
            createColumns<CutoffDocumentView>([
                {
                    id: 'docNo',
                    header: t('documents.docNo'),
                    accessorFn: (r) => r.docNo,
                    // A button: while rows can be chosen a click on the row chooses it, and this opens the document.
                    cell: ({ row: { original: r } }) => (
                        <span className="wrap-anywhere">
                            <TableTitleButton onClick={() => onOpen({ kind: 'BOOKED', document: r })}>{r.docNo}</TableTitleButton>
                        </span>
                    ),
                },
                { id: 'flow', header: t('documents.flow'), accessorFn: (r) => r.flow, cell: ({ row: { original: r } }) => t(`flow.${r.flow}`) },
                {
                    id: 'booked',
                    header: t('documents.booked'),
                    accessorFn: (r) => r.bookedOn,
                    cell: ({ row: { original: r } }) => (
                        <span className="block tabular-nums">
                            {day(r.bookedOn)}
                            <span className="block text-xs text-content-muted">{t(`side.${r.side}`)}</span>
                        </span>
                    ),
                },
                {
                    id: 'value',
                    header: t('documents.value'),
                    accessorFn: (r) => r.value,
                    cell: ({ row: { original: r } }) => (
                        <span className="block tabular-nums">
                            {r.value === null ? t('valueNotKnown') : words.cents(r.value.replace('-', ''), test.currency)}
                            <span className="block text-xs text-content-muted">{t('documents.lines', { count: r.lines, lines: number(r.lines) })}</span>
                        </span>
                    ),
                },
                {
                    id: 'check',
                    header: t('documents.check'),
                    accessorFn: (r) => r.check?.outcome ?? 'NOT_CHECKED',
                    cell: ({ row: { original: r } }) => (
                        <span className="block space-y-1">
                            <StatusBadge size="sm" variant={OUTCOME_VARIANT[r.check?.outcome ?? 'NOT_CHECKED']}>
                                {t(`outcome.${r.check?.outcome ?? 'NOT_CHECKED'}`)}
                            </StatusBadge>
                            {r.check?.movedOn && <span className="block text-xs text-content-muted">{t('documents.moved', { day: day(r.check.movedOn) })}</span>}
                            <CutoffRaisedMark raise={raise} row={r} />
                        </span>
                    ),
                },
            ]),
        [t, words, day, number, test.currency, raise, onOpen],
    );
    return (
        <section className="space-y-default" aria-labelledby="cutoff-documents-heading" id="cutoff-documents">
            <div className="flex flex-wrap items-center justify-between gap-tight">
                <Heading level={2} id="cutoff-documents-heading">
                    {t('documents.title')}
                </Heading>
                {test.can.record && (
                    <Button variant="secondary" size="sm" onClick={() => onOpen('FIND')} id="cutoff-add-document" icon={<FilePlus2 className="size-4" aria-hidden="true" />}>
                        {t('paper.action')}
                    </Button>
                )}
            </div>
            <p className="text-sm text-content-muted">{t('documents.text')}</p>
            {docs.unreadable !== null ? (
                <InlineNotice variant="info" id="cutoff-documents-unreadable">
                    {t(`documents.unreadable.${docs.unreadable === 'DATASET_LINES_REMOVED' ? 'removed' : 'gone'}`)}
                </InlineNotice>
            ) : (
                <>
                    <DataTable<CutoffDocumentView>
                        data-testid="cutoff-documents-table"
                        data={docs.documents}
                        columns={columns}
                        getRowId={(r) => `${r.flow} ${r.bookedOn} ${r.docNo}`}
                        onRowClick={(row) => onOpen({ kind: 'BOOKED', document: row.original })}
                        selectionEnabled={raise !== undefined}
                        batchActions={batchActions}
                        loading={docs.loading}
                        error={docs.error ? extractMutationError(docs.error, tData('loadFailed')) : undefined}
                        resourceName={(plural) => (plural ? t('documents.plural') : t('documents.singular'))}
                        emptyState={t('documents.none')}
                    />
                    {docs.hasMore && (
                        <Button variant="secondary" size="sm" onClick={() => void docs.more()} loading={docs.state === 'loading'} id="cutoff-documents-more">
                            {t('documents.more')}
                        </Button>
                    )}
                    {docs.state === 'failed' && (
                        <InlineNotice variant="error" id="cutoff-documents-more-failed">
                            {tData('loadFailed')}
                        </InlineNotice>
                    )}
                </>
            )}
        </section>
    );
}

/** The documents nobody booked, added from the paper. */
function NotBooked({ test, raise }: { test: CutoffTestView; raise?: CutoffRaise }) {
    const words = useCutoffWords();
    const { t, day } = words;
    const tActs = useTranslations('auditInventoryExceptionLinks');
    const lineOf = useDocumentLine(test);
    if (test.notBooked.length === 0) return null;
    const markOf = (one: CutoffTestView['notBooked'][number]) => (raise ? raise.followUps.of({ source: 'CUTOFF', testId: test.id, docNo: one.docNo, flow: one.flow, bookedOn: null }) : []);
    // Each error not raised this way before: all of them at once, as one matter.
    const unraised = (kind: FollowUpKind) => test.notBooked.filter((one) => one.isError && !markOf(one).some((raised) => raised.kind === kind));
    const ask = (kind: FollowUpKind) =>
        raise?.onAsk(kind, { source: 'CUTOFF', testId: test.id, rows: unraised(kind).map((one) => ({ docNo: one.docNo, flow: one.flow, bookedOn: null, line: lineOf({ ...one, bookedOn: null, check: one }) })) });
    return (
        <section className="space-y-default" aria-labelledby="cutoff-not-booked-heading" id="cutoff-not-booked">
            <div className="flex flex-wrap items-center justify-between gap-tight">
                <Heading level={2} id="cutoff-not-booked-heading">
                    {t('notBooked.title')}
                </Heading>
                {raise && (
                    <div className="flex flex-wrap gap-tight">
                        {unraised('FINDING').length > 0 && (
                            <Button variant="secondary" size="sm" onClick={() => ask('FINDING')} id="cutoff-not-booked-raise-finding">
                                {tActs('raiseFinding')}
                            </Button>
                        )}
                        {unraised('REQUEST').length > 0 && (
                            <Button variant="secondary" size="sm" onClick={() => ask('REQUEST')} id="cutoff-not-booked-ask-client">
                                {tActs('askClient')}
                            </Button>
                        )}
                    </div>
                )}
            </div>
            <ul className="space-y-tight text-sm">
                {test.notBooked.map((one) => (
                    <ShadedRow as="li" key={`${one.flow} ${one.docNo}`} className="flex flex-wrap items-center justify-between gap-tight">
                        <span className="min-w-0 wrap-anywhere">
                            <span className="block font-medium text-content-emphasis">
                                {one.docNo}, {t(`flow.${one.flow}`)}
                            </span>
                            <span className="block text-content-muted">{one.movedOn ? t('check.movedOnSaid', { day: day(one.movedOn) }) : t('check.notProducedSaid')}</span>
                            <RaisedMark raised={markOf(one)} />
                        </span>
                        <StatusBadge size="sm" variant={OUTCOME_VARIANT[one.outcome]}>
                            {one.isError ? words.correction(one.correction, test.currency) : t(`outcome.${one.outcome}`)}
                        </StatusBadge>
                    </ShadedRow>
                ))}
            </ul>
        </section>
    );
}

export function CutoffClient({ tenantSlug, testId }: { tenantSlug: string; testId: string }) {
    const words = useCutoffWords();
    const { t, tCount, tData, moment } = words;
    const { data: test, error, mutate } = useTenantSWR<CutoffTestView>(cutoffTestPath(testId), { keepPreviousData: false });
    const crumbs = useCutoffCrumbs(tenantSlug, test?.audit);
    const docs = useDocuments(testId);
    const followUps = useFollowUps(test?.audit.id ?? null);
    const dialog = useFollowUpDialog();
    const raise = useMemo<CutoffRaise | undefined>(() => (test?.can.record ? { testId, followUps, onAsk: dialog.ask } : undefined), [test?.can.record, testId, followUps, dialog.ask]);
    const [settingAside, setSettingAside] = useState(false);
    const [open, setOpen] = useState<OpenDocument | 'FIND' | null>(null);
    const onTest = useCallback((next: CutoffTestView) => void mutate(next, { revalidate: false }), [mutate]);
    const { readAgain: readDocs } = docs;
    const readAgain = useCallback(() => {
        void mutate();
        readDocs();
    }, [mutate, readDocs]);
    const at: CutoffAt | null = test ? { test, onTest, readAgain } : null;
    const concluded = test && standingOfCutoff(test);
    return (
        <EntityDetailLayout
            id="cutoff-detail"
            back={{ smart: true }}
            breadcrumbs={[...crumbs, { label: test ? words.name(test) : t('title') }]}
            title={test ? words.name(test) : t('title')}
            loading={!test && !error}
            error={error && !test ? { message: extractMutationError(error, tData('loadFailed')), onRetry: () => void mutate() } : null}
            meta={
                test && (
                    <MetaStrip
                        items={[
                            { kind: 'status', label: t('result.state'), value: t(test.setAside ? 'result.setAside' : 'result.inUse'), variant: test.setAside ? 'neutral' : 'success', id: 'cutoff-state' },
                            ...(test.setAside ? [] : [{ kind: 'status' as const, label: tCount('conclusion.title'), value: tCount(`conclusion.state.${concluded!.key}`), variant: concluded!.variant, id: 'cutoff-concluded' }]),
                        ]}
                    />
                )
            }
            actions={
                test?.can.setAside && (
                    <Button variant="secondary" size="sm" onClick={() => setSettingAside(true)} id="cutoff-set-aside">
                        {t('aside.action')}
                    </Button>
                )
            }
        >
            {test && at && (
                <div className="space-y-section">
                    <div className="space-y-default">
                        {test.setAside && (
                            <InlineNotice variant="info" id="cutoff-aside" title={t('aside.isAside')}>
                                <p>{t('aside.by', { name: test.setAside.by.name ?? tData('someone'), at: moment(test.setAside.at), why: t(`aside.code.${test.setAside.code}`) })}</p>
                                {test.setAside.note && <p className="wrap-anywhere">{test.setAside.note}</p>}
                            </InlineNotice>
                        )}
                        {test.closed && (
                            <p className="text-sm text-content-muted" id="cutoff-closed">
                                {t(test.audit.status === 'CANCELLED' ? 'closed.CANCELLED' : 'closed.COMPLETED')}
                            </p>
                        )}
                        <RequestsReopened tenantSlug={tenantSlug} reopened={test.requestsReopened} mayImport={test.can.setAside} />
                        {test.warnings.map((warning) => (
                            <InlineNotice key={warning} variant="warning" id={`cutoff-warning-${warning}`}>
                                {t(`warning.${warning}`, { day: test.lastDayInFile ? words.day(test.lastDayInFile) : '', end: words.day(test.periodEndOn), lines: words.number(test.linesWithoutNumber) })}
                            </InlineNotice>
                        ))}
                        <HowMade tenantSlug={tenantSlug} test={test} />
                    </div>
                    <Found test={test} />
                    <LastDocuments test={test} />
                    <Missing test={test} />
                    <Documents test={test} docs={docs} onOpen={setOpen} raise={raise} />
                    <NotBooked test={test} raise={raise} />
                    <SourceFollowUpDialog dialog={dialog} followUps={followUps} />
                    <CutoffConclusion at={at} />
                    {open && (
                        <CutoffDocumentSheet
                            key={open === 'FIND' ? 'find' : open.kind === 'BOOKED' ? `${open.document.flow} ${open.document.bookedOn} ${open.document.docNo}` : `${open.flow} ${open.docNo}`}
                            test={test}
                            open={open}
                            readAgain={readAgain}
                            onRecorded={(answer) => {
                                onTest(answer.test);
                                readDocs();
                                setOpen(null);
                            }}
                            onClose={() => setOpen(null)}
                        />
                    )}
                    {settingAside && (
                        <SetCutoffAside
                            test={test}
                            onClose={() => setSettingAside(false)}
                            onSetAside={(next) => {
                                setSettingAside(false);
                                onTest(next);
                            }}
                        />
                    )}
                </div>
            )}
        </EntityDetailLayout>
    );
}
