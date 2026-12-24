/**
 * A public intake form (Islestone module A9b2; Islestone's
 * `src/app/f/[publicId]/page.tsx`, sub-phase 2.6b, same licensor; its owner
 * decisions 86, 88 and 98, decision 823 here), reached at
 * `/pm-forms/<publicId>` with no session: `/pm-forms/` is a public path in
 * `src/lib/auth/guard.ts`, metered at the edge. Server-rendered from the
 * form's own published text and a freshly signed form token; every case of a
 * form that is not open to the public (unknown, members only, unpublished or
 * archived, its project archived, deleted or with intake off, its workspace
 * deleted or without PM, public forms closed on this deployment) is the one
 * 404.
 *
 * It never reads the session: a signed-in member who opens the link is anyone
 * else. It is shown in the workspace's language, as every page this product
 * serves to someone outside the workspace (#5996), because the product knows
 * no language of theirs.
 *
 * Its title is the form's name, and it says nothing else of where the form
 * lives. No referrer leaves the page, and it is not indexed.
 */
import type { Metadata } from 'next';
import { NextIntlClientProvider } from 'next-intl';
import { notFound } from 'next/navigation';
import { cache } from 'react';

import { getPublicIntakeForm } from '@/app-layer/usecases/pm/intake-public';
import { PublicIntakeForm } from '@/components/pm/intake/public/PublicIntakeForm';
import { PUBLIC_INTAKE_MESSAGE_PATHS } from '@/components/pm/intake/public/messages';
import { workspaceMessages } from '@/lib/i18n/workspace-text';

export const dynamic = 'force-dynamic';

/** One read of the form per request, shared by the title and the page. */
const formView = cache((publicId: string) => getPublicIntakeForm(publicId));

export async function generateMetadata({ params }: { params: Promise<{ publicId: string }> }): Promise<Metadata> {
    const view = await formView((await params).publicId);
    return { ...(view ? { title: view.name } : {}), robots: { index: false, follow: false }, referrer: 'no-referrer' };
}

export default async function PublicIntakeFormPage({ params }: { params: Promise<{ publicId: string }> }) {
    const { publicId } = await params;
    const view = await formView(publicId);
    if (!view) notFound();
    return (
        <NextIntlClientProvider locale={view.locale} messages={await workspaceMessages(view.locale, PUBLIC_INTAKE_MESSAGE_PATHS)}>
            <div lang={view.locale}>
                <PublicIntakeForm publicId={view.publicId} name={view.name} definition={view.definition} token={view.token} />
            </div>
        </NextIntlClientProvider>
    );
}
