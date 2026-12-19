/**
 * The production halves of a run's code execution (Step 3): its transport,
 * built from the deploy's gateway identity with `codeSandboxTransportSpec()`
 * (the code policy and the pinned code-runner image) and nothing else, and its
 * start of a stopped gateway through `gateway-start.ts`.
 *
 * Both fail closed. A deploy with no gateway identity gets the unconfigured
 * transport, which refuses every call (`SANDBOX_UNREACHABLE`): there is no
 * local arm. A deploy that names no gateway instance to start gets `null`
 * from the starter, and the create then decides.
 *
 * Loaded lazily by the engines, so a run that never calls `run_code` reads no
 * PEM file and no gateway variable.
 *
 * @module lib/agentic/code-execution/from-env
 */
import { unconfiguredTransport, type SandboxTransport } from '@/lib/agentic/openshell/transport';
import type { StartResult } from '@/lib/sandbox-runtime/gateway-start';

import { codeSandboxTransportSpec } from './session';

/** The code sandbox transport for this deploy, or the refusing stub without a gateway identity. */
export async function codeSandboxTransportFromEnv(): Promise<SandboxTransport> {
    const { gatewayTransportIsConfigured, GATEWAY_WORKSPACE } = await import(
        '@/app-layer/integrations/cloud-posture/sandboxed-collector-exec'
    );
    if (!gatewayTransportIsConfigured()) return unconfiguredTransport;
    const [{ grpcSandboxTransport }, { env }] = await Promise.all([
        import('@/lib/agentic/openshell/grpc-transport'),
        import('@/env'),
    ]);
    return grpcSandboxTransport({
        endpoint: env.SANDBOX_RUNTIME_GATEWAY_ENDPOINT as string,
        caCertPath: env.SANDBOX_RUNTIME_CA_CERT_PATH as string,
        clientCertPath: env.SANDBOX_RUNTIME_CLIENT_CERT_PATH as string,
        clientKeyPath: env.SANDBOX_RUNTIME_CLIENT_KEY_PATH as string,
        workspace: GATEWAY_WORKSPACE,
        ...codeSandboxTransportSpec(),
    });
}

/** Start the deploy's gateway VM if it names one, and wait for it; `null` when it names none. */
export async function startCodeGatewayFromEnv(): Promise<StartResult | null> {
    const { gatewayStartIsConfigured } = await import('@/app-layer/integrations/cloud-posture/sandboxed-collector-exec');
    if (!gatewayStartIsConfigured()) return null;
    const [{ startGatewayAndWait }, { env }] = await Promise.all([
        import('@/lib/sandbox-runtime/gateway-start'),
        import('@/env'),
    ]);
    return startGatewayAndWait({
        healthUrl: env.SANDBOX_RUNTIME_HEALTH_URL,
        project: env.SANDBOX_RUNTIME_GATEWAY_PROJECT,
        zone: env.SANDBOX_RUNTIME_GATEWAY_ZONE,
        instance: env.SANDBOX_RUNTIME_GATEWAY_INSTANCE,
    });
}
