import type { ReactNode } from 'react';

import { RequireFullCatalogue } from '@/components/i18n/full-catalogue';

/** Every page of a workspace: any of them may read any text of the product (`src/lib/i18n/page-catalogue.ts`). */
export default function WorkspaceTreeLayout({ children }: { children: ReactNode }) {
    return <RequireFullCatalogue>{children}</RequireFullCatalogue>;
}
