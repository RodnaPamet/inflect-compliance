/**
 * The adapter for one channel connection (Inflect Business P08.1). This is the
 * one place a connection becomes an adapter, so a later provider (after its
 * sub-processor notice) is added here and nowhere else.
 */
import type { ChannelAdapter, CrmChannelProviderName } from './contract';
import { syntheticChannelAdapter, syntheticChannelAdapterWith, type SyntheticMailbox } from './synthetic';

/**
 * `mailbox` is where the synthetic provider keeps a connection's messages
 * (P08.2); a caller that reads mail passes it, and a real provider ignores it.
 */
export function channelAdapterFor(
    connection: { provider: CrmChannelProviderName },
    options: { mailbox?: SyntheticMailbox } = {},
): ChannelAdapter {
    switch (connection.provider) {
        case 'SYNTHETIC':
            return options.mailbox ? syntheticChannelAdapterWith(options.mailbox) : syntheticChannelAdapter;
    }
}
