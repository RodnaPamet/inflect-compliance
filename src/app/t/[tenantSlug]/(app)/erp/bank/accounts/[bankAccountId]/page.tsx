import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { getErpBankFeed, listErpBankFeeds } from '@/app-layer/usecases/erp/bank-feeds';
import { getErpBankReconciliation } from '@/app-layer/usecases/erp/bank-reconciliation';
import { listErpBankStatements } from '@/app-layer/usecases/erp/bank-statements';
import { erpBankAffordances, mayReadErpBank } from '@/app-layer/usecases/erp/ledger-screens';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { NotFoundError } from '@/lib/errors/types';
import { ERP_BANK_STATEMENT_PAGE } from '@/lib/erp/bank-ui';
import { toWire } from '@/lib/erp/ledger-ui';
import { BankAccountClient } from './BankAccountClient';

export const dynamic = 'force-dynamic';

/**
 * One bank account (Inflect Business P20.3c): how it ties to its ledger
 * account on its latest statement's last day, its statements, the lines a
 * person has to decide and its feed. Read through the usecases the API uses,
 * so an account of another workspace is a 404 here as there. The feed shown
 * is the live one, or the last one revoked.
 */
export default async function ErpBankAccountPage({ params }: { params: Promise<{ tenantSlug: string; bankAccountId: string }> }) {
    const { tenantSlug, bankAccountId } = await params;
    const ctx = await getTenantCtx({ tenantSlug });
    if (!mayReadErpBank(ctx)) {
        const t = await getTranslations('modules');
        return <ForbiddenPage message={t('erp.bank.overview.forbidden')} />;
    }
    let reconciliation;
    try {
        reconciliation = await getErpBankReconciliation(ctx, bankAccountId);
    } catch (err) {
        if (err instanceof NotFoundError) notFound();
        throw err;
    }
    const [statements, feeds] = await Promise.all([
        listErpBankStatements(ctx, bankAccountId, { limit: ERP_BANK_STATEMENT_PAGE }),
        listErpBankFeeds(ctx, reconciliation.account.bookId),
    ]);
    const known = feeds.items.find((f) => f.bankAccountId === bankAccountId) ?? null;
    return (
        <BankAccountClient
            initialReconciliation={toWire(reconciliation)}
            initialStatements={toWire(statements)}
            initialFeed={known ? toWire(await getErpBankFeed(ctx, known.id)) : null}
            feedsActive={feeds.active}
            can={erpBankAffordances(ctx, reconciliation.account)}
        />
    );
}
