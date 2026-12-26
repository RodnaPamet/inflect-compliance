/**
 * The tabs between the pages of one entry of the PM module's menu (`SectionTabs`, 8.5), which
 * Roadmap, Checklists, Time and Automations share: links in a named navigation, the current page
 * marked, 44 px high on a touch screen.
 */
import * as React from 'react';
import { render, screen, within } from '@testing-library/react';
import { axe } from 'jest-axe';

let mockPathname = '/t/acme/pm/time';
jest.mock('next/navigation', () => ({ usePathname: () => mockPathname }));
jest.mock('@/lib/tenant-context-provider', () => ({ useTenantHref: () => (path: string) => `/t/acme${path}` }));

import { SectionTabs } from '@/components/pm/SectionTabs';
import { TimeTabs } from '@/components/pm/time/TimeTabs';

const TABS = [
    { href: '/t/acme/pm/time', text: 'My time' },
    { href: '/t/acme/pm/time/timesheets', text: 'Timesheets' },
];

describe('SectionTabs', () => {
    it('names the navigation, links each page and marks the current one alone', async () => {
        mockPathname = '/t/acme/pm/time/timesheets';
        const { container } = render(<SectionTabs label="Time" tabs={TABS} testId="tabs" />);
        const links = within(screen.getByRole('navigation', { name: 'Time' })).getAllByRole('link');
        expect(links.map((l) => [l.textContent, l.getAttribute('href'), l.getAttribute('aria-current')])).toEqual([
            ['My time', '/t/acme/pm/time', null],
            ['Timesheets', '/t/acme/pm/time/timesheets', 'page'],
        ]);
        expect(await axe(container)).toHaveNoViolations();
    });

    it('gives every tab the height a finger needs', () => {
        render(<SectionTabs label="Time" tabs={TABS} testId="tabs" />);
        for (const link of screen.getAllByRole('link')) expect(link.className.split(/\s+/)).toEqual(expect.arrayContaining(['inline-flex', 'pointer-coarse:min-h-11']));
    });
});

describe('TimeTabs', () => {
    it('shows only the pages the person may open, and no tabs for one page', () => {
        const { unmount } = render(<TimeTabs affordances={{ track: true, approve: false, view: true } as React.ComponentProps<typeof TimeTabs>['affordances']} />);
        expect(within(screen.getByTestId('pm-time-tabs')).getAllByRole('link').map((l) => l.getAttribute('href'))).toEqual(['/t/acme/pm/time', '/t/acme/pm/time/totals']);
        unmount();
        render(<TimeTabs affordances={{ track: true, approve: false, view: false } as React.ComponentProps<typeof TimeTabs>['affordances']} />);
        expect(screen.queryByTestId('pm-time-tabs')).toBeNull();
    });
});
