/**
 * INFLECT'S OWN A2A AGENT CARD, one per tenant (#3742; threat-model R19).
 *
 * A peer pins a card before it exchanges a single message (`peer-agent-card.ts`,
 * pinning rule 1). Until this module, Inflect pinned its peers' cards and
 * published none of its own: an operator handed each peer Inflect's endpoint,
 * its identity and its public key out of band. This builds, signs and verifies
 * the card that replaces that hand-over.
 *
 * ## One card per tenant, and it is the tenant's identity (owner decisions, 2026-10-20)
 *
 * The card lives at `<origin>/api/a2a/<tenantSlug>/agent-card.json`, and that
 * URL IS the tenant's A2A identity: the sender of every receipt the tenant
 * signs, and the recipient every peer must address. Inflect names a peer by
 * its card URL, so naming itself the same way is what lets one Inflect tenant
 * pin another. The identity it replaces, `inflect:a2a/<tenantId>/<peerId>`, was
 * per pair: each side's card URL would have needed the peer id the other side
 * assigns, which exists only once that side has registered this one, by that
 * very URL.
 *
 * The card names a per-tenant endpoint, `<origin>/api/a2a/<tenantSlug>`, where
 * the peer is found from its own credential.
 *
 * ## What the card carries, and what it never does
 *
 * Exactly the members `CARD_MEMBERS` lists. The pinning fields are:
 * - the endpoint and how it authenticates;
 * - the identity;
 * - the receipt format;
 * - the public key the tenant signs with now, and, for
 *   `A2A_PREVIOUS_KEY_GRACE_MS` after a rotation, the one it signed with
 *   before.
 *
 * The PEER card has no agent list: its `skills` is always empty, and typed
 * `readonly never[]` so it cannot acquire one. It also has no tenant name, no
 * tool name and no workflow name (R19). The tenant's slug is in it because it
 * is in the URL a peer was given. A test asserts the member set over the whole
 * document.
 *
 * ## Two variants, one member set (#3862)
 *
 * `buildInflectHostConsumerCard` builds a second variant for HOST CONSUMERS —
 * the principal admitted by `a2a-host-consumer-admission.ts`. It carries the
 * same `CARD_MEMBERS`, so `verifyInflectAgentCard` verifies either, and differs
 * in exactly two values: `skills` lists the advertised workflows, and
 * `securitySchemes` names the OAuth2 client-credentials flow instead of a
 * peer's bearer credential.
 *
 * **The host variant's skills do not depend on the tenant.** They are the
 * workflows that carry reviewed public copy, so the list is identical for every
 * tenant and discloses nothing tenant-specific. Which workflows a given
 * consumer may actually call is NOT on the card — it is `HostConsumer.workflowKeys`,
 * enforced per request from the row by `startInboundRun`. A card that published
 * the grants would have had to publish the union across a tenant's consumers,
 * telling each what the others may call. The owner decision is on #3862.
 *
 * A consequence to keep in mind before "fixing" it: the card advertises more
 * than most callers may invoke, so `WORKFLOW_NOT_ALLOWED` is an EXPECTED answer
 * to a well-formed request, not a misconfiguration.
 *
 * Which path serves which variant is decided in `a2a-agent-card.ts`.
 *
 * ## The signature
 *
 * Ed25519 by the key in force, over a domain-separated canonical form of every
 * other member, and, since #6124, the A2A spec's JWS (`signatures`, alg EdDSA)
 * over the RFC 8785 form of the card, made with the same key. Signing is
 * deterministic, so the card a peer fetches twice is
 * the same bytes, and its pin holds until a key changes. A rotation changes the
 * card, and so does the end of the grace period: each is a change the PEER
 * re-approves, by the rule that a changed card refuses traffic until a person
 * approves it (`docs/a2a-threat-model.md`, pinning rule 4).
 *
 * ## The hybrid card (post-quantum step 5, #6090)
 *
 * A key entry may carry `publicKeyMlDsa`, its ML-DSA-65 half. When the CURRENT
 * key does, the card must be signed with both halves: `x-inflect-signature`
 * names `Ed25519+ML-DSA-65` over the same bytes, and `signatures` holds an
 * `ML-DSA-65` JWS beside the EdDSA one. A card whose current key has a half and
 * is signed with Ed25519 alone is refused (no downgrade). Step 5 taught the
 * verifier; since step 6 (#6091) a key holding a half signs this way. The
 * ML-DSA half signs through the caller's stable signer, because Node's
 * ML-DSA-65 is hedged and the card must be the same bytes on every fetch.
 *
 * This module is PURE: no I/O, no Prisma, no environment.
 */
import { canonicalJson } from '@/lib/canonical-json';
import { harnessKeyFingerprint } from '@/lib/agentic/harness-contract';
import { ed25519PublicKeyFromMaterial } from '@/lib/mcp/receipt-verification';
import type { KeyObject } from 'node:crypto';

import { signHexWithSuite, signWithSuite, verifyHexWithSuite, verifyWithSuite } from '@/lib/security/signature-suite';
// Type-only, so this module stays free of the workflow engine at runtime and
// the published skill shape has ONE definition rather than two that can drift.
import type { A2aPublicSkill } from '@/lib/agentic/workflow-types';

import { a2aReceiptVersionFor, type A2aReceiptVersion } from './receipt';
import {
    a2aSigningSuiteOf,
    a2aSuiteOf,
    a2aVerificationKeys,
    halvesOf,
    type A2aKeyHalves,
    type A2aSuite,
    type A2aTrustedKey,
} from './signer-key';

/** The card's own format, and the domain its signature is made over. */
export const INFLECT_AGENT_CARD_VERSION = 'inflect-a2a-card/1';

/**
 * How long the card names the previous key after a rotation. A peer that pinned
 * the card before the rotation verifies, during this window, the answers to
 * tasks it sent under the old key. After it, the card names the new key alone.
 * A source constant: changing it is a reviewed diff.
 */
export const A2A_PREVIOUS_KEY_GRACE_MS = 7 * 24 * 60 * 60 * 1000;

