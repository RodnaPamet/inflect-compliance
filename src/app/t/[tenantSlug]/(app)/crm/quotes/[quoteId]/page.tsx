import { notFound } from 'next/navigation';
import { getTenantCtx } from '@/app-layer/context';
import { listCrmQuoteDocumentLinks } from '@/app-layer/usecases/crm/quote-documents';
import { listCrmQuotePresentations } from '@/app-layer/usecases/crm/quote-presentations';
import { getCrmQuote } from '@/app-layer/usecases/crm/quotes';
import { NotFoundError } from '@/lib/errors/types';
import { toWire } from '../quote-ui';
import { QuoteClient } from './QuoteClient';

export const dynamic = 'force-dynamic';

/**
 * One CRM quote (Inflect Business P06.3c): its current revision's lines and
 * totals, its approval and decisions, its PDFs and customer links, its
 * presentation log, its earlier revisions, and its place in the finance
 * queue. Read through the usecases the API uses, so a quote on a deal the
 * caller may not see is a 404 here as there, and every button is offered as
 * the server decides it (`canWork`, `canDecide`, `canRecord`, the finance
 * offer). The page reads again after every command.
 */
export default async function CrmQuotePage({ params }: { params: Promise<{ tenantSlug: string; quoteId: string }> }) {
    const { tenantSlug, quoteId } = await params;
    const ctx = await getTenantCtx({ tenantSlug });
    let detail;
    try {
        detail = await getCrmQuote(ctx, quoteId);
    } catch (err) {
        if (err instanceof NotFoundError) notFound();
        throw err;
    }
    const links = await listCrmQuoteDocumentLinks(ctx, detail.current.id);
    const presentations = await listCrmQuotePresentations(ctx, detail.current.id);
    return <QuoteClient detail={toWire(detail)} links={toWire(links)} presentations={toWire(presentations)} />;
}
