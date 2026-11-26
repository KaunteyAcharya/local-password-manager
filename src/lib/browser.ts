/** Firefox exposes promise-based APIs on `browser`, Chromium on `chrome`. */
export const api: typeof chrome = (globalThis as any).browser ?? chrome;
export const SITES = ['*://*/*'];

export async function ask<T = any>(t: string, data: Record<string, unknown> = {}): Promise<T> {
  const r = await api.runtime.sendMessage({ ...data, t });
  if (!r) throw new Error('The extension did not respond. Try again');
  if (r.error) throw new Error(r.error);
  return r.ok as T;
}