/** The path under the deployment's origin. The card URL is the tenant's identity. */
export function inflectA2aCardPath(tenantSlug: string): string {
    return `/api/a2a/${tenantSlug}/agent-card.json`;
}

/** Where a peer sends a task. The peer is found from its own credential. */
export function inflectA2aEndpointPath(tenantSlug: string): string {
    return `/api/a2a/${tenantSlug}`;
}

/**
 * WHERE A HOST LOOKS FOR THE CARD, relative to the per-tenant base (#3862).
 *
 * Two paths, because the protocol renamed the file and SAP's toolkit did not
 * follow. `agent.json` is the pre-0.3 name and the one SAP's Joule toolkit
 * composes — "destination base URL" + `/.well-known/agent.json`, confirmed from
 * `skills/joule-a2a-agent/SKILL.md:311` ("must be served at") at the toolkit's
 * 2026-04-21 head. `agent-card.json` is the v0.3/v1.0 name. A host reading
 * either spec, or SAP's toolkit, finds the card.
 *
 * Both serve the SAME bytes. They are not alternatives to
 * `inflectA2aCardPath` — that path is the tenant's signed IDENTITY and still
 * serves the peer card.
 */
export const HOST_CONSUMER_CARD_FILENAMES = ['agent.json', 'agent-card.json'] as const;

/** The well-known paths the host card is served at, in a fixed order. */
/** The HTTP+JSON interface's URL path (#6124): its operations are resources under it. */
export function inflectA2aRestPath(tenantSlug: string): string {
    return `${inflectA2aEndpointPath(tenantSlug)}/rest`;
}

export function inflectA2aHostCardPaths(tenantSlug: string): readonly string[] {
    return HOST_CONSUMER_CARD_FILENAMES.map((f) => `/api/a2a/${tenantSlug}/.well-known/${f}`);
}

/** Where a host consumer exchanges its client credentials for a token (J1). */
export function inflectA2aTokenPath(tenantSlug: string): string {
    return `/api/a2a/${tenantSlug}/token`;
}

/** The tenant's A2A identity: its card URL. `origin` is `inflectA2aOrigin()`. */
export function inflectA2aIdentity(origin: string, tenantSlug: string): string {
    return `${origin}${inflectA2aCardPath(tenantSlug)}`;
}

export interface CardSigningKey {
    /** The raw 32-byte Ed25519 public key, hex. */
    readonly publicKeyHex: string;
    /** SPKI SHA-256, hex: the key id every receipt records. */
    readonly fingerprint: string;
    /**
     * The key's ML-DSA-65 half, raw 1,952 bytes as lowercase hex, or `null`
     * (#6091). Named on the card only when present, so a key without one keeps
     * exactly the card it had.
     */
    readonly publicKeyMlDsa?: string | null;
}

/**
 * The key a card is signed with (#6091). The ML-DSA half signs through a
 * callback, not a private key: Node's ML-DSA-65 is hedged, so the same card
 * signed twice would differ, and a pinned peer hashes the whole card. The
 * caller supplies a signer that returns the SAME signature for the same bytes
 * (`stableCardMlDsaSigner`, which stores them), and this module stays pure.
 */
export interface A2aCardSigner {
    readonly privateKey: KeyObject;
    readonly fingerprint: string;
    /** Absent or `null` for an Ed25519-only key. */
    readonly mlDsa?: {
        readonly publicKeyHex: string;
        /** The ML-DSA-65 signature (3,309 bytes) over exactly `message`, the same every time. */
        readonly sign: (message: Buffer) => Promise<Buffer>;
    } | null;
}

export interface RetiredCardKey extends CardSigningKey {
    readonly retiredAt: Date;
}

export interface InflectAgentCardInput {
    readonly origin: string;
    readonly tenantSlug: string;
    readonly current: CardSigningKey;
    /** The most recently retired key, if any. Named only while within the grace period. */
    readonly previous: RetiredCardKey | null;
    readonly now: Date;
}

/** The card's members, all of them. Anything else is a defect. */
export const CARD_MEMBERS = [
    'name',
    'description',
    'url',
    'version',
    'protocolVersion',
    'preferredTransport',
    'capabilities',
    'supportsAuthenticatedExtendedCard',
    'defaultInputModes',
    'defaultOutputModes',
    'skills',
    'securitySchemes',
    'security',
    'x-inflect',
    'x-inflect-signature',
    'signatures',
] as const;

const SIGNATURE_MEMBER = 'x-inflect-signature';
/** The A2A spec's own member: JWS over the RFC 8785 form of the card (#6124). */
const JWS_MEMBER = 'signatures';

export interface InflectCardKey {
    readonly publicKey: string;
    /** The key's ML-DSA-65 half, raw 1,952 bytes as lowercase hex (#6090). Absent on an Ed25519-only key. */
    readonly publicKeyMlDsa?: string;
    readonly fingerprint: string;
    readonly status: 'CURRENT' | 'PREVIOUS';
    /** Set on the previous key: when it stops being named. */
    readonly validUntil?: string;
}

export type UnsignedInflectAgentCard = {
    readonly name: string;
    readonly description: string;
    readonly url: string;
    readonly version: string;
    readonly protocolVersion: string;
    readonly preferredTransport: 'JSONRPC';
    /**
     * Both declared together (#6123, owner decision 2026-12-06): a pinned peer
     * compares the whole card, so its capabilities moved once and every Inflect
     * peer connection is re-approved once. Push goes only to the URL a person
     * saved for the peer, never one a request names.
     */
    readonly capabilities: { readonly streaming: true; readonly pushNotifications: true };
    /**
     * A pinned peer may ask `agent/getAuthenticatedExtendedCard` for its own
     * view (#6124, owner decision 2026-12-06): declared with push, so the card
     * changes once.
     */
    readonly supportsAuthenticatedExtendedCard: true;
    readonly defaultInputModes: readonly string[];
    readonly defaultOutputModes: readonly string[];
    readonly skills: readonly never[];
    readonly securitySchemes: { readonly peerCredential: { readonly type: 'http'; readonly scheme: 'bearer' } };
    readonly security: readonly [{ readonly peerCredential: readonly [] }];
    readonly 'x-inflect': {
        readonly format: typeof INFLECT_AGENT_CARD_VERSION;
        readonly identity: string;
        /** The receipt version the CURRENT key signs: `/2` for a hybrid key (#6091). */
        readonly receipt: A2aReceiptVersion;
        readonly signingKeys: readonly InflectCardKey[];
    };
};

