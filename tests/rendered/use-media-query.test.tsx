/**
 * `useMediaQuery`: what callers build on when they swap a popover for a drawer.
 *
 *   - the server and the render that hydrates its markup agree: nothing known;
 *   - the device is known before the first paint after that;
 *   - it follows the window, and leaves no listener behind.
 */
import { act, render, renderHook, screen } from '@testing-library/react';
import * as React from 'react';
import { hydrateRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';

import { useMediaQuery } from '@/components/ui/hooks';

const realMatchMedia = window.matchMedia;
const realWidth = window.innerWidth;

/** A window of this width, for `innerWidth` and for `min-width` queries. */
function setWidth(px: number) {
    Object.defineProperty(window, 'innerWidth', { value: px, configurable: true, writable: true });
    window.matchMedia = ((query: string) => ({
        ...realMatchMedia(query),
        matches: px >= Number(/min-width:\s*(\d+)px/.exec(query)?.[1] ?? Infinity),
    })) as typeof window.matchMedia;
}

function resizeTo(px: number) {
    act(() => {
        setWidth(px);
        window.dispatchEvent(new Event('resize'));
    });
}

const actEnvironment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
let host: HTMLElement;
let root: Root | undefined;

beforeEach(() => {
    host = document.createElement('div');
    document.body.append(host);
});

afterEach(() => {
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
    act(() => root?.unmount());
    root = undefined;
    host.remove();
    window.matchMedia = realMatchMedia;
    Object.defineProperty(window, 'innerWidth', { value: realWidth, configurable: true, writable: true });
});

const seen: string[] = [];

function Probe() {
    const { device, width, height, isMobile, isTablet, isDesktop } = useMediaQuery();
    const text = JSON.stringify([device, width ?? 'none', height ?? 'none', isMobile, isTablet, isDesktop]);
    seen.push(text);
    return <p data-testid="probe">{text}</p>;
}

const NOTHING_KNOWN = JSON.stringify([null, 'none', 'none', false, false, false]);

beforeEach(() => {
    seen.length = 0;
});

describe('useMediaQuery', () => {
    it.each([
        [639, 'mobile'],
        [640, 'tablet'],
        [1023, 'tablet'],
        [1024, 'desktop'],
    ])('a window of %ipx is %s', (px, device) => {
        setWidth(px);
        const { result } = renderHook(() => useMediaQuery());
        expect(result.current).toEqual({
            device,
            width: px,
            height: window.innerHeight,
            isMobile: device === 'mobile',
            isTablet: device === 'tablet',
            isDesktop: device === 'desktop',
        });
    });

    it('says nothing on the server and in the render that hydrates', async () => {
        setWidth(1280);
        const html = renderToString(<Probe />);
        expect(seen).toEqual([NOTHING_KNOWN]);

        host.innerHTML = html;
        seen.length = 0;
        const onRecoverableError = jest.fn();
        await act(async () => {
            root = hydrateRoot(host, <Probe />, { onRecoverableError });
        });

        expect(seen[0]).toBe(NOTHING_KNOWN);
        expect(onRecoverableError).not.toHaveBeenCalled();
        expect(host.textContent).toContain('"desktop",1280');
    });

    it('knows the device in the same task that hydrates, so before a paint', async () => {
        setWidth(400);
        host.innerHTML = renderToString(<Probe />);

        // A browser paints between two tasks, and a microtask runs at the end
        // of the current one: what it reads is what the first paint shows.
        const firstPaint = new Promise<string>((resolve) => {
            function Page() {
                React.useLayoutEffect(() => {
                    queueMicrotask(() => resolve(host.textContent ?? ''));
                }, []);
                return <Probe />;
            }
            // `act` would run all effects in one go and hide a late one.
            actEnvironment.IS_REACT_ACT_ENVIRONMENT = false;
            root = hydrateRoot(host, <Page />);
        });

        expect(await firstPaint).toContain('"mobile",400');
    });

    it('follows the window, and lets go of its listener on unmount', () => {
        setWidth(1280);
        const { unmount } = render(<Probe />);
        expect(screen.getByTestId('probe')).toHaveTextContent('"desktop",1280');

        resizeTo(800);
        expect(screen.getByTestId('probe')).toHaveTextContent('"tablet",800');
        resizeTo(799);
        expect(screen.getByTestId('probe')).toHaveTextContent('"tablet",799');

        const removed = jest.spyOn(window, 'removeEventListener');
        unmount();
        expect(removed).toHaveBeenCalledWith('resize', expect.any(Function));
        removed.mockRestore();
        const renders = seen.length;
        resizeTo(400);
        expect(seen).toHaveLength(renders);
    });
});
