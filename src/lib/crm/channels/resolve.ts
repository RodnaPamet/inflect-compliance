/**
 * The adapter for one channel connection (Inflect Business P08.1). This is the
 * one place a connection becomes an adapter, so a later provider (after its
 * sub-processor notice) is added here and nowhere else.
 */
import type { ChannelAdapter, CrmChannelProviderName } from './contract';
import { syntheticChannelAdapter, syntheticChannelAdapterWith, type SyntheticSources } from './synthetic';

/**
 * `mailbox` and `calendar` are where the synthetic provider keeps a
 * connection's messages (P08.2) and calendar changes (P08.3); a caller that
 * reads them passes them, and a real provider ignores them.
 */
export function channelAdapterFor(
    connection: { provider: CrmChannelProviderName },
    options: SyntheticSources = {},
): ChannelAdapter {
    switch (connection.provider) {
        case 'SYNTHETIC':
            return options.mailbox || options.calendar ? syntheticChannelAdapterWith(options) : syntheticChannelAdapter;
    }
}
