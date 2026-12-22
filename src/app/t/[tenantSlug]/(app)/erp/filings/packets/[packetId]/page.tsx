import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import type { RequestContext } from '@/app-layer/types';
import { getErpBook } from '@/app-layer/usecases/erp/books';
import { getErpFilingPacket } from '@/app-layer/usecases/erp/filing/packets';
import { listNapAuthorities } from '@/app-layer/usecases/erp/filings';
import { holdsErpKey } from '@/app-layer/usecases/erp/policy';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { ERP_FILING_DISPATCH_ACTIVE } from '@/lib/erp/filing/brake';
import { authoritiesFor } from '@/lib/erp/filing/filing-ui';
import { toWire } from '@/lib/erp/ledger-ui';
import { NotFoundError } from '@/lib/errors/types';
import { PacketClient } from './PacketClient';

export const dynamic = 'force-dynamic';

async function readPacket(ctx: RequestContext, packetId: string) {
    try {
        return await getErpFilingPacket(ctx, packetId);
    } catch (err) {
        if (err instanceof NotFoundError) return null;
        throw err;
    }
}

/**
 * One filing packet (Inflect Business P19): what was found in it, its content
 * and files, who prepared and approved it, and every submission of it. What
 * this person may do is the read's own answer.
 */
export default async function ErpFilingPacketPage({ params }: { params: Promise<{ tenantSlug: string; packetId: string }> }) {
    const { tenantSlug, packetId } = await params;
    const ctx = await getTenantCtx({ tenantSlug });
    if (!holdsErpKey(ctx, 'view')) {
        const t = await getTranslations('modules');
        return <ForbiddenPage message={t('erp.ledger.forbidden')} />;
    }
    const detail = await readPacket(ctx, packetId);
    if (!detail) notFound();
    const [book, authorities] = await Promise.all([getErpBook(ctx, detail.packet.bookId), listNapAuthorities(ctx)]);
    const year = detail.packet.periodLabel.slice(0, 4);
    const currency = (book.periods.find((p) => p.periodCode.startsWith(year)) ?? book.periods[0])?.currency ?? 'EUR';
    // Everything that keeps a file from being handed off, the pause of every submission first.
    const stops = [ERP_FILING_DISPATCH_ACTIVE ? null : 'ERP_FILING_DISPATCH_PAUSED', detail.handoffStopped].filter((r): r is string => r !== null);

    return (
        <PacketClient
            detail={toWire(detail)}
            company={book.entityLabel}
            currency={currency}
            authorities={authoritiesFor(toWire(authorities), book.taxpayerId, detail.packet.filingService)}
            handoffStops={stops}
            userId={ctx.userId ?? ''}
        />
    );
}
