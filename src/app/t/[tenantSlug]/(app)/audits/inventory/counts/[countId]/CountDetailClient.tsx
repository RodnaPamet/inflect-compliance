'use client';

/**
 * ONE TEST COUNT, AT THE DESK (Infleqt Audit 7b): its lines beside the book, what was
 * found and what is concluded from it, its places with the memo of the count, and how
 * the lines were drawn.
 */
import { useCallback, useState } from 'react';
import Link from 'next/link';
import { FileText, ScanLine } from 'lucide-react';

import { EntityDetailLayout } from '@/components/layout/EntityDetailLayout';
import { OverflowAction, PrimaryAction } from '@/components/layout/PageActions';
import { Button } from '@/components/ui/button';
import { buttonVariants } from '@/components/ui/button-variants';
import { InlineNotice } from '@/components/ui/inline-notice';
import { MetaStrip } from '@/components/ui/meta-strip';
import { TextLink } from '@/components/ui/text-link';
import type { CountView } from '@/app-layer/usecases/audit-inventory-counts';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { extractMutationError } from '@/lib/mutations';

import { datasetHref } from '../../../datasets/_components/dataset-ui';
import { RequestsReopened } from '../../../datasets/_components/RequestReopenedNotice';
import { keepInAddress } from '../../_components/inventory-ui';
import { countPath, enterHref, saidByDraw, standingOfConclusion, standingOfCount, useCountCrumbs, useCountWords } from '../_components/count-ui';
import { PrintSheet } from '../_components/PrintSheet';
import { useWaiting } from '../_components/use-waiting';
import { WaitingNotice } from '../_components/WaitingNotice';
import { DrawPanel } from './DrawPanel';
import { LinesPanel } from './LinesPanel';
import { PlacesPanel } from './PlacesPanel';
import { ResultsPanel } from './results/ResultsPanel';
import { SetAsideModal } from './SetAsideModal';

const TABS = ['lines', 'results', 'places', 'draw'] as const;
type Tab = (typeof TABS)[number];