/**
 * One A2A `AgentCardSignature`: a JWS (RFC 7515) with a detached payload, the
 * card's RFC 8785 form without `signatures`. Both members are base64url.
 */
export interface A2aCardJws {
    readonly protected: string;
    readonly signature: string;
}

/**
 * The protected header of one card JWS. `kid` is the key's fingerprint (its
 * Ed25519 half's) on both entries. The ML-DSA-65 entry (#6091) embeds its half
 * as an `AKP` JWK (the ML-DSA JOSE draft); a verifier never uses the embedded
 * key, only the one it trusts.
 */
export type A2aCardJwsHeader =
    | {
          readonly alg: 'EdDSA';
          readonly typ: 'JOSE';
          readonly kid: string;
          readonly jwk: { readonly kty: 'OKP'; readonly crv: 'Ed25519'; readonly x: string };
      }
    | {
          readonly alg: 'ML-DSA-65';
          readonly typ: 'JOSE';
          readonly kid: string;
          readonly jwk: { readonly kty: 'AKP'; readonly alg: 'ML-DSA-65'; readonly pub: string };
      };

/** What signing adds: Inflect's own signature, then the spec's JWS over the result. */
export type InflectCardSignature = {
    readonly 'x-inflect-signature': {
        /** The CURRENT key's suite: `Ed25519`, or `Ed25519+ML-DSA-65` for a hybrid key (#6091). */
        readonly alg: 'Ed25519' | 'Ed25519+ML-DSA-65';
        readonly keyFingerprint: string;
        /** Hex: Ed25519 (64 bytes), or Ed25519 then ML-DSA-65 (3,373 bytes). */
        readonly value: string;
    };
    /** The EdDSA JWS, then, for a hybrid key, the ML-DSA-65 one. */
    readonly signatures: readonly A2aCardJws[];
};

export type InflectAgentCard = UnsignedInflectAgentCard & InflectCardSignature;

/**
 * THE HOST-CONSUMER CARD (#3862). Same members as the peer card; two values
 * differ.
 *
 * `skills` lists the workflows carrying reviewed public copy — see the module
 * header for why that is not the caller's grant. `securitySchemes` names the
 * OAuth2 client-credentials flow in the STANDARD members, so a host that reads
 * only the A2A spec can authenticate without knowing anything Inflect-specific:
 * it finds `tokenUrl`, posts its client id and secret, and gets a bearer.
 */
export type UnsignedInflectHostConsumerCard = Omit<
    UnsignedInflectAgentCard,
    'skills' | 'securitySchemes' | 'security' | 'capabilities' | 'supportsAuthenticatedExtendedCard'
> & {
    /** A host consumer has no extended card; the v1.0 `GetExtendedAgentCard` is refused. */
    readonly supportsAuthenticatedExtendedCard: false;
    /**
     * Streaming, and no push (#6123, owner decision 2026-12-06): a host
     * consumer streams under its own quota and gets no push, so its card says
     * `pushNotifications: false` and the push methods answer the spec's
     * `PushNotificationNotSupportedError`.
     */
    readonly capabilities: { readonly streaming: true; readonly pushNotifications: false };
    readonly skills: readonly A2aPublicSkill[];
    readonly securitySchemes: {
        readonly hostConsumerOAuth2: {
            readonly type: 'oauth2';
            readonly flows: {
                readonly clientCredentials: {
                    readonly tokenUrl: string;
                    /** Required by the A2A schema; we define no scopes, so it is empty. */
                    readonly scopes: Readonly<Record<string, string>>;
                };
            };
        };
    };
    readonly security: readonly [{ readonly hostConsumerOAuth2: readonly [] }];
};

export type InflectHostConsumerCard = UnsignedInflectHostConsumerCard & InflectCardSignature;

/** Either variant, before signing. What `signInflectAgentCard` accepts. */
export type UnsignedInflectCardVariant = UnsignedInflectAgentCard | UnsignedInflectHostConsumerCard;

/**
 * THE EXTENSION URI Inflect's card data travels under on a v1.0 card (#3866).
 *
 * A URN, not an https URL, and deliberately. The spec wants a URI as an
 * IDENTIFIER; an https URL invites a client to fetch it, and there is nothing
 * at the other end. A per-deployment URL was the other candidate and is worse:
 * the same extension would then have a different identity on every deployment,
 * so no client could recognise it as the same thing twice.
 */
export const INFLECT_V1_CARD_EXTENSION_URI = 'urn:inflect:a2a:card-extension:1';

/** One entry of a v1.0 card's `supportedInterfaces`. */
export interface InflectV1AgentInterface {
    readonly url: string;
    /**
     * `protocol_binding` in the proto. JSONRPC at the endpoint, and since #6124
     * HTTP+JSON at its `/rest` interface and GRPC at the origin (the gRPC
     * listener), both of which admit host consumers only.
     */
    readonly protocolBinding: 'JSONRPC' | 'HTTP+JSON' | 'GRPC';
    readonly protocolVersion: string;
    /** v1.0's native tenant scoping, which the per-tenant URL already encodes. */
    readonly tenant: string;
}

