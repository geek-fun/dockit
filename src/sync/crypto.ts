const encoder = new TextEncoder();
const encode = (bytes: Uint8Array): string => {
  let text = '';
  for (let index = 0; index < bytes.length; index += 4096)
    text += String.fromCharCode(...bytes.subarray(index, index + 4096));
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const decode = (value: string): Uint8Array<ArrayBuffer> => {
  const bytes = Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), s =>
    s.charCodeAt(0),
  );
  if (encode(bytes) !== value) throw Error('invalid');
  return bytes;
};
export const checksum = async (text: string) =>
  encode(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(text))));
export const recoveryCode = () => encode(crypto.getRandomValues(new Uint8Array(32)));

export const openKey = async (code: string): Promise<CryptoKey> => {
  if (!/^[a-zA-Z0-9_-]{43}$/.test(code)) throw Error('invalid');
  return crypto.subtle.importKey('raw', decode(code), 'AES-GCM', false, ['encrypt', 'decrypt']);
};

export type Header = {
  objectId: string;
  operationId: string;
  baseVersion: number;
  deleted: boolean;
  temporary?: boolean;
};
export const vault = (key: CryptoKey, owner: string, space: string) => {
  const params = (iv: Uint8Array<ArrayBuffer>, header?: Header) => ({
    name: 'AES-GCM',
    iv,
    additionalData: encoder.encode(
      JSON.stringify([
        'dockit',
        1,
        owner,
        space,
        ...(header
          ? [
              header.objectId,
              header.operationId,
              header.baseVersion,
              header.deleted,
              ...(header.temporary ? ['expiring'] : []),
            ]
          : ['check']),
      ]),
    ),
  });
  return {
    async seal(value: unknown, header?: Header) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const bytes = encoder.encode(JSON.stringify(value));
      if (bytes.length > 61412) throw Error('large');
      const ciphertext = await crypto.subtle.encrypt(params(iv, header), key, bytes);
      const packed = new Uint8Array(12 + ciphertext.byteLength);
      packed.set(iv);
      packed.set(new Uint8Array(ciphertext), 12);
      return encode(packed);
    },
    async open(box: string, header?: Header): Promise<unknown> {
      const bytes = decode(box);
      const raw = await crypto.subtle.decrypt(
        params(bytes.slice(0, 12), header),
        key,
        bytes.slice(12),
      );
      return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
    },
  };
};
