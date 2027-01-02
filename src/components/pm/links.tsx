/**
 * The module's links. They fetch nothing ahead: a page of the module is read when somebody
 * opens it, the rule its sidebar already keeps (`ModuleNavigation`).
 *
 * Next.js fetches the page behind every link that comes into view, here two requests a link.
 * A project's page has seven links to its other pages, and the list of projects one for each
 * project, so opening either cost the server more than the page itself.
 */
import NextLink from 'next/link';
import type { ComponentProps } from 'react';

import { TableTitleCell as PlainTitleCell } from '@/components/ui/table-title-cell';
import { TextLink as PlainTextLink } from '@/components/ui/text-link';

export default function Link(props: ComponentProps<typeof NextLink>) {
    return <NextLink prefetch={false} {...props} />;
}

export function TextLink(props: ComponentProps<typeof PlainTextLink>) {
    return <PlainTextLink prefetch={false} {...props} />;
}

export function TableTitleCell(props: ComponentProps<typeof PlainTitleCell>) {
    return <PlainTitleCell prefetch={false} {...props} />;
}
