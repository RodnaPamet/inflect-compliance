/**
 * The layout of the PM module's public intake pages (Islestone module A9b2;
 * Islestone's `src/app/f/layout.tsx`, sub-phase 2.6b, same licensor): outside
 * the app shell, a single centred column on the theme's tokens. Nothing here
 * names a workspace, a project or a member.
 */
import type { ReactNode } from 'react';

import { Card } from '@/components/ui/card';

export default function PublicIntakeLayout({ children }: { children: ReactNode }) {
    return (
        <main className="min-h-screen bg-bg-page p-4 text-content-default sm:p-6">
            <Card className="mx-auto w-full max-w-xl">{children}</Card>
        </main>
    );
}
