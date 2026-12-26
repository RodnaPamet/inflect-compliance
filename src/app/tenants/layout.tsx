import type { ReactNode } from 'react';

import { installableMetadata } from '@/lib/app-manifest';

export const generateMetadata = installableMetadata;

export default function TenantsLayout({ children }: { children: ReactNode }) {
    return children;
}
