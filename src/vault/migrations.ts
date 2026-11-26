import { SCHEMA, type Header } from './schema';

export type Migration = (h: Header) => Header;
/** MIGRATIONS[n] upgrades a header from schema n to n + 1. */
export const MIGRATIONS: Record<number, Migration> = {};

export function migrate(h: Header, table = MIGRATIONS, target = SCHEMA): Header {
  if (h.format !== 'localvault' || !Number.isInteger(h.schema)) throw new Error('Not a LocalVault vault');
  if (h.schema > target) throw new Error('This vault was made by a newer version of LocalVault');
  let cur = h;
  while (cur.schema < target) {
    const m = table[cur.schema];
    if (!m) throw new Error(`No migration from schema ${cur.schema}`);
    cur = { ...m(structuredClone(cur)), schema: cur.schema + 1 };
  }
  return cur;
}