/**
 * THE v1.0 HOST-CONSUMER CARD (#3866).
 *
 * Not a re-spelling of the v0.3 card — a different shape. v1.0 replaces the
 * top-level `url` / `protocolVersion` / `preferredTransport` with a REQUIRED
 * `supportedInterfaces`, and renames `security` to `securityRequirements`.
 * Measured from the vendored proto, not from the migration guide: `AgentCard`
 * requires name, description, supportedInterfaces, version, capabilities,
 * defaultInputModes, defaultOutputModes and skills.
 *
 * ## Inflect's data rides in a DECLARED EXTENSION, not an `x-` member
 *
 * v1.0 has no `x-` convention and protobuf JSON rejects unknown fields, so a
 * top-level `x-inflect` would make the card unparseable to a strict client.
 * v1.0 does have `capabilities.extensions[]`, which is exactly the mechanism
 * for this, so the identity, the receipt format, the signing keys AND the
 * Ed25519 signature travel in its `params` (owner decision, #3866).
 *
 * **`required: false`, and that is load-bearing.** The spec obliges a server to
 * return `ExtensionSupportRequiredError` when it marks an extension `required`
 * and the client does not declare support (§3.3.4). Marking this one required
 * would therefore refuse every v1.0 client that has never heard of Inflect —
 * which is every v1.0 client. The extension is additive information, so it
 * says so.
 *
 * ## Two signatures: ours inside the extension, and the spec's JWS
 *
 * Inflect's Ed25519 signature stays in the extension's params, made by the
 * same `signedBytes()` as every other variant. Since #6124 (owner decision
 * 2026-12-06) the card ALSO carries the spec's own `signatures`: a JWS, alg
 * EdDSA, `kid` the key's fingerprint, over the RFC 8785 form of the card
 * without `signatures`, made with the same workspace key. A stock client
 * verifies that; an Inflect-aware one verifies both. The two cannot disagree
 * about the key: the signing function makes both, with the key the card names
 * as CURRENT, and refuses any other.
 */
/** The Inflect extension's params BEFORE signing. */
export interface InflectV1ExtensionParams {
    readonly format: typeof INFLECT_AGENT_CARD_VERSION;
    readonly identity: string;
    readonly receipt: A2aReceiptVersion;
    readonly signingKeys: readonly InflectCardKey[];
}

/** The same params once signed. The signature lives HERE, not at the top level. */
export interface InflectV1ExtensionParamsSigned extends InflectV1ExtensionParams {
    readonly signature: InflectCardSignature['x-inflect-signature'];
}

/**
 * The v1.0 card, parameterised on whether its extension carries a signature.
 *
 * Generic rather than an intersection: spreading a signed signature into an
 * unsigned tuple type does not widen it, so the two states are two
 * instantiations of one shape instead of one shape plus a patch.
 */
export type InflectV1CardOver<P> = {
    readonly name: string;
    readonly description: string;
    readonly version: string;
    readonly supportedInterfaces: readonly InflectV1AgentInterface[];
    readonly capabilities: {
        readonly streaming: true;
        readonly pushNotifications: false;
        readonly extensions: readonly [
            {
                readonly uri: typeof INFLECT_V1_CARD_EXTENSION_URI;
                readonly description: string;
                readonly required: false;
                readonly params: P;
            },
        ];
    };
    readonly defaultInputModes: readonly string[];
    readonly defaultOutputModes: readonly string[];
    readonly skills: readonly A2aPublicSkill[];
    readonly securitySchemes: UnsignedInflectHostConsumerCard['securitySchemes'];
    readonly securityRequirements: readonly [{ readonly hostConsumerOAuth2: readonly [] }];
};

export type UnsignedInflectV1Card = InflectV1CardOver<InflectV1ExtensionParams>;
export type InflectV1Card = InflectV1CardOver<InflectV1ExtensionParamsSigned> & {
    readonly signatures: readonly A2aCardJws[];
};

/**
 * Build the v1.0 card.
 *
 * `supportedInterfaces` lists BOTH JSON-RPC versions at the same URL, because
 * they are the same endpoint: the version is chosen per request by the
 * `A2A-Version` header, not by the address. The HTTP+JSON interface (#6124) is
 * v1.0 only and has its own URL. A v1.0 client reading this learns it may speak
 * either, which is the whole point of the field.
 */
export function buildInflectV1Card(
    input: InflectAgentCardInput & {
        readonly skills: readonly A2aPublicSkill[];
        /**
         * Whether this deployment runs the gRPC listener (#6124,
         * `A2A_GRPC_INTERFACE`). A card names only an interface something
         * answers at; the gRPC service is reached at the ORIGIN, where the
         * proxy routes `/lf.a2a.v1.A2AService/*` to it, and the workspace is
         * the request's `tenant`.
         */
        readonly grpc?: boolean;
    },
): UnsignedInflectV1Card {
    const host = buildInflectHostConsumerCard(input);
    const endpoint = `${input.origin}${inflectA2aEndpointPath(input.tenantSlug)}`;
    return {
        name: host.name,
        description: host.description,
        version: host.version,
        supportedInterfaces: [
            { url: endpoint, protocolBinding: 'JSONRPC', protocolVersion: '0.3.0', tenant: input.tenantSlug },
            { url: endpoint, protocolBinding: 'JSONRPC', protocolVersion: '1.0.1', tenant: input.tenantSlug },
            // The REST binding (#6124): v1.0 only, at its own URL, because its
            // paths are resources under that URL rather than one endpoint.
            {
                url: `${input.origin}${inflectA2aRestPath(input.tenantSlug)}`,
                protocolBinding: 'HTTP+JSON',
                protocolVersion: '1.0.1',
                tenant: input.tenantSlug,
            },
            ...(input.grpc
                ? [{ url: input.origin, protocolBinding: 'GRPC' as const, protocolVersion: '1.0.1', tenant: input.tenantSlug }]
                : []),
        ],
        capabilities: {
            streaming: true,
            pushNotifications: false,
            extensions: [
                {
                    uri: INFLECT_V1_CARD_EXTENSION_URI,
                    description:
                        "Inflect's A2A identity, receipt format and signing keys. Additive: a client that "
                        + 'does not understand it can ignore it and still call every interface above.',
                    required: false,
                    params: host['x-inflect'],
                },
            ],
        },
        defaultInputModes: host.defaultInputModes,
        defaultOutputModes: host.defaultOutputModes,
        skills: host.skills,
        securitySchemes: host.securitySchemes,
        securityRequirements: [{ hostConsumerOAuth2: [] }],
    };
}

