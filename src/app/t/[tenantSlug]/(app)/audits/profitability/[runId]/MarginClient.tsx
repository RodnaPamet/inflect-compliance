'use client';

/**
 * ONE MARGIN (Infleqt Audit 8a, 8b): the whole, what it found and what the auditor decides and
 * concludes of it, each period, each product group, and the products with the largest revenue,
 * each with every period it sold in. Everything shown is what the run stored; nothing is worked
 * out here but a percentage of two stored figures.
 */
import { useCallback, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';

import { EntityDetailLayout } from '@/components/layout/EntityDetailLayout';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { KPIStat } from '@/components/ui/metric';
import { MetaStrip } from '@/components/ui/meta-strip';
import { Modal } from '@/components/ui/modal';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { ShadedRow } from '@/components/ui/shaded-row';
import { createColumns, DataTable } from '@/components/ui/table';
import { TextLink } from '@/components/ui/text-link';
import { Textarea } from '@/components/ui/textarea';
import { Heading } from '@/components/ui/typography';
import type { MarginResultRow, MarginResultsPageView, MarginRunView } from '@/app-layer/usecases/audit-inventory-margin';
import { apiGet, apiPatch } from '@/lib/api-client';
import { REASON_MAX } from '@/lib/audit-inventory/count';
import type { MarginCell, MarginFigure, MarginPeriodFigure } from '@/lib/audit-inventory/margin';
import { RUN_SET_ASIDE_CODES, type RunSetAsideCode } from '@/lib/audit-inventory/runs';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { extractMutationError } from '@/lib/mutations';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

import { datasetHref } from '../../datasets/_components/dataset-ui';
import { RequestsReopened } from '../../datasets/_components/RequestReopenedNotice';
import { runPath } from '../../inventory/valuation/_components/valuation-ui';
import { standingOfConclusion } from '../../inventory/counts/_components/count-ui';
import { marginHref, marginResultsPath, useMarginCrumbs, useMarginWords, type MarginWords } from '../_components/margin-ui';
import { MarginExceptions } from './MarginExceptions';

type GroupRow = MarginFigure & { key: string; group: string | null };

/** Revenue, cost, margin and its rate, as every table here shows them. */
function figureColumns<T extends MarginFigure>(words: MarginWords, currency: string | null) {
    const { t, cents, number } = words;
    return [
        { id: 'revenue', header: t('run.revenue'), accessorFn: (r: T) => Number(r.revenue), cell: ({ row: { original: r } }: { row: { original: T } }) => <span className="tabular-nums">{cents(r.revenue, currency)}</span> },
        {
            id: 'cost',
            header: t('run.cost'),
            accessorFn: (r: T) => Number(r.cost),
            cell: ({ row: { original: r } }: { row: { original: T } }) => (
                <span className="block tabular-nums">
                    {cents(r.cost, currency)}
                    {r.costedLines < r.lines && <span className="block text-xs text-content-muted">{t('run.lines', { costed: number(r.costedLines), lines: number(r.lines) })}</span>}
                    {r.purchaseCostedLines > 0 && <span className="block text-xs text-content-muted">{t('run.fromPurchases', { count: r.purchaseCostedLines })}</span>}
                </span>
            ),
        },
        { id: 'margin', header: t('run.margin'), accessorFn: (r: T) => (r.margin === null ? null : Number(r.margin)), cell: ({ row: { original: r } }: { row: { original: T } }) => <span className="tabular-nums">{r.margin === null ? '—' : cents(r.margin, currency)}</span> },
        { id: 'percent', header: t('run.marginPercent'), accessorFn: (r: T) => r.margin, cell: ({ row: { original: r } }: { row: { original: T } }) => <span className="tabular-nums">{words.percent(r)}</span> },
    ];
}

function Whole({ run }: { run: MarginRunView }) {
    const words = useMarginWords();
    const { t, cents, number, items, groupCount } = words;
    const { all } = run.figures;
    const currency = run.list.currency;
    return (
        <section className="space-y-default" aria-labelledby="margin-whole-heading" id="margin-whole">
            <Heading level={2} id="margin-whole-heading">
                {t('run.figures')}
            </Heading>
            <div className="grid grid-cols-1 gap-default md:grid-cols-4">
                <ShadedRow>
                    <KPIStat label={t('run.revenue')} value={cents(all.revenue, currency)} description={`${items(all.items)} · ${groupCount(all.groups)}`} id="margin-revenue" />
                </ShadedRow>
                <ShadedRow>
                    <KPIStat label={t('run.cost')} value={cents(all.cost, currency)} description={t('run.lines', { costed: number(all.costedLines), lines: number(all.lines) })} id="margin-cost" />
                </ShadedRow>
                <ShadedRow>
                    <KPIStat label={t('run.margin')} value={all.margin === null ? '—' : cents(all.margin, currency)} description={all.purchaseCostedLines > 0 ? t('run.fromPurchases', { count: all.purchaseCostedLines }) : undefined} id="margin-margin" />
                </ShadedRow>
                <ShadedRow>
                    <KPIStat label={t('run.marginPercent')} value={words.percent(all)} id="margin-percent" />
                </ShadedRow>
            </div>
        </section>
    );
}

function Periods({ run }: { run: MarginRunView }) {
    const words = useMarginWords();
    const { t } = words;
    const columns = useMemo(
        () =>
            createColumns<MarginPeriodFigure>([
                {
                    id: 'period',
                    header: t('run.period'),
                    accessorFn: (r) => r.startOn,
                    cell: ({ row: { original: r } }) => (
                        <span className="block">
                            {words.periodName(r.startOn, run.parameters.period)}
                            {r.partial && <span className="block text-xs text-content-muted">{t('run.partial')}</span>}
                        </span>
                    ),
                },
                ...figureColumns<MarginPeriodFigure>(words, run.list.currency),
            ]),
        [t, words, run.parameters.period, run.list.currency],
    );
    return (
        <section className="space-y-default" aria-labelledby="margin-periods-heading">
            <Heading level={2} id="margin-periods-heading">
                {t('run.periods')}
            </Heading>
            <DataTable data-testid="margin-periods-table" data={run.figures.periods} columns={columns} getRowId={(r) => r.startOn} selectionEnabled={false} resourceName={(plural) => t(plural ? 'run.periods' : 'run.period')} />
        </section>
    );
}

function Groups({ run }: { run: MarginRunView }) {
    const words = useMarginWords();
    const { t } = words;
    const rows = useMemo<GroupRow[]>(
        () => [
            ...run.figures.groups.map(({ group, all }) => ({ ...all, key: group === null ? '-' : `=${group}`, group })),
            ...(run.figures.otherGroups ? [{ ...run.figures.otherGroups.all, key: 'others', group: t('run.otherGroups', { count: run.figures.otherGroups.groups }) }] : []),
        ],
        [run.figures, t],
    );
    const columns = useMemo(
        () => createColumns<GroupRow>([{ id: 'group', header: t('run.group'), accessorFn: (r) => r.group ?? '', cell: ({ row: { original: r } }) => <span className="wrap-anywhere">{words.group(r.group)}</span> }, ...figureColumns<GroupRow>(words, run.list.currency)]),
        [t, words, run.list.currency],
    );
    return (
        <section className="space-y-default" aria-labelledby="margin-groups-heading">
            <Heading level={2} id="margin-groups-heading">
                {t('run.groups')}
            </Heading>
            <DataTable data-testid="margin-groups-table" data={rows} columns={columns} getRowId={(r) => r.key} selectionEnabled={false} resourceName={(plural) => t(plural ? 'run.groups' : 'run.group')} />
        </section>
    );
}

function Products({ run }: { run: MarginRunView }) {
    const words = useMarginWords();
    const { t, tData, number } = words;
    const apiUrl = useTenantApiUrl();
    const first = useTenantSWR<MarginResultsPageView>(marginResultsPath(run.id), { keepPreviousData: false });
    const [more, setMore] = useState<{ rows: MarginResultRow[]; nextAfter: string | null } | null>(null);
    const [reading, setReading] = useState(false);
    const [failed, setFailed] = useState<string | null>(null);
    const rows = useMemo(() => [...(first.data?.rows ?? []), ...(more?.rows ?? [])], [first.data, more]);
    const nextAfter = more ? more.nextAfter : (first.data?.nextAfter ?? null);
    const readMore = useCallback(async () => {
        if (nextAfter === null) return;
        setReading(true);
        setFailed(null);
        try {
            const page = await apiGet<MarginResultsPageView>(apiUrl(marginResultsPath(run.id, nextAfter)));
            setMore((was) => ({ rows: [...(was?.rows ?? []), ...page.rows], nextAfter: page.nextAfter }));
        } catch (err) {
            setFailed(extractMutationError(err, tData('loadFailed')));
        } finally {
            setReading(false);
        }
    }, [apiUrl, run.id, nextAfter, tData]);
    const columns = useMemo(
        () =>
            createColumns<MarginResultRow>([
                {
                    id: 'product',
                    header: t('run.product'),
                    accessorFn: (r) => r.rank,
                    cell: ({ row: { original: r } }) => (
                        <span className="block min-w-0 wrap-anywhere md:max-w-xs md:whitespace-normal">
                            <span className="block font-medium text-content-emphasis">{r.code}</span>
                            {r.name && <span className="block text-xs text-content-muted">{r.name}</span>}
                            <span className="block text-xs text-content-muted">{words.group(r.group)}</span>
                        </span>
                    ),
                },
                { id: 'quantity', header: t('run.quantity'), meta: { cardHidden: true }, accessorFn: (r) => Number(r.quantity), cell: ({ row: { original: r } }) => <span className="tabular-nums">{words.pieces(r.quantity, r.unit)}</span> },
                ...figureColumns<MarginResultRow>(words, run.list.currency),
                {
                    id: 'periods',
                    header: t('run.periods'),
                    meta: { cardHidden: true },
                    accessorFn: (r) => r.periods.length,
                    cell: ({ row: { original: r } }) => <PeriodsOf cells={r.periods} run={run} words={words} />,
                },
            ]),
        [t, words, run],
    );
    return (
        <section className="space-y-default" aria-labelledby="margin-products-heading">
            <Heading level={2} id="margin-products-heading">
                {t('run.products')}
            </Heading>
            <p className="text-sm text-content-muted">{t('run.productsListed', { listed: number(run.figures.listed) })}</p>
            <DataTable
                data-testid="margin-products-table"
                data={rows}
                columns={columns}
                getRowId={(r) => String(r.rank)}
                selectionEnabled={false}
                loading={!first.data && !first.error}
                error={first.error ? extractMutationError(first.error, tData('loadFailed')) : undefined}
                resourceName={(plural) => t(plural ? 'resourcePlural' : 'resourceSingular')}
            />
            {failed && (
                <InlineNotice variant="error" id="margin-products-failed">
                    {failed}
                </InlineNotice>
            )}
            {nextAfter !== null && (
                <Button variant="secondary" size="sm" onClick={() => void readMore()} loading={reading} disabled={reading} id="margin-products-more">
                    {t('run.more')}
                </Button>
            )}
        </section>
    );
}

/** A product's periods, one line each: revenue and margin. */
function PeriodsOf({ cells, run, words }: { cells: MarginCell[]; run: MarginRunView; words: MarginWords }) {
    return (
        <ul className="space-y-0.5 text-xs text-content-muted tabular-nums">
            {cells.map((cell) => (
                <li key={cell.startOn}>
                    {words.periodName(cell.startOn, run.parameters.period)}: {words.cents(cell.revenue, run.list.currency)} · {words.percent(cell)}
                </li>
            ))}
        </ul>
    );
}

function SetMarginAside({ run, onClose, onSetAside }: { run: MarginRunView; onClose: () => void; onSetAside: (run: MarginRunView) => void }) {
    const words = useMarginWords();
    const { t } = words;
    const tc = useTranslations('common');
    const apiUrl = useTenantApiUrl();
    const [code, setCode] = useState<RunSetAsideCode | null>(null);
    const [note, setNote] = useState('');
    const [missing, setMissing] = useState<'code' | 'note' | null>(null);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    async function save() {
        const lacks = code === null ? 'code' : code === 'OTHER_REASON' && note.trim() === '' ? 'note' : null;
        setMissing(lacks);
        if (lacks) return;
        setSaving(true);
        setError(null);
        try {
            onSetAside(await apiPatch<MarginRunView>(apiUrl(runPath(run.id)), { setAside: { code, note: note.trim() || null } }));
        } catch (err) {
            setError(words.refusal(err));
            setSaving(false);
        }
    }
    return (
        <Modal showModal setShowModal={(next) => !next && !saving && onClose()} title={t('aside.title')} description={t('aside.text')}>
            <Modal.Header title={t('aside.title')} description={t('aside.text')} />
            <Modal.Body>
                <div className="space-y-default">
                    <FormField label={t('aside.why')} required error={missing === 'code' ? t('refused.CODE_NEEDED') : undefined}>
                        <RadioGroup id="margin-aside-code" aria-label={t('aside.why')} value={code ?? ''} onValueChange={(next) => (setMissing(null), setCode(next as RunSetAsideCode))} className="gap-0">
                            {RUN_SET_ASIDE_CODES.map((one) => (
                                <label key={one} htmlFor={`margin-aside-${one}`} className="flex min-h-11 cursor-pointer items-center gap-compact text-sm text-content-default">
                                    <RadioGroupItem value={one} id={`margin-aside-${one}`} />
                                    {t(`aside.code.${one}`)}
                                </label>
                            ))}
                        </RadioGroup>
                    </FormField>
                    <FormField label={t('aside.note')} required={code === 'OTHER_REASON'} error={missing === 'note' ? t('refused.NOTE_NEEDED') : undefined}>
                        <Textarea id="margin-aside-note" rows={3} maxLength={REASON_MAX} value={note} onChange={(e) => (setMissing(null), setNote(e.target.value))} />
                    </FormField>
                    {error && (
                        <InlineNotice variant="error" id="margin-aside-error">
                            {error}
                        </InlineNotice>
                    )}
                </div>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {tc('cancel')}
                    </Button>
                    <Button variant="primary" onClick={() => void save()} loading={saving} disabled={saving} id="margin-aside-save">
                        {t('aside.confirm')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}

export function MarginClient({ tenantSlug, runId }: { tenantSlug: string; runId: string }) {
    const words = useMarginWords();
    const { t, tData, day, moment } = words;
    const { data: run, error, mutate } = useTenantSWR<MarginRunView>(runPath(runId), { keepPreviousData: false });
    const crumbs = useMarginCrumbs(tenantSlug, run?.audit);
    const [settingAside, setSettingAside] = useState(false);
    // Another calculation's address opened here is not a margin.
    const notMargin = run !== undefined && run.procedure !== 'MARGIN';
    const purchases = run?.sources.find(({ role }) => role === 'PURCHASES');
    const concluded = run && standingOfConclusion(run.conclusion);
    const onRun = useCallback((next: MarginRunView) => void mutate(next, { revalidate: false }), [mutate]);
    const readRun = useCallback(() => void mutate(), [mutate]);
    return (
        <EntityDetailLayout
            id="margin-detail"
            back={{ smart: true }}
            breadcrumbs={[...crumbs, { label: run && !notMargin ? words.name(run) : t('title') }]}
            title={run && !notMargin ? words.name(run) : t('title')}
            loading={!run && !error}
            error={(error && !run) || notMargin ? { message: notMargin ? t('refused.NOT_FOUND') : extractMutationError(error, tData('loadFailed')), onRetry: () => void mutate() } : null}
            meta={
                run &&
                !notMargin && (
                    <MetaStrip
                        items={[
                            { kind: 'status', label: t('list.setAside'), value: run.setAside ? t('list.setAside') : t(`period.${run.parameters.period}`), variant: run.setAside ? 'neutral' : 'success', id: 'margin-state' },
                            ...(run.setAside || !run.parameters.thresholds ? [] : [{ kind: 'status' as const, label: words.tCount('conclusion.title'), value: words.tCount(`conclusion.state.${concluded!.key}`), variant: concluded!.variant, id: 'margin-concluded' }]),
                        ]}
                    />
                )
            }
            actions={
                run &&
                !notMargin &&
                run.can.record && (
                    <Button variant="secondary" size="sm" onClick={() => setSettingAside(true)} id="margin-set-aside">
                        {t('run.setAside')}
                    </Button>
                )
            }
        >
            {run && !notMargin && (
                <div className="space-y-section">
                    <div className="space-y-default">
                        {run.setAside && (
                            <InlineNotice variant="info" id="margin-aside">
                                <p>{t('run.setAsideSaid', { name: run.setAside.by.name ?? tData('someone'), moment: moment(run.setAside.at) })} {t(`aside.code.${run.setAside.code}`)}.</p>
                                {run.setAside.note && <p className="wrap-anywhere">{run.setAside.note}</p>}
                            </InlineNotice>
                        )}
                        {run.newer && (
                            <InlineNotice variant="info" id="margin-newer">
                                <TextLink href={marginHref(tenantSlug, run.newer.id)}>{t('run.newer', { number: run.newer.number })}</TextLink>
                            </InlineNotice>
                        )}
                        <RequestsReopened tenantSlug={tenantSlug} reopened={run.requestsReopened} mayImport={run.can.record} />
                        {run.formulasChanged && (
                            <InlineNotice variant="warning" id="margin-formulas-changed">
                                {t('run.formulasChanged')}
                            </InlineNotice>
                        )}
                        {run.warnings.map((warning) => (
                            <InlineNotice key={warning} variant="warning" id={`margin-warning-${warning}`}>
                                {t(`run.warning.${warning}`)}
                            </InlineNotice>
                        ))}
                        <div className="space-y-1 text-sm text-content-muted wrap-anywhere" id="margin-how-made">
                            <p>{run.list.deleted ? t('run.sales', { label: run.list.label, day: day(run.list.day) }) : <TextLink href={datasetHref(tenantSlug, run.list.datasetId)}>{t('run.sales', { label: run.list.label, day: day(run.list.day) })}</TextLink>}</p>
                            {purchases && <p>{t('run.purchases', { label: purchases.label })}</p>}
                            <p>{t('run.madeBy', { moment: moment(run.madeAt), name: run.madeBy.name ?? tData('someone') })}</p>
                            <p>{t('yours')}</p>
                        </div>
                    </div>
                    <Whole run={run} />
                    <MarginExceptions at={{ run, onRun, readAgain: readRun }} />
                    <Periods run={run} />
                    <Groups run={run} />
                    <Products run={run} />
                    {settingAside && (
                        <SetMarginAside
                            run={run}
                            onClose={() => setSettingAside(false)}
                            onSetAside={(next) => {
                                setSettingAside(false);
                                void mutate(next, { revalidate: false });
                            }}
                        />
                    )}
                </div>
            )}
        </EntityDetailLayout>
    );
}
