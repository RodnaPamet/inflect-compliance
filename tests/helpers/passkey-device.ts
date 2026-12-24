/**
 * A passkey device in software: what a phone or a security key does, in the few
 * lines a test needs. It makes one ES256 key pair, answers
 * `navigator.credentials.create` and `.get` as JSON, and signs for real, so the
 * server's own WebAuthn library judges it. Every field a test may want to be
 * wrong is an argument.
 */
import { createHash, generateKeyPairSync, randomBytes, sign } from 'crypto';

const FLAG_USER_PRESENT = 0x01;
const FLAG_USER_VERIFIED = 0x04;
const FLAG_BACKUP_ELIGIBLE = 0x08;
const FLAG_BACKED_UP = 0x10;
const FLAG_ATTESTED = 0x40;

const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest();

/** The CBOR a passkey needs: small integers, short text, bytes under 64 KiB and maps. */
function cbor(value: number | string | Buffer | Map<number | string, unknown>): Buffer {
    const head = (major: number, n: number): Buffer => {
        if (n < 24) return Buffer.from([(major << 5) | n]);
        if (n < 0x100) return Buffer.from([(major << 5) | 24, n]);
        return Buffer.from([(major << 5) | 25, n >> 8, n & 0xff]);
    };
    if (typeof value === 'number') return value >= 0 ? head(0, value) : head(1, -1 - value);
    if (typeof value === 'string') return Buffer.concat([head(3, value.length), Buffer.from(value)]);
    if (Buffer.isBuffer(value)) return Buffer.concat([head(2, value.length), value]);
    return Buffer.concat([
        head(5, value.size),
        ...[...value].flatMap(([key, member]) => [cbor(key), cbor(member as Parameters<typeof cbor>[0])]),
    ]);
}

export interface Ceremony {
    challenge: string;
    origin: string;
    rpId: string;
    /** Whether the person unlocked the device with a finger, a face or a PIN. */
    userVerified?: boolean;
}

export class PasskeyDevice {
    readonly id = randomBytes(32).toString('base64url');
    private readonly keys = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    private uses = 0;

    constructor(private readonly backedUp = false) {}

    /** Answer `navigator.credentials.create`. */
    create({ challenge, origin, rpId, userVerified = true }: Ceremony) {
        const { x, y } = this.keys.publicKey.export({ format: 'jwk' });
        const publicKey = cbor(
            new Map<number, number | Buffer>([
                [1, 2], // EC2
                [3, -7], // ES256
                [-1, 1], // P-256
                [-2, Buffer.from(x!, 'base64url')],
                [-3, Buffer.from(y!, 'base64url')],
            ]),
        );
        const credentialId = Buffer.from(this.id, 'base64url');
        const idLength = Buffer.alloc(2);
        idLength.writeUInt16BE(credentialId.length);
        const authData = Buffer.concat([
            this.authenticatorData(rpId, userVerified, FLAG_ATTESTED),
            Buffer.alloc(16), // no model named
            idLength,
            credentialId,
            publicKey,
        ]);
        return {
            id: this.id,
            rawId: this.id,
            type: 'public-key' as const,
            response: {
                clientDataJSON: clientData('webauthn.create', challenge, origin).toString('base64url'),
                attestationObject: cbor(
                    new Map<string, unknown>([
                        ['fmt', 'none'],
                        ['attStmt', new Map()],
                        ['authData', authData],
                    ]),
                ).toString('base64url'),
                transports: ['internal'],
            },
        };
    }

    /** Answer `navigator.credentials.get`. */
    get({ challenge, origin, rpId, userVerified = true }: Ceremony) {
        this.uses += 1;
        const authData = this.authenticatorData(rpId, userVerified);
        const client = clientData('webauthn.get', challenge, origin);
        return {
            id: this.id,
            rawId: this.id,
            type: 'public-key' as const,
            response: {
                clientDataJSON: client.toString('base64url'),
                authenticatorData: authData.toString('base64url'),
                signature: sign('sha256', Buffer.concat([authData, sha256(client)]), this.keys.privateKey).toString(
                    'base64url',
                ),
            },
        };
    }

    private authenticatorData(rpId: string, userVerified: boolean, extra = 0): Buffer {
        const flags =
            FLAG_USER_PRESENT |
            (userVerified ? FLAG_USER_VERIFIED : 0) |
            (this.backedUp ? FLAG_BACKUP_ELIGIBLE | FLAG_BACKED_UP : 0) |
            extra;
        const counter = Buffer.alloc(4);
        counter.writeUInt32BE(this.uses);
        return Buffer.concat([sha256(rpId), Buffer.from([flags]), counter]);
    }
}

function clientData(type: string, challenge: string, origin: string): Buffer {
    return Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
}