/**
 * Sign a v1.0 card.
 *
 * ONE CRYPTO PATH, two placements. The bytes signed are `signedBytes()` over
 * the canonical card without its signature — the same function, the same
 * domain separator and the same key rule as every other variant. What differs
 * is only WHERE the result is written: v0.3 carries it as the top-level
 * `x-inflect-signature`, and v1.0 cannot, because protobuf JSON rejects
 * unknown top-level fields. So it goes in the extension's params, beside the
 * keys it was made with.
 *
 * Separate from `signInflectAgentCard` rather than a branch inside it: that
 * function reads `card['x-inflect']` to check the key it was handed is the one
 * the card names as CURRENT, and the v1.0 card keeps those keys somewhere
 * else. A branch would have made that check conditional, which is the half of
 * it that must never be skipped.
 */
export async function signInflectV1Card(card: UnsignedInflectV1Card, key: A2aCardSigner): Promise<InflectV1Card> {
    const current = card.capabilities.extensions[0].params.signingKeys.find((k) => k.status === 'CURRENT');
    assertSignsAsCurrent(current, key);
    const suite = a2aSigningSuiteOf(key);
    const value = await cardSignatureHex(signedBytes(card as unknown as Record<string, unknown>), key);
    const ext = card.capabilities.extensions[0];
    const signed: InflectV1CardOver<InflectV1ExtensionParamsSigned> = {
        ...card,
        capabilities: {
            ...card.capabilities,
            extensions: [
                {
                    ...ext,
                    params: {
                        ...ext.params,
                        signature: { alg: CARD_SIGNATURE_ALG[suite], keyFingerprint: key.fingerprint, value },
                    },
                },
            ],
        },
    };
    return { ...signed, signatures: await cardJwsList(signed as unknown as Record<string, unknown>, current, key) };
}

/**
 * `x-inflect-signature.value` over `message`: Ed25519 alone, or Ed25519 then
 * ML-DSA-65 (the suite's order) for a hybrid key. The Ed25519 half is
 * deterministic; the ML-DSA half comes from the key's stable signer. The
 * result is checked against the key's public halves before it is used.
 */
async function cardSignatureHex(message: Buffer, key: A2aCardSigner): Promise<string> {
    const ed = signWithSuite('ed25519', message, { ed25519: key.privateKey });
    if (!key.mlDsa) return ed.toString('hex');
    const ml = await key.mlDsa.sign(message);
    const hex = Buffer.concat([ed, ml]).toString('hex');
    const verification = a2aVerificationKeys({
        publicKey: publicHalfHexOf(key.privateKey),
        publicKeyMlDsa: key.mlDsa.publicKeyHex,
    });
    if (!verification || !verifyHexWithSuite('ed25519+ml-dsa-65', message, hex, verification.keys)) {
        throw new Error('A card signature did not verify under the key that made it');
    }
    return hex;
}

/** The raw Ed25519 public half of a private key, hex. */
function publicHalfHexOf(privateKey: KeyObject): string {
    const { x } = privateKey.export({ format: 'jwk' }) as { x?: string };
    if (typeof x !== 'string') throw new Error('An Inflect agent card is signed with an Ed25519 key');
    return Buffer.from(x, 'base64url').toString('hex');
}

/**
 * The one check both signers make before signing: the key handed in is the one
 * the card names as CURRENT, Ed25519 half AND ML-DSA half (#6091). A card that
 * named a half the signature did not use, or used a half the card did not name,
 * would be a card every verifier refuses.
 */
function assertSignsAsCurrent(current: InflectCardKey | undefined, key: A2aCardSigner): asserts current is InflectCardKey {
    if (!current || current.fingerprint !== key.fingerprint) {
        throw new Error('An Inflect agent card is signed only by the key it names as current');
    }
    if ((current.publicKeyMlDsa ?? null) !== (key.mlDsa?.publicKeyHex ?? null)) {
        throw new Error('An Inflect agent card names the ML-DSA-65 half of the key that signs it, and no other');
    }
}

/** Whether a retired key is still within the grace period at `now`. */
export function previousKeyInGrace(retiredAt: Date, now: Date): boolean {
    const age = now.getTime() - retiredAt.getTime();
    return age >= 0 && age < A2A_PREVIOUS_KEY_GRACE_MS;
}

/** The card before it is signed. The same input always gives the same card. */
export function buildInflectAgentCard(input: InflectAgentCardInput): UnsignedInflectAgentCard {
    const identity = inflectA2aIdentity(input.origin, input.tenantSlug);
    // A half is named only when the key holds one, so an Ed25519-only key's
    // card is byte for byte the card it was before #6091.
    const keys: InflectCardKey[] = [
        {
            publicKey: input.current.publicKeyHex,
            ...(input.current.publicKeyMlDsa ? { publicKeyMlDsa: input.current.publicKeyMlDsa } : {}),
            fingerprint: input.current.fingerprint,
            status: 'CURRENT',
        },
    ];
    if (input.previous && previousKeyInGrace(input.previous.retiredAt, input.now)) {
        keys.push({
            publicKey: input.previous.publicKeyHex,
            ...(input.previous.publicKeyMlDsa ? { publicKeyMlDsa: input.previous.publicKeyMlDsa } : {}),
            fingerprint: input.previous.fingerprint,
            status: 'PREVIOUS',
            validUntil: new Date(input.previous.retiredAt.getTime() + A2A_PREVIOUS_KEY_GRACE_MS).toISOString(),
        });
    }
    return {
        name: 'Inflect',
        description:
            'The A2A endpoint of one Inflect workspace. A task is accepted only from a peer this workspace has ' +
            'registered and pinned, presenting its own credential and signing every message.',
        url: `${input.origin}${inflectA2aEndpointPath(input.tenantSlug)}`,
        version: INFLECT_AGENT_CARD_VERSION,
        protocolVersion: '0.3.0',
        preferredTransport: 'JSONRPC',
        capabilities: { streaming: true, pushNotifications: true },
        supportsAuthenticatedExtendedCard: true,
        defaultInputModes: ['text/plain', 'application/json'],
        defaultOutputModes: ['application/json'],
        skills: [],
        securitySchemes: { peerCredential: { type: 'http', scheme: 'bearer' } },
        security: [{ peerCredential: [] }],
        'x-inflect': {
            format: INFLECT_AGENT_CARD_VERSION,
            identity,
            receipt: a2aReceiptVersionFor(
                a2aSuiteOf({ publicKey: input.current.publicKeyHex, publicKeyMlDsa: input.current.publicKeyMlDsa ?? null }),
            ),
            signingKeys: keys,
        },
    };
}

