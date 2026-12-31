'use client';

/**
 * How the reads of a part of the product travel.
 *
 * `useTenantSWR` asks each read with `apiGet`, a request of its own. A module whose screens
 * open with many small reads can put a reader of its own above them, which answers for each
 * address and may ask for several in one request: the project module does
 * (`src/components/pm/live/ReadsTogether.tsx`). Whoever reads sees no difference: the same
 * data, the same `ApiClientError`. With no provider above, a read is `apiGet`.
 */
import { createContext, useContext, type ReactNode } from 'react';
import type { ZodSchema } from 'zod';

import { apiAnswer, apiGet, type ApiAnswer } from '@/lib/api-client';

/** Answers one address, whichever way it was asked. */
export type AskForAnswer = (url: string) => Promise<ApiAnswer>;
type ApiGet = <T>(url: string, schema?: ZodSchema<T>) => Promise<T>;

const ApiReadsContext = createContext<ApiGet | null>(null);

/** `apiGet` over another way to ask. Made once for as long as `ask` lives: it is part of every read's fetcher. */
export function apiGetThrough(ask: AskForAnswer): ApiGet {
    return async <T,>(url: string, schema?: ZodSchema<T>) => apiAnswer<T>(await ask(url), schema);
}

export function ApiReadsProvider({ get, children }: { get: ApiGet; children: ReactNode }) {
    return <ApiReadsContext.Provider value={get}>{children}</ApiReadsContext.Provider>;
}

/** The `apiGet` of this part of the product. */
export function useApiGet(): ApiGet {
    return useContext(ApiReadsContext) ?? apiGet;
}
