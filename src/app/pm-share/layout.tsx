/**
 * The layout of the PM module's public links (Islestone module 8.4e): outside the app
 * shell, one centred column on the theme's tokens, with nothing in it that names the
 * product's workspace, a member or a way in.
 */
import type { ReactNode } from 'react';

import { Card } from '@/components/ui/card';

export default function PublicLinkLayout({ children }: { children: ReactNode }) {
    return (
        <main className="min-h-screen bg-bg-page p-4 text-content-default sm:p-6">
            <Card className="mx-auto w-full max-w-3xl">{children}</Card>
        </main>
    );
}
