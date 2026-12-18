/**
 * Every catalogue part the booking link page reads, by `useTranslations`
 * namespace: the page itself and the primitives beneath it. The page is shown
 * in its workspace's language, so it gets its own catalogue;
 * `tests/unit/crm/booking-link-page.test.ts` walks the page's imports and
 * fails on a namespace missing here.
 */
export const BOOKING_LINK_MESSAGE_PATHS = [
    'modules.crm.bookingLink',
    'ui',
    'common.ui',
    'common.skeleton',
    'common.copy',
] as const;
