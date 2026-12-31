/**
 * Platform's name of a calendar provider: its sign-in app, the connection and the
 * organisation's consent are keyed by it (`usecases/user-calendar-connection.ts`), where
 * the module's tables and pages say `GOOGLE` and `MICROSOFT` (Islestone module A18a).
 */
import type { CalendarProvider } from '@prisma/client';

import type { CalendarProviderId } from '@/app-layer/usecases/module-calendar';

export const PLATFORM_PROVIDER: Readonly<Record<CalendarProvider, CalendarProviderId>> = {
    GOOGLE: 'google-calendar',
    MICROSOFT: 'outlook-calendar',
};

export function pmProviderOf(provider: CalendarProviderId): CalendarProvider {
    return provider === 'google-calendar' ? 'GOOGLE' : 'MICROSOFT';
}
