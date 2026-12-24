import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { listNapAuthorities } from '@/app-layer/usecases/erp/filings';
import { holdsErpKey } from '@/app-layer/usecases/erp/policy';
import { getErpTaxPackage } from '@/app-layer/usecases/erp/tax-packages';
import { getErpTaxRules } from '@/app-layer/usecases/erp/tax-rules';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { NotFoundError } from '@/lib/errors/types';
import { toWire } from '@/lib/erp/ledger-ui';
import { taxAdvanceBlock } from '@/lib/erp/tax-ui';
import { PackageClient } from './PackageClient';

export const dynamic = 'force-dynamic';

/**
 * One VAT return or VIES statement (Inflect Business P17): its figures and
 * the documents behind them, what the checks found, how it agrees with the
 * ledger, its files and НАП's answers. The steps offered are the usecase's
 * own `can`; a step still waiting (a month that has not ended, rules nobody
 * approved) is explained here.
 */
export default async function ErpTaxPackagePage({ params }: { params: Promise<{ tenantSlug: string; packageId: string }> }) {
    const { tenantSlug, packageId } = await params;
    const ctx = await getTenantCtx({ tenantSlug });
    if (!holdsErpKey(ctx, 'view')) {
        const t = await getTranslations('modules');
        return <ForbiddenPage message={t('erp.ledger.forbidden')} />;
    }
    let detail;
    try {
        detail = await getErpTaxPackage(ctx, packageId);
    } catch (err) {
        if (err instanceof NotFoundError) notFound();
        throw err;
    }
    const { package: made, unsigned, deadline, taxpayerId, can } = detail;
    const [rules, authorities] = await Promise.all([
        getErpTaxRules(ctx, { bookId: made.bookId, periodCode: made.periodCode }),
        can.handOff ? listNapAuthorities(ctx) : [],
    ]);
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Sofia' }).format(new Date());
    return (
        <PackageClient
            detail={toWire(detail)}
            advanceBlock={taxAdvanceBlock({
                unsigned: unsigned.length,
                periodCode: made.periodCode,
                today,
                dueDay: deadline.dueDay,
                amendmentBasis: made.amendmentBasis,
                rulesApproved: rules.approved && rules.hash === made.rulesetHash,
            })}
            authorities={authorities
                .filter((a) => a.state === 'ACTIVE' && a.taxpayerId === taxpayerId && a.services.some((service) => service === made.taxService))
                .map((a) => ({ id: a.id, label: `${a.representativeRef} (${a.validTo})` }))}
        />
    );
}
