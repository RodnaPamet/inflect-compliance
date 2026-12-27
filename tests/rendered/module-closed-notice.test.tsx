/**
 * Somebody who opened a page of a module that is not open to them was sent home,
 * and is told why there (#6858). The notice reads the address by itself, so the
 * pages it stands on hand it nothing.
 */
import * as React from 'react';
import { act, render, screen } from '@testing-library/react';

let mockSearch = '';
jest.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(mockSearch) }));

import { ModuleClosedNotice } from '@/components/modules/ModuleClosedNotice';
import { moduleClosedHome } from '@/lib/modules/closed-home';

const home = new URL(moduleClosedHome('acme'), 'https://test.local');
/** The address the router holds. It writes it again at every refresh, and takes a new one only from a call without its own mark. */
let held = '';
const write = window.history.replaceState.bind(window.history);
beforeEach(() => {
    window.history.replaceState = (state, unused, url) => {
        if (!(state as { __NA?: boolean } | null)?.__NA) held = String(url);
        write({ __NA: true }, unused, url);
    };
});
afterEach(() => {
    window.history.replaceState = write;
});
const refresh = () => write({ __NA: true }, '', held);
const openAt = (address: string) => {
    held = address;
    refresh();
    mockSearch = window.location.search;
};
const address = () => `${window.location.pathname}${window.location.search}`;

describe('somebody sent home from a module that is not open to them', () => {
    it('is told why, once: a reload or a bookmark does not say it again', () => {
        expect(home.pathname).toBe('/t/acme/dashboard');
        openAt(`${home.pathname}${home.search}&kept=1`);
        const { rerender, unmount } = render(<ModuleClosedNotice />);
        expect(screen.getByRole('status')).toHaveTextContent(/module that is not open to you here/);
        expect(address()).toBe('/t/acme/dashboard?kept=1');
        // A save on the page refreshes it, and the word does not come back with the router's address.
        refresh();
        expect(address()).toBe('/t/acme/dashboard?kept=1');

        // The router reads the new address, and what was said stays until the page is left.
        mockSearch = window.location.search;
        rerender(<ModuleClosedNotice />);
        expect(screen.getByRole('status')).toBeInTheDocument();
        unmount();
        render(<ModuleClosedNotice />);
        expect(screen.queryByRole('status')).toBeNull();
    });

    it('is told also where they stood on that page already', () => {
        openAt(home.pathname);
        const { rerender } = render(<ModuleClosedNotice />);
        expect(screen.queryByRole('status')).toBeNull();
        act(() => openAt(`${home.pathname}${home.search}`));
        rerender(<ModuleClosedNotice />);
        expect(screen.getByRole('status')).toBeInTheDocument();
        expect(address()).toBe('/t/acme/dashboard');
    });

    it('nobody else is, and another notice in the address stays there', () => {
        openAt('/t/acme/dashboard?notice=something-else');
        render(<ModuleClosedNotice />);
        expect(screen.queryByRole('status')).toBeNull();
        expect(address()).toBe('/t/acme/dashboard?notice=something-else');
    });
});
