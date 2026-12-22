/**
 * The one place a payment provider becomes an adapter. A real provider is a
 * new sub-processor with its own notice window, chosen by the owner (U12),
 * and is added here in that change.
 *
 * @module lib/erp/payment-provider/resolve
 */
import type { PaymentProviderAdapter, PaymentProviderName } from './contract';
import { syntheticPaymentProvider } from './synthetic';

export function paymentProviderFor(provider: PaymentProviderName): PaymentProviderAdapter {
    switch (provider) {
        case 'SYNTHETIC':
            return syntheticPaymentProvider;
    }
}
