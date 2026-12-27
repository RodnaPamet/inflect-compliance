'use client';

/**
 * One declaration (Inflect Business P24): what it states and by when, what
 * stands in its way, the records and columns in it, how its filing stands and
 * what the declared month owes.
 *
 * Every act is offered as the server's `can` says and names the version on
 * screen. Inflect files nothing and pays nobody from here, and the page says so.
 */
import { useCallback, useState } from 'react';
import Link from 'next/link';
import { EntityDetailLayout, type EntityDetailTab } from '@/components/layout/EntityDetailLayout';
import { OverflowAction, PrimaryAction } from '@/components/layout/PageActions';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { MetaStrip } from '@/components/ui/meta-strip';
import type { DeclarationDetail } from '@/app-layer/usecases/erp/hr/declarations/views';
import { ApiClientError } from '@/lib/api-client';
import {
    askedFor, controlSheetPath, DECLARATION_OUTCOME_VARIANT, DECLARATION_STATUS_VARIANT, declarationPath, DECLARATIONS_PATH, monthPagePath,
} from '@/lib/erp/declarations/declarations-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useGuardedPush } from '@/lib/nav/use-guarded-push';
import { useTenantApiUrl, useTenantHref } from '@/lib/tenant-context-provider';
import { formatDate } from '@inflect/ui/lib/format-date';
import { monthInText } from '../../payroll/payroll-ui';
import { useHrT } from '../../use-hr-ui';
import { writeUrl } from '../BookChoice';
import { PrepareDeclarationModal } from '../PrepareDeclarationModal';
import { ColumnsPanel } from './ColumnsPanel';
import { FilingPanel } from './FilingPanel';
import { OverviewPanel } from './OverviewPanel';
import { PaymentsPanel } from './PaymentsPanel';
import { RecordSheet } from './RecordSheet';
import { RecordsPanel } from './RecordsPanel';
import { ApproveModal, DiscardModal, SubmitModal } from './StepModals';
import { DECLARATION_TABS, type DeclarationTab } from './tabs';

type Act = 'submit' | 'approve' | 'discard' | 'again';
export interface DeclarationViewer {
    /** Reads what is owed and what was paid. */
    readonly treasury: boolean;
}

