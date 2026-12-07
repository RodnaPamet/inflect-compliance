/**
 * POST-QUANTUM STEP 6 (#6091): the product's own A2A signers sign hybrid once
 * the workspace key holds an ML-DSA-65 half, and what they sign is what the
 * step-5 readers (#6090) accept. An Ed25519-only key signs exactly as before.
 */
import { randomUUID } from 'node:crypto';

import {
    buildInflectAgentCard,
    buildInflectHostConsumerCard,
    buildInflectV1Card,
    cardSigningKey,
    signInflectAgentCard,
    signInflectV1Card,
    verifyInflectAgentCard,
    verifyInflectCardJws,
    type A2aCardSigner,
} from '@/lib/agentic/a2a/own-card';
import {
    A2A_RECEIPT_VERSION,
    A2A_RECEIPT_VERSION_V2,
    a2aBodyDigest,
    encodeA2aReceiptHeader,
    receiptSigningFor,
    signA2aReceipt,
    verifyA2aReceiptHeader,
} from '@/lib/agentic/a2a/receipt';
import {
    PEER_INVITATION_ACCEPT_VERSION,
    PEER_INVITATION_ACCEPT_VERSION_V2,
    peerInvitationAcceptVersionFor,
    signPeerInvitationAcceptance,
    verifyPeerInvitationAcceptance,
} from '@/lib/agentic/a2a/invitation';
import { a2aSigningKeyFromSeed } from '@/lib/agentic/a2a/signing-key';
import { hashAgentCard, type AgentCard } from '@/lib/agentic/peer-agent-card';
import { memoCardSigner, newHybridKey } from '../../helpers/a2a-hybrid';

const hybrid = newHybridKey('4'.repeat(64), '5'.repeat(64));
const edOnly = a2aSigningKeyFromSeed('6'.repeat(64))!;
const NOW = new Date('2026-12-07T12:00:00Z');
const SKILLS = [{ id: 'sap-transaction-review', name: 'Review', description: 'Reviews.', tags: ['sap'] }];

const input = (current: { publicKeyHex: string; fingerprint: string; publicKeyMlDsa?: string | null }) => ({
    origin: 'https://app.inflect.test',
    tenantSlug: 'acme',
    current,
    previous: null,
    now: NOW,
});
const hybridCurrent = {
    publicKeyHex: hybrid.ed.publicKeyHex,
    fingerprint: hybrid.ed.fingerprint,
    publicKeyMlDsa: hybrid.ml.publicKeyHex,
};
const wire = (v: unknown) => JSON.parse(JSON.stringify(v)) as Record<string, unknown>;