/**
 * The bytes Inflect's signature covers: the version, a newline, the canonical
 * card without either signature. `signatures` is left out because the JWS is
 * made over the card that already carries `x-inflect-signature`; including it
 * here would make each signature depend on the other.
 */
function signedBytes(card: Record<string, unknown>): Buffer {
    const unsigned = { ...card };
    delete unsigned[SIGNATURE_MEMBER];
    delete unsigned[JWS_MEMBER];
    return Buffer.from(`${INFLECT_AGENT_CARD_VERSION}\n${canonicalJson(unsigned)}`, 'utf8');
}

/**
 * RFC 8785 (JCS) for a card. `canonicalJson` sorts keys by UTF-16 code unit
 * and writes strings and numbers as ECMAScript's `JSON.stringify` does, which
 * is what JCS specifies; a card holds only strings, booleans, arrays and plain
 * objects, so the one place they could differ (`undefined`, which JCS has no
 * form for) never arises. `tests/unit/a2a-card-jws.test.ts` holds the
 * equivalence on the RFC's own examples.
 */
function cardJwsPayload(card: Record<string, unknown>): string {
    const body = { ...card };
    delete body[JWS_MEMBER];
    return canonicalJson(body);
}

const base64url = (b: Buffer): string => b.toString('base64url');

/** The JWS signing input: `BASE64URL(header) '.' BASE64URL(payload)` (RFC 7515 §5.1). */
function jwsSigningInput(protectedHeader: string, payload: string): Buffer {
    return Buffer.from(`${protectedHeader}.${base64url(Buffer.from(payload, 'utf8'))}`, 'ascii');
}

/**
 * The spec's JWS over a card that already carries Inflect's signature. The
 * header embeds the public key (`jwk`) so a stock client can check the bytes;
 * whether that key is the workspace's is decided where every Inflect key is,
 * by the person who pins the card.
 */
function cardJws(card: Record<string, unknown>, current: InflectCardKey, key: A2aCardSigner): A2aCardJws {
    const publicKey = ed25519PublicKeyFromMaterial(current.publicKey);
    if (!publicKey) throw new Error('An Inflect agent card names a current key that is not Ed25519');
    const { x } = publicKey.export({ format: 'jwk' }) as { x?: string };
    if (typeof x !== 'string') throw new Error('An Inflect agent card names a current key that is not Ed25519');
    const header: A2aCardJwsHeader = { alg: 'EdDSA', typ: 'JOSE', kid: key.fingerprint, jwk: { kty: 'OKP', crv: 'Ed25519', x } };
    const protectedHeader = base64url(Buffer.from(canonicalJson(header), 'utf8'));
    const hex = signHexWithSuite('ed25519', jwsSigningInput(protectedHeader, cardJwsPayload(card)), {
        ed25519: key.privateKey,
    });
    return { protected: protectedHeader, signature: base64url(Buffer.from(hex, 'hex')) };
}

/**
 * The ML-DSA-65 JWS over the same payload (#6091), for a hybrid key: same
 * `kid`, the half embedded as an `AKP` JWK. A verifier holding the hybrid key
 * requires this entry beside the EdDSA one (step 5, #6090).
 */
async function cardJwsMlDsa(
    card: Record<string, unknown>,
    key: A2aCardSigner,
    mlDsa: NonNullable<A2aCardSigner['mlDsa']>,
): Promise<A2aCardJws> {
    const header: A2aCardJwsHeader = {
        alg: 'ML-DSA-65',
        typ: 'JOSE',
        kid: key.fingerprint,
        jwk: { kty: 'AKP', alg: 'ML-DSA-65', pub: base64url(Buffer.from(mlDsa.publicKeyHex, 'hex')) },
    };
    const protectedHeader = base64url(Buffer.from(canonicalJson(header), 'utf8'));
    const input = jwsSigningInput(protectedHeader, cardJwsPayload(card));
    const signature = await mlDsa.sign(input);
    const verification = a2aVerificationKeys({ publicKey: publicHalfHexOf(key.privateKey), publicKeyMlDsa: mlDsa.publicKeyHex });
    if (!verification || !verifyWithSuite('ml-dsa-65', input, signature, verification.keys)) {
        throw new Error('A card JWS did not verify under the key that made it');
    }
    return { protected: protectedHeader, signature: base64url(signature) };
}

/** Every JWS a card carries: EdDSA, then ML-DSA-65 when the key holds that half. */
async function cardJwsList(card: Record<string, unknown>, current: InflectCardKey, key: A2aCardSigner): Promise<A2aCardJws[]> {
    const eddsa = cardJws(card, current, key);
    return key.mlDsa ? [eddsa, await cardJwsMlDsa(card, key, key.mlDsa)] : [eddsa];
}

/** The JWS `alg` of each half (RFC 8037; the ML-DSA JOSE draft's registered name). */
const JWS_ALG = { ed25519: 'EdDSA', 'ml-dsa-65': 'ML-DSA-65' } as const;
const JWS_SIGNATURE_BYTES = { ed25519: 64, 'ml-dsa-65': 3309 } as const;

/** `x-inflect-signature.alg` for each suite. */
const CARD_SIGNATURE_ALG: Readonly<Record<A2aSuite, InflectCardSignature['x-inflect-signature']['alg']>> = {
    ed25519: 'Ed25519',
    'ed25519+ml-dsa-65': 'Ed25519+ML-DSA-65',
};

/**
 * Whether a card's JWS verifies under the key the verifier trusts. For each
 * algorithm the key's suite requires, the entry whose `kid` is the key's
 * fingerprint and whose alg is that algorithm's must verify over the card's
 * RFC 8785 form without `signatures`: EdDSA alone for an Ed25519 key, EdDSA
 * AND ML-DSA-65 for a hybrid one (#6090). The key the header embeds is never
 * used, and an entry of an algorithm the key does not hold is ignored.
 */
