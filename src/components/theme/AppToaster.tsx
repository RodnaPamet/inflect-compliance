'use client';

/**
 * The global toast host (#5821).
 *
 * `CopyButton` / `CopyText`, the optimistic-update hook and the Epic 67 undo
 * toasts all emit into this one `sonner` Toaster; without it every `toast()`
 * call is a silent no-op.
 *
 * ═══ THE APP'S THEME, NOT A FIXED ONE ═══
 *
 * It was pinned to `theme="dark"`, so in the light theme every toast was a
 * dark slab on a light page. It now reads `useTheme()` — the same provider the
 * rest of the app is painted from — so it switches with the user's choice.
 *
 * ═══ WHERE IT SITS ═══
 *
 * From `md` up: top-centre. Below `md` (the shell's phone/desktop split):
 * bottom-centre. Both keep off the page header's actions, which are exactly
 * what a person reaches for after an action that toasts. Top-right, where it
 * stood on a desktop until #6889, a notice of the first "Freeze" caught 73
 * clicks on "Share", and stayed, because `sonner` holds a toast while the
 * pointer is over it. Measured on 62 pages at 1280 px: a notice top-right
 * covers a button, a link or a field on all 62, bottom-centre on 9, top-centre
 * on 4. Bottom-right is the assistant's corner.
 *
 * `sonner` takes one `position` per Toaster and has no per-breakpoint
 * form, so the position follows the viewport width. Its own phone styles
 * (below 600px) stretch the toast across the screen and read `mobileOffset`;
 * the bottom offset there adds the home-indicator inset so a toast never sits
 * under it.
 *
 * Until the width is known (the server render and the first client render),
 * it is the desktop position: `sonner` renders no toast before then anyway,
 * so the first toast always lands in the right place.
 *
 * ═══ ITS OWN WORDS ═══
 *
 * `sonner` names the close button "Close toast" and the region
 * "Notifications" in English unless told otherwise; both come from the
 * catalog (#5828).
 *
 * ═══ THE PRODUCT'S TEXT COLOURS ═══
 *
 * On its light tints `sonner`'s own text is under the 4.5:1 that WCAG 2.2 AA
 * asks (an error 4.36, a success 4.29, an information 4.35, a warning 3.07).
 * The tints stay; the words take the product's status colours, which are made
 * for a tint in each theme.
 */
import type { CSSProperties } from 'react';
import { useTranslations } from 'next-intl';
import { Toaster } from 'sonner';
import { TOUCH_HIT_AREA_CLASS } from '@inflect/ui/components/ui/hit-area';
import { useMediaQuery } from '@/components/ui/hooks';

import { useTheme } from './ThemeProvider';

/** Tailwind's `md`. Below it the shell is the phone layout. */
const MD_BREAKPOINT_PX = 768;

/** The names are `sonner`'s, read by its `richColors` styles; the values are tokens (src/styles/tokens.css). */
const TEXT_COLOURS = {
    '--success-text': 'var(--content-success)',
    '--info-text': 'var(--content-info)',
    '--warning-text': 'var(--content-warning)',
    '--error-text': 'var(--content-error)',
} as CSSProperties;

export function AppToaster() {
    const t = useTranslations('toaster');
    const { theme } = useTheme();
    const { width } = useMediaQuery();
    const phone = width !== undefined && width < MD_BREAKPOINT_PX;

    return (
        <Toaster
            theme={theme}
            position={phone ? 'bottom-center' : 'top-center'}
            mobileOffset={{ bottom: 'calc(16px + env(safe-area-inset-bottom, 0px))' }}
            richColors
            style={TEXT_COLOURS}
            closeButton
            duration={3000}
            containerAriaLabel={t('region')}
            toastOptions={{
                closeButtonAriaLabel: t('closeButton'),
                // `sonner` paints its close button as a 20px circle on the
                // toast's corner. On a touch screen that was the smallest
                // target on every toast, so it wears the shared 44px hit
                // area; the circle itself does not change. The button is
                // already `position: absolute`, which the `::after` needs.
                classNames: { closeButton: TOUCH_HIT_AREA_CLASS },
            }}
        />
    );
}
