import { checksum, openKey, vault } from './crypto';
import type { Transport } from './engine';
export type Member = {
  id: string;
  label: string;
  seen: string;
  trusted: boolean;
  challenge: string | null;
  expiresAt: string | null;
};
export type Catalog = {
  member: string;
  devices: Member[];
  backups: Array<{ id: string; createdAt: string; cursor: number }>;
};
export const pairCipher = async (secret: string, owner: string, spaceId: string) =>
  vault(await openKey(secret), owner, 'pair/' + spaceId);
export const exchange = async (
  send: Transport,
  owner: string,
  spaceId: string,
  secret: string,
  action: 'request' | 'claim',
) => {
  const challenge = await checksum(secret);
  const response = (await send({ action, spaceId, challenge })) as { transfer?: string };
  if (action === 'request') return;
  if (!response.transfer) throw Error('changed');
  const code = await (await pairCipher(secret, owner, spaceId)).open(response.transfer);
  if (typeof code !== 'string') throw Error('invalid');
  return code;
};
