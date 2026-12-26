import type { ReactNode } from 'react';

import { installableMetadata } from '@/lib/app-manifest';

/** The sign-in page is where a phone first meets the product, so it can be put on the home screen from here. */
export const generateMetadata = installableMetadata;

export default function LoginLayout({ children }: { children: ReactNode }) {
    return children;
}
