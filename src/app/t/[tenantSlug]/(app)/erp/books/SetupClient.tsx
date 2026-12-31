'use client';

/**
 * Books set-up (Inflect Business): the steps from nothing to the first invoice
 * and the first VAT return, with the one to do now standing out, and later the
 * same settings. Each act is a dialog; after it the page reads everything
 * again, so a step is done only when the server says so.
 */
import { useCallback, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Plus } from 'lucide-react';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { Button } from '@/components/ui/button';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { useToast } from '@/components/ui/hooks';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Skeleton } from '@/components/ui/skeleton';
import {
    firstDayOf, nextMonthOf, openMonths, policyStanding, SETUP_STEPS, setupProgress, stepsDone,
    type SetupBookRow, type SetupCan, type SetupFacts,
} from '@/lib/erp/setup-ui';
import { CompanyModal } from '../filings/saft/CompanyModal';
import { useErpT } from '../_shared/use-erp-ui';
import { BookModal } from './BookModal';
import { buildErpSetupFilters, ERP_SETUP_FILTER_KEYS } from './filter-defs';
import { IssuerRouteModal } from './IssuerRouteModal';
import { NapActivateModal } from './NapActivateModal';
import { NapCheckModal } from './NapCheckModal';
import { NapRequestModal } from './NapRequestModal';
import { NapRevokeModal } from './NapRevokeModal';
import { OpeningModal } from './OpeningModal';
import { OpenMonthModal } from './OpenMonthModal';
import { PolicyDecisionModal } from './PolicyDecisionModal';
import { PolicyModal } from './PolicyModal';
import { SetupSteps, type SetupDialog } from './SetupSteps';
import { StarterChartModal } from './StarterChartModal';
import { useSetupBooks, useSetupReads } from './use-setup-reads';

interface Props {
    books: SetupBookRow[];
    initialBookId: string | null;
    today: string;
    serverFilters: Record<string, string>;
    initial: SetupFacts;
    can: SetupCan;
}

const READ_ONLY: SetupCan = { manage: false, approve: false, file: false };

export function SetupClient(props: Props) {
    const t = useErpT();
    const tGroup = useTranslations('common.filterGroups');
    const { books, reread } = useSetupBooks(props.books);
    const defs = useMemo(() => buildErpSetupFilters(t, (key) => tGroup(key as Parameters<typeof tGroup>[0]), books), [t, tGroup, books]);
    const filterCtx = useFilterContext(defs, [...ERP_SETUP_FILTER_KEYS], { serverFilters: props.serverFilters });
    return (
        <FilterProvider value={filterCtx}>
            <SetupInner {...props} books={books} defs={defs} reread={reread} />
        </FilterProvider>
    );
}

