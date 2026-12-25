import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import type { AuthenticationResponseJSON } from '@simplewebauthn/server';

/** A security key in software. Its signatures are real, only the touch is missing. */
export function softKey(name = 'fixture-credential') {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const { x, y } = publicKey.export({ format: 'jwk' });
  // A COSE EC2 ES256 key; no production CBOR implementation lives here.
  const cose = Buffer.concat([
    Buffer.from('a5010203262001215820', 'hex'), Buffer.from(x!, 'base64url'), Buffer.from('225820', 'hex'), Buffer.from(y!, 'base64url'),
  ]);
  const id = Buffer.from(name).toString('base64url');
  const assertion = (challenge: string, counter = 2, origin = 'https://example.com', rp = 'example.com', flags = 5): AuthenticationResponseJSON => {
    const client = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge, origin }));
    const count = Buffer.alloc(4);
    count.writeUInt32BE(counter);
    const auth = Buffer.concat([createHash('sha256').update(rp).digest(), Buffer.from([flags]), count]);
    const signature = sign('sha256', Buffer.concat([auth, createHash('sha256').update(client).digest()]), privateKey);
    return {
      id, rawId: id, type: 'public-key', clientExtensionResults: {},
      response: { clientDataJSON: client.toString('base64url'), authenticatorData: auth.toString('base64url'), signature: signature.toString('base64url') },
    };
  };
  return { id, cose, assertion };
}
