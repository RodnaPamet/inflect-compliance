import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { getErpBook } from '@/app-layer/usecases/erp/books';
import { getErpJournal } from '@/app-layer/usecases/erp/journals';
import { erpJournalAffordances } from '@/app-layer/usecases/erp/ledger-screens';
import { holdsErpKey } from '@/app-layer/usecases/erp/policy';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { NotFoundError } from '@/lib/errors/types';
import { toWire } from '@/lib/erp/ledger-ui';
import { JournalClient } from './JournalClient';

export const dynamic = 'force-dynamic';

/**
 * One ERP journal (Inflect Business P15.3b): its lines, its source, and the
 * steps the server would take from this person now (post, discard, reverse,
 * `erpJournalAffordances`). Read through the usecase the API uses, so a
 * journal of another workspace is a 404 here as there. A line opens its
 * trace: account, journal, source event and open item.
 */
export default async function ErpJournalPage({ params }: { params: Promise<{ tenantSlug: string; journalId: string }> }) {
    const { tenantSlug, journalId } = await params;
    const ctx = await getTenantCtx({ tenantSlug });
    if (!holdsErpKey(ctx, 'view')) {
        const t = await getTranslations('modules');
        return <ForbiddenPage message={t('erp.ledger.forbidden')} />;
    }
    let journal;
    try {
        journal = await getErpJournal(ctx, journalId);
    } catch (err) {
        if (err instanceof NotFoundError) notFound();
        throw err;
    }
    const book = await getErpBook(ctx, journal.bookId);
    const period = book.periods.find((p) => p.id === journal.periodId) ?? null;
    const can = erpJournalAffordances(ctx, journal, { status: book.status, periodOpen: period?.status === 'OPEN' });
    return (
        <JournalClient
            journal={toWire(journal)}
            book={{ id: book.id, code: book.code, entityLabel: book.entityLabel }}
            can={can}
        />
    );
}
