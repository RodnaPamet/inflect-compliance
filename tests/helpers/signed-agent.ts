/**
 * A visiting agent that signs with Cloudflare's reference library
 * (`web-bot-auth`, a devDependency), and the one place on the network where
 * its key directory can be read.
 */
import { sign } from 'web-bot-auth';
import { signerFromJWK } from 'web-bot-auth/crypto';

import { DIRECTORY_MEDIA_TYPE, DIRECTORY_PATH } from '@/lib/web-bot-auth/directory';
import { webBotAuthKeyFromSeed, type WebBotAuthKey } from '@/lib/web-bot-auth/key';

export const AGENT_ORIGIN = 'https://agent.example';
export const AGENT_DIRECTORY = `${AGENT_ORIGIN}${DIRECTORY_PATH}`;

const SEED = 'a1'.repeat(32);
const KEY = webBotAuthKeyFromSeed(SEED) as WebBotAuthKey;

/** The three headers of a request signed for `url`, valid for a minute from now. */
export async function agentHeaders(url: string, secondsFromNow = 0): Promise<Record<string, string>> {
    const agent = `"${AGENT_ORIGIN}"`;
    const created = Date.now() + secondsFromNow * 1000;
    const fields = await sign(new Request(url, { headers: { 'signature-agent': agent } }), {
        signer: await signerFromJWK({ ...KEY.publicJwk, d: Buffer.from(SEED, 'hex').toString('base64url') }),
        created: new Date(created),
        expires: new Date(created + 60_000),
    });
    return { 'signature-agent': agent, 'signature-input': fields.signatureInput, signature: fields.signature };
}

export async function agentDirectoryResponse(url: string): Promise<Response> {
    return url === AGENT_DIRECTORY
        ? new Response(JSON.stringify({ keys: [KEY.publicJwk] }), { headers: { 'content-type': DIRECTORY_MEDIA_TYPE } })
        : new Response('', { status: 404 });
}