describe('a hybrid key signs its card with both halves', () => {
    it('the peer and host cards verify under both halves, name the half, and carry both JWS', async () => {
        const signer = memoCardSigner(hybrid);
        for (const unsigned of [
            buildInflectAgentCard(input(hybridCurrent)),
            buildInflectHostConsumerCard({ ...input(hybridCurrent), skills: SKILLS }),
        ]) {
            const card = wire(await signInflectAgentCard(unsigned, signer));
            expect(verifyInflectAgentCard(card, hybrid.halves)).toEqual({ ok: true });
            // An Ed25519-only verifier of the same key refuses it: it cannot check the half.
            expect(verifyInflectAgentCard(card, hybrid.halves.publicKey).ok).toBe(false);
            expect(cardSigningKey(card)).toEqual({ ...hybrid.halves, fingerprint: hybrid.ed.fingerprint });
            expect((card['x-inflect-signature'] as { alg: string }).alg).toBe('Ed25519+ML-DSA-65');
            expect((card['x-inflect'] as { receipt: string }).receipt).toBe(A2A_RECEIPT_VERSION_V2);
            const algs = (card.signatures as Array<{ protected: string }>).map(
                (s) => (JSON.parse(Buffer.from(s.protected, 'base64url').toString('utf8')) as { alg: string }).alg,
            );
            expect(algs).toEqual(['EdDSA', 'ML-DSA-65']);
        }
    });

    it('the v1.0 card carries both JWS, and they verify under both halves', async () => {
        const card = wire(await signInflectV1Card(buildInflectV1Card({ ...input(hybridCurrent), skills: SKILLS }), memoCardSigner(hybrid)));
        expect(verifyInflectCardJws(card, hybrid.halves)).toBe(true);
        const params = ((card.capabilities as { extensions: Array<{ params: Record<string, unknown> }> }).extensions[0]).params;
        expect((params.signature as { alg: string }).alg).toBe('Ed25519+ML-DSA-65');
        expect(params.receipt).toBe(A2A_RECEIPT_VERSION_V2);
    });

    it('is the same bytes on every signing through one store, so a peer\'s pin holds', async () => {
        const signer = memoCardSigner(hybrid);
        const unsigned = buildInflectAgentCard(input(hybridCurrent));
        const a = wire(await signInflectAgentCard(unsigned, signer));
        const b = wire(await signInflectAgentCard(unsigned, signer));
        expect(JSON.stringify(b)).toBe(JSON.stringify(a));
        expect(hashAgentCard(b as unknown as AgentCard).cardHash).toBe(hashAgentCard(a as unknown as AgentCard).cardHash);
        // Two messages per card (the x-inflect signature and the ML-DSA JWS), signed once each.
        expect(signer.signs()).toBe(2);
    });

    it('a card signed with a fresh ML-DSA signature each time would NOT hold a pin (why the store exists)', async () => {
        const unsigned = buildInflectAgentCard(input(hybridCurrent));
        const a = wire(await signInflectAgentCard(unsigned, memoCardSigner(hybrid)));
        const b = wire(await signInflectAgentCard(unsigned, memoCardSigner(hybrid)));
        expect(hashAgentCard(b as unknown as AgentCard).cardHash).not.toBe(hashAgentCard(a as unknown as AgentCard).cardHash);
    });

    it('refuses to sign with a half the card does not name, and a card naming a half the signer lacks', async () => {
        const withoutHalf = buildInflectAgentCard(input({ publicKeyHex: hybrid.ed.publicKeyHex, fingerprint: hybrid.ed.fingerprint }));
        await expect(signInflectAgentCard(withoutHalf, memoCardSigner(hybrid))).rejects.toThrow(/ML-DSA-65 half/);
        const edSigner: A2aCardSigner = { privateKey: hybrid.ed.privateKey, fingerprint: hybrid.ed.fingerprint, mlDsa: null };
        await expect(signInflectAgentCard(buildInflectAgentCard(input(hybridCurrent)), edSigner)).rejects.toThrow(/ML-DSA-65 half/);
    });

    it('refuses a stored signature that does not verify, rather than serve a card no peer accepts', async () => {
        const bad: A2aCardSigner = {
            privateKey: hybrid.ed.privateKey,
            fingerprint: hybrid.ed.fingerprint,
            mlDsa: { publicKeyHex: hybrid.ml.publicKeyHex, sign: async () => Buffer.alloc(3309, 7) },
        };
        await expect(signInflectAgentCard(buildInflectAgentCard(input(hybridCurrent)), bad)).rejects.toThrow(/did not verify/);
    });
});

describe('an Ed25519-only key signs exactly as before', () => {
    it('one JWS, alg Ed25519, receipt version 1, no half on the card', async () => {
        const card = wire(
            await signInflectAgentCard(buildInflectAgentCard(input({ publicKeyHex: edOnly.publicKeyHex, fingerprint: edOnly.fingerprint })), edOnly),
        );
        expect(verifyInflectAgentCard(card, edOnly.publicKeyHex)).toEqual({ ok: true });
        expect((card['x-inflect-signature'] as { alg: string }).alg).toBe('Ed25519');
        expect((card['x-inflect'] as { receipt: string }).receipt).toBe(A2A_RECEIPT_VERSION);
        expect((card.signatures as unknown[]).length).toBe(1);
        expect(JSON.stringify(card)).not.toContain('publicKeyMlDsa');
    });
});