export function DeclarationClient({ declarationId, viewer, initialTab, today }: { declarationId: string; viewer: DeclarationViewer; initialTab: DeclarationTab; today: string }) {
    const t = useHrT();
    const tenantHref = useTenantHref();
    const push = useGuardedPush();
    // Each reading is on record, so it is not read again for coming back to the window.
    const { data: d, error, isLoading, mutate } = useTenantSWR<DeclarationDetail>(declarationPath(declarationId), { revalidateOnFocus: false, revalidateOnReconnect: false });
    const [chosenTab, setChosenTab] = useState<DeclarationTab>(initialTab);
    const [act, setAct] = useState<Act | null>(null);
    const [recordId, setRecordId] = useState<string | null>(null);

    const setTab = useCallback((next: DeclarationTab) => {
        setChosenTab(next);
        writeUrl({ tab: next === 'overview' ? null : next });
    }, []);
    const reread = () => void mutate();
    const close = () => setAct(null);

    const shown = (key: DeclarationTab) => (key === 'records' ? d?.declarationKind === 'CONTRIBUTIONS' : key === 'payments' ? viewer.treasury : true);
    const tab = shown(chosenTab) ? chosenTab : 'overview';
    const tabs: EntityDetailTab<DeclarationTab>[] = DECLARATION_TABS.filter(shown).map((key) => ({ key, label: t(`erp.declarations.tab.${key}`) }));
    const missing = error instanceof ApiClientError && error.status === 404;
    const title = d ? t('erp.declarations.detailTitle', { kind: t(`erp.declarations.kind.${d.declarationKind}`), month: monthInText(d.periodLabel) }) : t('erp.declarations.title');
    const month = d && { bookId: d.bookId, kind: d.declarationKind, month: d.periodLabel };

    return (
        <EntityDetailLayout<DeclarationTab>
            back={{ smart: true }}
            breadcrumbs={[{ label: t('erp.declarations.title'), href: tenantHref(DECLARATIONS_PATH) }, { label: title }]}
            title={title}
            meta={
                d && (
                    <MetaStrip
                        items={[
                            { kind: 'status', label: t('erp.declarations.col.status'), value: t(`erp.declarations.status.${d.status}`), variant: DECLARATION_STATUS_VARIANT[d.status] },
                            ...(d.outcome
                                ? [{ kind: 'status' as const, label: t('erp.declarations.answer'), value: t(`erp.declarations.outcome.${d.outcome}`), variant: DECLARATION_OUTCOME_VARIANT[d.outcome] }]
                                : []),
                            { label: t('erp.payroll.book.label'), value: t('erp.payroll.book.option', d.book) },
                            { label: t('erp.declarations.number'), value: String(d.sequence) },
                            { label: t('erp.declarations.col.due'), value: formatDate(d.dueOn) },
                        ]}
                    />
                )
            }
            actions={d && offersAct(d) ? <Actions d={d} onAct={setAct} /> : undefined}
            loading={isLoading && !d}
            error={error && !d && !missing ? { message: t('erp.hr.common.loadFailed'), onRetry: reread } : null}
            empty={missing && !d ? { message: t('erp.declarations.notFound') } : null}
            tabs={tabs}
            activeTab={tab}
            onTabChange={setTab}
        >
            {d && month && (
                <div className="space-y-default">
                    {d.disputed && (
                        <InlineNotice variant="warning" id="erp-declaration-disputed" title={t('erp.declarations.dispute.stoppedTitle')}>
                            <p>{t('erp.declarations.dispute.stopped')}</p>
                            <p>
                                <Link className="underline" href={tenantHref(monthPagePath(month))}>
                                    {t('erp.declarations.dispute.see')}
                                </Link>
                            </p>
                        </InlineNotice>
                    )}
                    {d.approveBlockedBecause === 'SAME_PERSON' && (
                        <InlineNotice variant="info" id="erp-declaration-same-person" title={t('erp.declarations.approve.samePersonTitle')}>
                            {t('erp.declarations.approve.samePerson')}
                        </InlineNotice>
                    )}
                    {tab === 'overview' && <OverviewPanel d={d} today={today} monthHref={tenantHref(monthPagePath(month))} />}
                    {tab === 'records' && <RecordsPanel records={d.records} onOpen={setRecordId} />}
                    {tab === 'columns' && <ColumnsPanel columns={d.columns} />}
                    {tab === 'filing' && <FilingPanel d={d} onChanged={reread} />}
                    {tab === 'payments' && <PaymentsPanel declarationId={d.id} bookId={d.bookId} />}
                </div>
            )}
            {d && recordId && <RecordSheet declarationId={d.id} recordId={recordId} onClose={() => setRecordId(null)} />}
            {d && act === 'submit' && <SubmitModal d={d} onClose={close} onReread={reread} onDone={() => { close(); reread(); }} />}
            {d && act === 'approve' && <ApproveModal d={d} onClose={close} onReread={reread} onDone={() => { close(); reread(); }} />}
            {d && act === 'discard' && (
                <DiscardModal
                    d={d}
                    onClose={close}
                    onReread={reread}
                    // Putting a blocked draft aside is only the first half of mending it: the second is offered at once.
                    onDone={() => {
                        setAct(d.status === 'DRAFT' && d.blockerCount > 0 ? 'again' : null);
                        reread();
                    }}
                />
            )}
            {d && act === 'again' && (
                <PrepareDeclarationModal
                    bookId={d.bookId}
                    today={today}
                    again={{ kind: d.declarationKind, month: d.periodLabel, asked: askedFor(d.findings) }}
                    onClose={close}
                    onReread={reread}
                    onPrepared={(id) => push(tenantHref(declarationPath(id)))}
                />
            )}
        </EntityDetailLayout>
    );
}

/** The forms a person can look over before filing: only of an approved declaration, and only the forms it holds. */
const sheetsOf = (d: DeclarationDetail) => (d.status !== 'APPROVED' ? [] : (['D1', 'D6'] as const).filter((form) => (form === 'D1' ? d.recordCount : d.columnCount) > 0));
/** Without one, the header has no action row: a phone would show an empty band there. */
const offersAct = (d: DeclarationDetail): boolean => sheetsOf(d).length > 0 || d.can.submit || d.can.approve || d.can.discard || d.can.prepareAgain;

function Actions({ d, onAct }: { d: DeclarationDetail; onAct: (act: Act) => void }) {
    const t = useHrT();
    const apiUrl = useTenantApiUrl();
    // One step is next at any time.
    const next = d.can.submit ? 'submit' : d.can.approve ? 'approve' : d.can.prepareAgain ? 'again' : null;
    return (
        <>
            {sheetsOf(d).map((form) => {
                const open = () => window.location.assign(apiUrl(controlSheetPath(d.id, form)));
                return (
                    <OverflowAction key={form} label={t(`erp.declarations.sheet.${form}`)} onSelect={open}>
                        <Button variant="secondary" size="sm" onClick={open} id={`erp-declaration-sheet-${form}`}>
                            {t(`erp.declarations.sheet.${form}`)}
                        </Button>
                    </OverflowAction>
                );
            })}
            {d.can.discard && (
                <Button variant="destructive" size="sm" onClick={() => onAct('discard')} id="erp-declaration-open-discard">
                    {t('erp.declarations.discard.open')}
                </Button>
            )}
            {next && (
                <PrimaryAction>
                    <Button variant="primary" size="sm" onClick={() => onAct(next)} id={`erp-declaration-open-${next}`}>
                        {t(`erp.declarations.${next}.open`)}
                    </Button>
                </PrimaryAction>
            )}
        </>
    );
}
