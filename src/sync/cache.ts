import type { Header } from './crypto';

export type Change = Header & { box: string };
export type Revision = Change & { cursor: number; createdAt: string };
export type Cache = {
  version: number;
  spaceId: string;
  keyCheck: string;
  cursor: number;
  lastSync: number;
  heads: Record<string, Revision>;
  baseline?: number;
  wrapped?: string;
  edits?: Record<string, string[]>;
  links?: Record<string, string>;
  pending: Change[];
  conflicts: Change[];
};
export interface Persistence {
  read(): Promise<Cache | undefined>;
  write(cache: Cache | undefined, prior?: Cache): Promise<void>;
}

// Commit the encrypted outbox, head revisions and checkpoint in one transaction.
// Refuse stale writes from a second web view or an earlier sign-in.
const open = () =>
  new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('dockit-sync-v1', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('accounts');
    request.onerror = () => reject(Error('storage'));
    request.onsuccess = () => resolve(request.result);
  });

export const purgeWorkspace = async (owner: string): Promise<void> => {
  if (typeof indexedDB === 'undefined') return;
  const db = await open();
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction('accounts', 'readwrite');
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(Error('storage'));
    tx.objectStore('accounts').delete(owner);
    db.close();
  });
};
export const storage = (owner: string): Persistence => {
  return {
    async read() {
      const db = await open();
      return new Promise<Cache | undefined>((resolve, reject) => {
        const read = db.transaction('accounts').objectStore('accounts').get(owner);
        read.onsuccess = () => resolve(read.result);
        read.onerror = () => reject(Error('storage'));
        db.close();
      });
    },
    async write(cache, prior) {
      const db = await open();
      return new Promise<void>((resolve, reject) => {
        const tx = db.transaction('accounts', 'readwrite');
        const store = tx.objectStore('accounts');
        const read = store.get(owner);
        tx.onabort = () => reject(Error('storage'));
        tx.oncomplete = () => resolve();
        read.onsuccess = () => {
          if (read.result?.version !== prior?.version || read.result?.spaceId !== prior?.spaceId) {
            tx.abort();
            return;
          }
          if (cache) store.put(cache, owner);
          else store.delete(owner);
        };
        db.close();
      });
    },
  };
};
