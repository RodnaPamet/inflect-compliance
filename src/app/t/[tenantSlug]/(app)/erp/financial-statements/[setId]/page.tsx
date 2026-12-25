import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { listErpBooks } from '@/app-layer/usecases/erp/books';
import { holdsErpKey } from '@/app-layer/usecases/erp/policy';
import { listErpReportingProfiles } from '@/app-layer/usecases/erp/statements/profiles';
import { listErpPublicationPackages } from '@/app-layer/usecases/erp/statements/publication';
import { getErpStatements } from '@/app-layer/usecases/erp/statements/sets';
import { getErpStatementSigners } from '@/app-layer/usecases/erp/statements/signatures';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { NotFoundError } from '@/lib/errors/types';
import { toWire } from '@/lib/erp/ledger-ui';
import { ATTACHED_COMPONENTS } from '@/lib/erp/statements/profile';
import { SetClient } from './SetClient';

export const dynamic = 'force-dynamic';

type Ctx = Awaited<ReturnType<typeof getTenantCtx>>;

/** The set in the book the link names, else in whichever of the workspace's books holds it. */
async function findSet(ctx: Ctx, setId: string, askedBook: string | undefined) {
    const books = await listErpBooks(ctx);
    const ordered = [...books.filter((b) => b.id === askedBook), ...books.filter((b) => b.id !== askedBook)];
    for (const book of ordered) {
        try {
            return { book, set: await getErpStatements(ctx, book.id, setId) };
        } catch (err) {
            if (!(err instanceof NotFoundError)) throw err;
        }
    }
    return null;
}

/**
 * One year's financial statements (Inflect Business P18.3): the statements
 * beside the year before, what the checks found, what changed since the
 * revision before, who signed, and the publication package. The steps
 * offered are the usecase's own `can`.
 */
export default async function ErpStatementSetPage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string; setId: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const { tenantSlug, setId } = await params;
    const { book: asked } = await searchParams;
    const ctx = await getTenantCtx({ tenantSlug });
    if (!holdsErpKey(ctx, 'view')) {
        const t = await getTranslations('modules');
        return <ForbiddenPage message={t('erp.ledger.forbidden')} />;
    }
    const found = await findSet(ctx, setId, Array.isArray(asked) ? asked[0] : asked);
    if (!found) notFound();
    const { book, set } = found;
    const [signers, publications, profiles] = await Promise.all([
        getErpStatementSigners(ctx, book.id, set.id),
        listErpPublicationPackages(ctx, book.id, { fiscalYear: set.fiscalYear }),
        listErpReportingProfiles(ctx, book.id, { fiscalYear: set.fiscalYear }),
    ]);
    const profile = profiles.items.find((p) => p.id === set.profileId);
    return (
        <SetClient
            entityLabel={book.entityLabel}
            set={toWire(set)}
            signers={toWire(signers)}
            publications={toWire(publications)}
            attached={ATTACHED_COMPONENTS.filter((c) => profile?.components.find((p) => p.component === c)?.included ?? true)}
            today={new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Sofia' }).format(new Date())}
        />
    );
}
