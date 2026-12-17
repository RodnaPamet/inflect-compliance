/**
 * The adapter for one accounting connection (Inflect Business P07.2). The
 * synthetic test company answers in-process; a real provider gets the
 * unreachable transport, because this deployment holds no credential and
 * contacts no live book. This is the one place a connection becomes an
 * adapter, so a later provider is added here and nowhere else.
 */
import type { AccountingAdapter } from './contract';
import type { AccountingProviderName } from './capabilities';
import { fixtureTransport } from './fixture';
import { nulaAdapter, unreachableTransport } from './nula';

export function accountingAdapterFor(connection: { id: string; provider: AccountingProviderName }): AccountingAdapter {
    switch (connection.provider) {
        case 'FIXTURE':
            return nulaAdapter(fixtureTransport(connection.id));
        case 'NULA':
            return nulaAdapter(unreachableTransport);
    }
}
