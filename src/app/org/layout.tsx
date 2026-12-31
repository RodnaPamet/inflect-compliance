import type { ReactNode } from 'react';

import { RequireFullCatalogue } from '@/components/i18n/full-catalogue';

/** Every page of an organization: any of them may read any text of the product (`src/lib/i18n/page-catalogue.ts`). */
export default function OrganizationTreeLayout({ children }: { children: ReactNode }) {
    return <RequireFullCatalogue>{children}</RequireFullCatalogue>;
}