export function verifyInflectCardJws(card: unknown, trustedKey: A2aTrustedKey): boolean {
    if (typeof card !== 'object' || card === null || Array.isArray(card)) return false;
    const record = card as Record<string, unknown>;
    const list = record[JWS_MEMBER];
    if (!Array.isArray(list)) return false;
    const verification = a2aVerificationKeys(trustedKey);
    if (!verification) return false;
    const fingerprint = harnessKeyFingerprint(halvesOf(trustedKey).publicKey);
    const payload = cardJwsPayload(record);
    const required = verification.suite === 'ed25519' ? (['ed25519'] as const) : (['ed25519', 'ml-dsa-65'] as const);
    for (const alg of required) {
        let verified = false;
        for (const entry of list as unknown[]) {
            if (typeof entry !== 'object' || entry === null) continue;
            const { protected: protectedHeader, signature } = entry as { protected?: unknown; signature?: unknown };
            if (typeof protectedHeader !== 'string' || typeof signature !== 'string') continue;
            let header: { alg?: unknown; kid?: unknown };
            try {
                header = JSON.parse(Buffer.from(protectedHeader, 'base64url').toString('utf8')) as typeof header;
            } catch {
                continue;
            }
            if (header?.alg !== JWS_ALG[alg] || header.kid !== fingerprint) continue;
            const raw = Buffer.from(signature, 'base64url');
            if (raw.length !== JWS_SIGNATURE_BYTES[alg]) return false;
            const key = verification.keys[alg];
            if (!key) return false;
            if (!verifyWithSuite(alg, jwsSigningInput(protectedHeader, payload), raw, { [alg]: key })) return false;
            verified = true;
            break;
        }
        if (!verified) return false;
    }
    return true;
}

/**
 * THE HOST-CONSUMER VARIANT. Same input as the peer card plus the skills to
 * advertise, which the caller reads from the workflow registry — this module
 * stays pure.
 *
 * `skills` is sorted by `id` here, not taken in the caller's order. The card is
 * signed over its canonical form, so a peer's pin holds only while the bytes
 * are stable; registry insertion order is not a contract, and sorting makes the
 * document independent of it.
 */
export function buildInflectHostConsumerCard(
    input: InflectAgentCardInput & { readonly skills: readonly A2aPublicSkill[] },
): UnsignedInflectHostConsumerCard {
    const peer = buildInflectAgentCard(input);
    const skills = [...input.skills].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return {
        ...peer,
        description:
            'The A2A endpoint of one Inflect workspace, for a host application that calls it as a ' +
            'client. Authenticate with the OAuth2 client credentials the workspace issued, then ' +
            'send a task naming one of the skills below. Which skills a given client may invoke is ' +
            'set by the workspace, so a skill listed here can still be refused.',
        capabilities: { streaming: true, pushNotifications: false },
        supportsAuthenticatedExtendedCard: false,
        skills,
        securitySchemes: {
            hostConsumerOAuth2: {
                type: 'oauth2',
                flows: {
                    clientCredentials: {
                        tokenUrl: `${input.origin}${inflectA2aTokenPath(input.tenantSlug)}`,
                        scopes: {},
                    },
                },
            },
        },
        security: [{ hostConsumerOAuth2: [] }],
    };
}

/**
 * Sign with the key in force. `key.fingerprint` must be the CURRENT key the
 * card names.
 *
 * Generic over the variant so there is ONE signing path: the bytes signed are
 * the canonical form of every member but the signature, whichever variant it
 * is, and a new variant cannot quietly get a different signing rule.
 */
export async function signInflectAgentCard<T extends UnsignedInflectCardVariant>(
    card: T,
    key: A2aCardSigner,
): Promise<T & InflectCardSignature> {
    const current = card['x-inflect'].signingKeys.find((k) => k.status === 'CURRENT');
    assertSignsAsCurrent(current, key);
    // The suite is the key's (#6091): a key holding an ML-DSA half signs with
    // both, because every verifier holding that half requires both.
    const suite = a2aSigningSuiteOf(key);
    const value = await cardSignatureHex(signedBytes(card as unknown as Record<string, unknown>), key);
    // The computed member name defeats inference, so the shape is asserted
    // rather than inferred. `InflectCardSignature` is what makes it true.
    const signed: Record<string, unknown> = {
        ...card,
        [SIGNATURE_MEMBER]: { alg: CARD_SIGNATURE_ALG[suite], keyFingerprint: key.fingerprint, value },
    };
    return { ...signed, [JWS_MEMBER]: await cardJwsList(signed, current, key) } as unknown as T & InflectCardSignature;
}

export type InflectCardVerdict =
    | { readonly ok: true }
    | {
          readonly ok: false;
          readonly reason: 'MALFORMED' | 'UNEXPECTED_MEMBER' | 'KEY_INVALID' | 'KEY_NOT_NAMED' | 'SIGNATURE_INVALID';
      };

/** A key entry's ML-DSA half: absent, a well-formed half, or `undefined` for a malformed one. */
function entryMlDsaHalf(entry: Record<string, unknown>): string | null | undefined {
    const half = entry.publicKeyMlDsa;
    if (half === undefined) return null;
    return typeof half === 'string' && half.length === 3904 && /^[0-9a-f]+$/.test(half) ? half : undefined;
}

/**
 * Verify a card against the key the verifier trusts for that tenant. The key
 * must be the card's CURRENT key, and must hash to the fingerprint the
 * signature names, so a card cannot vouch for itself with a key it chose.
 *
 * THE SUITE (#6090) is the trusted key's, and the CURRENT entry must name the
 * same ML-DSA half the trusted key holds (or none when it holds none): a
 * hybrid key's card is accepted only when signed with both halves, under
 * `Ed25519+ML-DSA-65` and, when it carries a JWS, an `ML-DSA-65` entry too.
 */
