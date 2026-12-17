/**
 * The adapter for one channel connection (Inflect Business P08.1). This is the
 * one place a connection becomes an adapter, so a later provider (after its
 * sub-processor notice) is added here and nowhere else.
 */
import type { ChannelAdapter, CrmChannelProviderName } from './contract';
import { syntheticChannelAdapter } from './synthetic';

export function channelAdapterFor(connection: { provider: CrmChannelProviderName }): ChannelAdapter {
    switch (connection.provider) {
        case 'SYNTHETIC':
            return syntheticChannelAdapter;
    }
}
