/**
 * What a frame's `<main>` carries for the link past its navigation
 * (`<SkipToContent>`): an id to name it by, and the focus, which it takes from
 * that link and from nothing else. A region is not a control, so a frame gives
 * it `outline-none`.
 *
 * In a file without `'use client'`, because a frame may be a server component.
 */
export const MAIN_CONTENT = { id: 'main-content', tabIndex: -1 } as const;
