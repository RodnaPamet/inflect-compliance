/**
 * The adapter for one bank feed (Inflect Business P20.1b): the ONE place a
 * connection becomes an adapter. Only the synthetic bank is built. A real
 * provider receives a customer's bank data, so it is a new sub-processor: it
 * is added here, with the database's `ErpBankFeedConnection_shape`, only
 * after its notice window in `docs/sub-processor-change-policy.md` has
 * closed, and only to read.
 */
import type { BankFeedAdapter, BankFeedProviderName } from './contract';
import { syntheticBankFeed } from './synthetic';

export function bankFeedAdapterFor(provider: BankFeedProviderName): BankFeedAdapter {
    switch (provider) {
        case 'SYNTHETIC':
            return syntheticBankFeed;
    }
}
