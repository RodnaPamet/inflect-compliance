/**
 * The adapter for one accounting connection (Inflect Business P07.2). The
 * synthetic test company answers in-process; a real provider gets the
 * unreachable transport, because this deployment holds no credential and
 * contacts no live book. This is the one place a connection becomes an
 * adapter, so a later provider is added here and nowhere else.
 */
import type { AccountingAdapter } from './contract';
import type { AccountingProviderName } from './capabilities';
import { fixtureTransport, type FixtureBook } from './fixture';
import { nulaAdapter, unreachableTransport } from './nula';

/**
 * `book` is where the synthetic test company keeps its invoices (P07.3); a
 * caller that issues or reads invoices passes it, and a real provider ignores
 * it.
 */
export function accountingAdapterFor(
    connection: { id: string; provider: AccountingProviderName },
    options: { book?: FixtureBook } = {},
): AccountingAdapter {
    switch (connection.provider) {
        case 'FIXTURE':
            return nulaAdapter(fixtureTransport(connection.id, { book: options.book }));
        case 'NULA':
            return nulaAdapter(unreachableTransport);
    }
}