function SetupInner({ books, initialBookId, today, initial, can, defs, reread }: Props & { defs: ReturnType<typeof buildErpSetupFilters>; reread: () => Promise<unknown> }) {
    const t = useErpT();
    const toast = useToast();
    const { state, set } = useFilters();
    const [dialog, setDialog] = useState<SetupDialog | null>(null);
    const bookId = state.book?.[0] ?? initialBookId ?? books[0]?.id ?? null;
    const { facts, month, refresh, loading, failed } = useSetupReads(bookId, bookId === initialBookId, initial);
    const { book } = facts;
    const archived = book?.status === 'ARCHIVED';
    const mine = archived ? READ_ONLY : can;
    const progress = setupProgress(facts, mine);
    const firstDay = book ? firstDayOf(openMonths(book)[0] ?? nextMonthOf(book) ?? today.slice(0, 7)) : today;

    const close = useCallback(() => setDialog(null), []);
    const done = (message: string) => {
        setDialog(null);
        toast.success(message);
        refresh();
    };
    // The record moved: what was on screen is no longer what would be changed, so the person looks again first.
    const stale = () => {
        setDialog(null);
        toast.error(t('erp.setup.refusal.ERP_STALE_VERSION'));
        refresh();
    };

    const standing = book ? policyStanding(book.policies) : null;
    const following = book ? nextMonthOf(book) : null;
    const modals = (
        <>
            {dialog?.kind === 'book' && (
                <BookModal
                    today={today}
                    takenCodes={books.map((b) => b.code)}
                    onClose={close}
                    onDone={(created) => {
                        done(t('erp.setup.book.done', { name: created.entityLabel }));
                        void reread().then(() => set('book', created.id));
                    }}
                />
            )}
            {book && (
                <>
                    {dialog?.kind === 'month' && following && <OpenMonthModal bookId={book.id} periodCode={following} onClose={close} onDone={done} />}
                    {dialog?.kind === 'policy' && standing && (
                        <PolicyModal book={book} basis={standing.rejected ?? standing.draft ?? standing.approved} onClose={close} onDone={done} />
                    )}
                    {dialog?.kind === 'decide' && standing?.draft && (
                        <PolicyDecisionModal
                            policy={standing.draft}
                            decision={dialog.decision}
                            onClose={() => {
                                close();
                                refresh();
                            }}
                            onDone={done}
                        />
                    )}
                    {dialog?.kind === 'chart' && <StarterChartModal bookId={book.id} onClose={close} onDone={done} />}
                    {dialog?.kind === 'route' && <IssuerRouteModal bookId={book.id} firstDay={firstDay} onClose={close} onDone={done} />}
                    {dialog?.kind === 'company' && facts.company && <CompanyModal read={facts.company} onClose={close} onDone={done} onStale={stale} />}
                    {dialog?.kind === 'opening' && facts.accounts && <OpeningModal bookId={book.id} firstDay={firstDay} accounts={facts.accounts} onClose={close} onDone={done} />}
                    {dialog?.kind === 'nap' && <NapRequestModal taxpayerId={book.taxpayerId} today={today} onClose={close} onSaved={refresh} />}
                    {dialog?.kind === 'activate' && <NapActivateModal authority={dialog.authority} onClose={close} onDone={done} onStale={stale} />}
                    {dialog?.kind === 'check' && <NapCheckModal authority={dialog.authority} onClose={close} onDone={done} />}
                    {dialog?.kind === 'revoke' && <NapRevokeModal authority={dialog.authority} onClose={close} onDone={done} onStale={stale} />}
                </>
            )}
        </>
    );

    return (
        <EntityListPage
            header={{
                back: { smart: true },
                title: t('erp.setup.title'),
                description: t('erp.setup.description'),
                // The first company is step 1; another one starts from here.
                actions:
                    can.manage && books.length > 0 ? (
                        <Button variant="secondary" icon={<Plus />} onClick={() => setDialog({ kind: 'book' })} id="erp-setup-add-company">
                            {t('erp.setup.company.another')}
                        </Button>
                    ) : undefined,
            }}
            filters={books.length > 1 ? { defs } : undefined}
            body={
                <div className="space-y-section md:min-h-0 md:flex-1 md:overflow-y-auto" id="erp-setup">
                    {archived && <InlineNotice variant="info">{t('erp.setup.archived')}</InlineNotice>}
                    {failed ? (
                        <InlineNotice variant="error" id="erp-setup-failed">
                            {t('erp.setup.loadFailed')}
                        </InlineNotice>
                    ) : loading ? (
                        <div className="space-y-section" aria-busy="true" id="erp-setup-loading">
                            {SETUP_STEPS.slice(0, 4).map((key) => (
                                <Skeleton key={key} className="h-32 w-full" />
                            ))}
                        </div>
                    ) : (
                        <>
                            <p className="text-sm text-content-muted" id="erp-setup-progress">
                                {progress.next
                                    ? t('erp.setup.progress', { done: stepsDone(progress), total: SETUP_STEPS.length, next: t(`erp.setup.steps.${progress.next}.title`) })
                                    : t('erp.setup.progressDone', { done: stepsDone(progress), total: SETUP_STEPS.length })}
                            </p>
                            <SetupSteps facts={facts} progress={progress} can={mine} month={month} onOpen={setDialog} />
                        </>
                    )}
                </div>
            }
        >
            {modals}
        </EntityListPage>
    );
}