describe('receipts are signed in the version the key signs', () => {
    const BODY = '{"jsonrpc":"2.0"}';
    const statement = (v: typeof A2A_RECEIPT_VERSION | typeof A2A_RECEIPT_VERSION_V2) => ({
        v,
        kind: 'TASK' as const,
        messageId: randomUUID(),
        relatesTo: null,
        method: 'message/send' as const,
        sender: 'https://inflect.example/api/a2a/acme/agent-card.json',
        recipient: 'https://peer.example/card.json',
        issuedAt: new Date().toISOString(),
        bodyDigest: a2aBodyDigest(BODY),
    });
    const expectTask = {
        kind: 'TASK' as const,
        sender: 'https://inflect.example/api/a2a/acme/agent-card.json',
        recipient: 'https://peer.example/card.json',
        bodyDigest: a2aBodyDigest(BODY),
    };

    it('version 2 with both halves for a hybrid key, which its hybrid verifier accepts', () => {
        const signing = receiptSigningFor({ privateKey: hybrid.ed.privateKey, mlDsa: hybrid.ml });
        expect(signing.v).toBe(A2A_RECEIPT_VERSION_V2);
        expect(signing.signerPublicKeyMlDsa).toBe(hybrid.ml.publicKeyHex);
        const header = encodeA2aReceiptHeader(signA2aReceipt(statement(signing.v), signing.keys));
        expect(verifyA2aReceiptHeader(header, hybrid.halves, expectTask).ok).toBe(true);
    });

    it('version 1 with Ed25519 for a key without a half', () => {
        const signing = receiptSigningFor({ privateKey: edOnly.privateKey, mlDsa: null });
        expect(signing.v).toBe(A2A_RECEIPT_VERSION);
        expect(signing.signerPublicKeyMlDsa).toBeNull();
        const header = encodeA2aReceiptHeader(signA2aReceipt(statement(signing.v), signing.keys));
        expect(verifyA2aReceiptHeader(header, edOnly.publicKeyHex, expectTask).ok).toBe(true);
    });
});

describe('an invitation acceptance is signed in the version the key signs', () => {
    const body = (v: string) =>
        JSON.stringify({
            v,
            code: `iflinv_${'a'.repeat(43)}`,
            cardUrl: 'https://inflect.example/api/a2a/acme/agent-card.json',
            token: `iflp_${'b'.repeat(32)}`,
            issuedAt: new Date().toISOString(),
        });

    it('version 2, base64url hybrid, for a hybrid key; version 1 hex for an Ed25519 key', () => {
        const hybridSigner = { privateKey: hybrid.ed.privateKey, mlDsa: hybrid.ml };
        expect(peerInvitationAcceptVersionFor(hybridSigner)).toBe(PEER_INVITATION_ACCEPT_VERSION_V2);
        const v2 = body(PEER_INVITATION_ACCEPT_VERSION_V2);
        expect(verifyPeerInvitationAcceptance(v2, signPeerInvitationAcceptance(v2, hybridSigner), hybrid.halves)).toBe(true);

        const edSigner = { privateKey: edOnly.privateKey, mlDsa: null };
        const v1 = body(PEER_INVITATION_ACCEPT_VERSION);
        expect(verifyPeerInvitationAcceptance(v1, signPeerInvitationAcceptance(v1, edSigner), edOnly.publicKeyHex)).toBe(true);
    });

    it('refuses to sign a body whose version is not the key\'s', () => {
        expect(() =>
            signPeerInvitationAcceptance(body(PEER_INVITATION_ACCEPT_VERSION), { privateKey: hybrid.ed.privateKey, mlDsa: hybrid.ml }),
        ).toThrow(/version its key signs/);
    });
});
