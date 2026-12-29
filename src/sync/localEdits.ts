import type { vault } from './crypto';
type Cipher = ReturnType<typeof vault>;
type Edits = Record<string, string[]>;

// Bound every part to the same local tab, order and total length. These rows have no wire format.
const header = (id: string, index: number, count: number) => ({
  objectId: id,
  operationId: 'local-edit/' + count,
  baseVersion: index,
  deleted: false,
});
export const sealEdits = async (texts: string[], cipher: Cipher): Promise<Edits> => {
  const entries = await Promise.all(
    texts.map(async text => {
      const id = crypto.randomUUID();
      const parts = text.match(/[\s\S]{1,10000}/gu) ?? [''];
      const boxes = await Promise.all(
        parts.map((part, index) => cipher.seal(part, header(id, index, parts.length))),
      );
      return [id, boxes] as const;
    }),
  );
  return Object.fromEntries(entries);
};
export const readEdits = async (edits: Edits | undefined, cipher: Cipher) =>
  Promise.all(
    Object.entries(edits ?? {}).map(async ([id, boxes]) => {
      const parts = await Promise.all(
        boxes.map((box, index) => cipher.open(box, header(id, index, boxes.length))),
      );
      if (!parts.length || parts.some(p => typeof p !== 'string')) throw Error('invalid');
      return { id, text: parts.join('') };
    }),
  );
export const rekeyEdits = async (edits: Edits | undefined, old: Cipher, next: Cipher) =>
  sealEdits(
    (await readEdits(edits, old)).map(e => e.text),
    next,
  );
