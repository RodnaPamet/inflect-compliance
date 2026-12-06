/**
 * The sampler, and the one rule it holds: a remote caller never switches our
 * sampling off (#6129).
 *
 * Next.js parents every incoming request's root span on the request's
 * `traceparent` header. The SDK's default sampler is `ParentBased(AlwaysOn)`,
 * whose `remoteParentNotSampled` is `AlwaysOff`, so a caller sending a
 * not-sampled flag (`…-00`) made every span of its request unexported, and
 * kept itself out of the trace backend. Both remote cases are `AlwaysOn` here:
 * the caller's trace id still continues, its sampling decision does not.
 * Local parents keep the default behaviour.
 */
import { AlwaysOnSampler, ParentBasedSampler, type Sampler } from '@opentelemetry/sdk-trace';

export function remoteCannotDisableSampling(): Sampler {
    return new ParentBasedSampler({
        root: new AlwaysOnSampler(),
        remoteParentSampled: new AlwaysOnSampler(),
        remoteParentNotSampled: new AlwaysOnSampler(),
    });
}