export function verifyInflectAgentCard(card: unknown, trustedKey: A2aTrustedKey): InflectCardVerdict {
    if (typeof card !== 'object' || card === null || Array.isArray(card)) return { ok: false, reason: 'MALFORMED' };
    const record = card as Record<string, unknown>;
    if (Object.keys(record).some((k) => !(CARD_MEMBERS as readonly string[]).includes(k))) {
        return { ok: false, reason: 'UNEXPECTED_MEMBER' };
    }
    const sig = record[SIGNATURE_MEMBER] as { alg?: unknown; keyFingerprint?: unknown; value?: unknown } | undefined;
    const inflect = record['x-inflect'] as { signingKeys?: unknown } | undefined;
    if (
        !sig ||
        typeof sig.alg !== 'string' ||
        typeof sig.keyFingerprint !== 'string' ||
        typeof sig.value !== 'string' ||
        !inflect ||
        !Array.isArray(inflect.signingKeys)
    ) {
        return { ok: false, reason: 'MALFORMED' };
    }
    const trusted = halvesOf(trustedKey);
    const verification = a2aVerificationKeys(trusted);
    if (!verification) return { ok: false, reason: 'KEY_INVALID' };
    const fingerprint = harnessKeyFingerprint(trusted.publicKey);
    const current = (inflect.signingKeys as Array<Record<string, unknown>>).find((k) => k?.status === 'CURRENT');
    if (!current || current.fingerprint !== fingerprint || sig.keyFingerprint !== fingerprint) {
        return { ok: false, reason: 'KEY_NOT_NAMED' };
    }
    const half = entryMlDsaHalf(current);
    if (half === undefined) return { ok: false, reason: 'MALFORMED' };
    if (half !== trusted.publicKeyMlDsa) return { ok: false, reason: 'KEY_NOT_NAMED' };
    if (sig.alg !== CARD_SIGNATURE_ALG[verification.suite]) return { ok: false, reason: 'SIGNATURE_INVALID' };
    if (!verifyHexWithSuite(verification.suite, signedBytes(record), sig.value, verification.keys)) {
        return { ok: false, reason: 'SIGNATURE_INVALID' };
    }
    // A card from a deployment that predates #6124 carries no JWS and is
    // judged on Inflect's signature alone; a JWS that IS there must verify,
    // or a card could carry a stock-client signature over other bytes.
    if (record[JWS_MEMBER] !== undefined && !verifyInflectCardJws(record, trusted)) {
        return { ok: false, reason: 'SIGNATURE_INVALID' };
    }
    return { ok: true };
}

/**
 * The signing key an Inflect peer's card names as CURRENT, or `null` (#3752,
 * owner decision 2026-11-11: register a peer from its card, not a pasted key).
 *
 * The key is accepted only when the card verifies under it, so a card that
 * names a key it was not signed with names nothing. That does not make the key
 * trusted: what makes it the peer's key is the person who reads the card and
 * approves it, and the pin covers the key with the rest of the card. A card
 * with no Inflect signing block (another implementation's) returns `null`, and
 * the operator pastes the key the peer gave them instead.
 */
export function cardSigningKey(card: unknown): (A2aKeyHalves & { readonly fingerprint: string }) | null {
    if (typeof card !== 'object' || card === null || Array.isArray(card)) return null;
    const inflect = (card as Record<string, unknown>)['x-inflect'] as { signingKeys?: unknown } | undefined;
    if (!inflect || !Array.isArray(inflect.signingKeys)) return null;
    const current = (inflect.signingKeys as Array<Record<string, unknown>>).find((k) => k?.status === 'CURRENT');
    if (!current || typeof current.publicKey !== 'string') return null;
    const half = entryMlDsaHalf(current);
    if (half === undefined) return null;
    const halves: A2aKeyHalves = { publicKey: current.publicKey, publicKeyMlDsa: half };
    if (!verifyInflectAgentCard(card, halves).ok) return null;
    const fingerprint = harnessKeyFingerprint(current.publicKey);
    return fingerprint ? { ...halves, fingerprint } : null;
}

/**
 * The deployment's public https origin, normalised, or `null` when `configured`
 * is not one. No request-derived fallback: the identity is signed, so it must
 * be the address peers reach, never a proxy's bind address.
 */
export function a2aOriginFrom(configured: string | undefined | null): string | null {
    const value = configured?.trim();
    if (!value) return null;
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        return null;
    }
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return null;
    if (url.pathname !== '/' && url.pathname !== '') return null;
    return url.origin;
}

/** What a pinned peer's extended card adds about that peer alone (#6124). */
export interface InflectPeerOwnView {
    /** The workflows its credential admits, each as the skill a caller names. */
    readonly skills: readonly A2aPublicSkill[];
    readonly inboundMessagesPerHour: number;
    /** The push URL on file for it; `null` when none is saved, and the peer gets no push. */
    readonly pushUrl: string | null;
}

export type InflectExtendedPeerCard = Omit<UnsignedInflectAgentCard, 'skills'> & {
    readonly skills: readonly A2aPublicSkill[];
    readonly 'x-inflect-peer': {
        readonly inboundMessagesPerHour: number;
        readonly pushUrl: string | null;
    };
};

/**
 * THE EXTENDED CARD a pinned peer reads with `agent/getAuthenticatedExtendedCard`
 * (#6124, owner decision 2026-12-06): the public peer card, plus that peer's
 * OWN view and nothing about any other peer or agent: the workflows its
 * credential admits, its inbound quota and the push URL on file for it.
 *
 * Unsigned on purpose: it is an ANSWER, and the RESULT receipt over its exact
 * bytes is what a peer verifies. The public card's `x-inflect-signature` covers
 * the public card only, and the pin is on that; this document is never pinned.
 * Skills are sorted by id, so the bytes do not depend on credential order.
 */
export function buildInflectExtendedPeerCard(
    input: InflectAgentCardInput & { readonly view: InflectPeerOwnView },
): InflectExtendedPeerCard {
    const base = buildInflectAgentCard(input);
    const skills = [...input.view.skills].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return {
        ...base,
        skills,
        'x-inflect-peer': {
            inboundMessagesPerHour: input.view.inboundMessagesPerHour,
            pushUrl: input.view.pushUrl,
        },
    };
}