export function CountDetailClient({ tenantSlug, countId, initialTab }: { tenantSlug: string; countId: string; initialTab?: string }) {
    const words = useCountWords();
    const { t, tData, tInventory, number, day, moment } = words;
    const { data: count, error, mutate } = useTenantSWR<CountView>(countPath(countId), { keepPreviousData: false });
    const changed = useCallback(() => void mutate(), [mutate]);
    const waiting = useWaiting(countId, changed);
    const crumbs = useCountCrumbs(tenantSlug, count?.audit);
    const [tab, setTab] = useState<Tab>(TABS.find((one) => one === initialTab) ?? 'lines');
    const [settingAside, setSettingAside] = useState(false);
    /** Tabs that hold what a person types stay on the page once they were opened, so that looking something up on another one loses nothing. */
    const [kept, setKept] = useState<ReadonlySet<Tab>>(new Set([tab]));
    const openTab = (next: Tab) => {
        setTab(next);
        setKept((now) => new Set(now).add(next));
        keepInAddress({ tab: next === 'lines' ? null : next });
    };
    const standing = count && standingOfCount(count);
    const concluded = count && standingOfConclusion(count.conclusion);
    /** Nothing is left to count: what comes next is on the results. */
    const counted = standing?.key === 'counted';
    const aside = count?.setAside;
    const says = count ? saidByDraw(count, words) : null;

    return (
        <EntityDetailLayout<Tab>
            id="count-detail"
            back={{ smart: true }}
            breadcrumbs={[...crumbs, { label: count ? words.name(count) : t('title') }]}
            title={count ? words.name(count) : t('title')}
            loading={!count && !error}
            error={error && !count ? { message: extractMutationError(error, tData('loadFailed')), onRetry: () => void mutate() } : null}
            meta={
                count && (
                    <MetaStrip
                        items={[
                            { kind: 'status', label: t('list.state'), value: t(`state.${standing!.key}`), variant: standing!.variant, id: 'count-state' },
                            ...(aside ? [] : [{ kind: 'status' as const, label: t('conclusion.title'), value: t(`conclusion.state.${concluded!.key}`), variant: concluded!.variant, id: 'count-concluded' }]),
                            { label: t('list.progress'), value: t('list.done', { done: number(count.progress.all - count.progress.toCount), all: number(count.progress.all) }) },
                            { label: t('list.countedOn'), value: words.dayAnd(count) },
                            { label: t('list.method'), value: t(`method.${count.method}`) },
                        ]}
                    />
                )
            }
            actions={
                count && (
                    <>
                        {count.can.print && <PrintSheet countId={count.id} id="count-print" />}
                        {count.can.count && (
                            <OverflowAction label={t('enter.paper')} icon={FileText} href={enterHref(tenantSlug, count.id, true)}>
                                <Link href={enterHref(tenantSlug, count.id, true)} className={buttonVariants({ variant: 'secondary', size: 'sm' })} id="count-from-paper">
                                    {t('enter.paper')}
                                </Link>
                            </OverflowAction>
                        )}
                        {count.can.setAside && (
                            <Button variant="secondary" size="sm" onClick={() => setSettingAside(true)} id="count-set-aside">
                                {t('aside.action')}
                            </Button>
                        )}
                        {count.can.count && counted && (
                            <OverflowAction label={t('enter.action')} icon={ScanLine} href={enterHref(tenantSlug, count.id)}>
                                <Link href={enterHref(tenantSlug, count.id)} className={buttonVariants({ variant: 'secondary', size: 'sm' })} id="count-enter">
                                    <ScanLine className="size-4 shrink-0" aria-hidden="true" />
                                    {t('enter.action')}
                                </Link>
                            </OverflowAction>
                        )}
                        {count.can.count && !counted && (
                            <PrimaryAction>
                                <Link href={enterHref(tenantSlug, count.id)} className={buttonVariants({ variant: 'primary', size: 'sm' })} id="count-enter">
                                    <ScanLine className="size-4 shrink-0" aria-hidden="true" />
                                    {t('enter.action')}
                                </Link>
                            </PrimaryAction>
                        )}
                    </>
                )
            }
            tabs={TABS.map((key) => ({ key, label: t(`tab.${key}`), ...(key === 'lines' && count ? { count: count.progress.all } : {}) }))}
            activeTab={tab}
            onTabChange={openTab}
        >
            {count && (
                <div className="space-y-default">
                    <WaitingNotice waiting={waiting} toCards={enterHref(tenantSlug, count.id)} />
                    {count.list && (
                        <p className="text-sm text-content-muted wrap-anywhere" id="count-list">
                            {tInventory('list')}: {count.list.label}, {day(count.list.day)}
                        </p>
                    )}
                    {aside && (
                        <InlineNotice variant="info" id="count-aside" title={t('aside.isAside')}>
                            <p>{t('aside.by', { name: aside.by.name ?? tData('someone'), at: moment(aside.at), why: t(`aside.code.${aside.code}`) })}</p>
                            {aside.note && <p className="wrap-anywhere">{aside.note}</p>}
                        </InlineNotice>
                    )}
                    {count.closed && (
                        <p className="text-sm text-content-muted" id="count-closed">
                            {t(count.audit.status === 'CANCELLED' ? 'closed.CANCELLED' : 'closed.COMPLETED')}
                        </p>
                    )}
                    <RequestsReopened tenantSlug={tenantSlug} reopened={count.requestsReopened} mayImport={count.can.setAside} />
                    {count.newerList && (
                        <InlineNotice variant="warning" id="count-newer-list">
                            {t('newerList', { date: moment(count.newerList.importedAt) })} <TextLink href={datasetHref(tenantSlug, count.newerList.datasetId)}>{count.newerList.label}</TextLink>
                        </InlineNotice>
                    )}
                    {says?.tooLittle && (
                        <InlineNotice variant="warning" id="count-limit-above">
                            {says.text} {says.tooLittle}
                        </InlineNotice>
                    )}
                    {count.drawsFromList > 1 && (
                        <p className="text-sm text-content-default" id="count-draws">
                            {t('draws', { count: count.drawsFromList })}
                            {tab !== 'draw' && (
                                <>
                                    {' '}
                                    <Button variant="ghost" size="sm" onClick={() => openTab('draw')}>
                                        {t('showDraws')}
                                    </Button>
                                </>
                            )}
                        </p>
                    )}
                    {tab === 'lines' && <LinesPanel count={count} onChanged={changed} />}
                    {kept.has('results') && (
                        <div hidden={tab !== 'results'}>
                            <ResultsPanel tenantSlug={tenantSlug} count={count} onChanged={changed} onPlaces={() => openTab('places')} />
                        </div>
                    )}
                    {kept.has('places') && (
                        <div hidden={tab !== 'places'}>
                            <PlacesPanel count={count} />
                        </div>
                    )}
                    {tab === 'draw' && <DrawPanel tenantSlug={tenantSlug} count={count} />}
                    {settingAside && (
                        <SetAsideModal
                            count={count}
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
