import { clear, createStore, del, get, keys, set } from 'idb-keyval';

export const MAX_CACHED_FILE_BYTES = 30 * 1024 * 1024;
export const MAX_TOTAL_CACHE_BYTES = 120 * 1024 * 1024;

export interface CachedDriveFile {
  fileId: string;
  blob: Blob;
  mimeType: string;
  fileName: string;
  size: number;
  cachedAt: number;
  lastAccessedAt: number;
  exportedAsPdf?: boolean;
}

const driveFileStore =
  typeof indexedDB !== 'undefined' ? createStore('studyos-drive-cache', 'files') : null;

export async function getCachedDriveFile(fileId: string): Promise<CachedDriveFile | null> {
  if (!driveFileStore || !fileId) return null;
  try {
    const entry = await get<CachedDriveFile>(fileId, driveFileStore);
    if (!entry || !(entry.blob instanceof Blob)) return null;
    const touched: CachedDriveFile = {
      ...entry,
      lastAccessedAt: Date.now(),
    };
    void set(fileId, touched, driveFileStore).catch(() => {});
    return touched;
  } catch {
    return null;
  }
}

export async function putCachedDriveFile(
  entry: Omit<CachedDriveFile, 'lastAccessedAt'> & { lastAccessedAt?: number },
): Promise<boolean> {
  if (!driveFileStore || !entry.fileId || !(entry.blob instanceof Blob)) return false;
  const byteSize = entry.size > 0 ? entry.size : entry.blob.size;
  if (byteSize <= 0 || byteSize > MAX_CACHED_FILE_BYTES) return false;

  try {
    const allKeys = await keys<string>(driveFileStore);
    const records: { key: string; size: number; lastAccessedAt: number }[] = [];
    let totalBytes = byteSize;

    for (const k of allKeys) {
      if (k === entry.fileId) continue;
      const existing = await get<CachedDriveFile>(k, driveFileStore);
      if (!existing) continue;
      const sz = existing.size || existing.blob?.size || 0;
      totalBytes += sz;
      records.push({
        key: String(k),
        size: sz,
        lastAccessedAt: existing.lastAccessedAt || existing.cachedAt || 0,
      });
    }

    if (totalBytes > MAX_TOTAL_CACHE_BYTES) {
      records.sort((a, b) => a.lastAccessedAt - b.lastAccessedAt);
      for (const rec of records) {
        if (totalBytes <= MAX_TOTAL_CACHE_BYTES) break;
        await del(rec.key, driveFileStore);
        totalBytes -= rec.size;
      }
    }

    const record: CachedDriveFile = {
      ...entry,
      size: byteSize,
      lastAccessedAt: entry.lastAccessedAt ?? Date.now(),
    };
    await set(entry.fileId, record, driveFileStore);
    return true;
  } catch {
    return false;
  }
}

export async function deleteCachedDriveFile(fileId: string): Promise<void> {
  if (!driveFileStore || !fileId) return;
  try {
    await del(fileId, driveFileStore);
  } catch {
    /* ignore cache deletion failure */
  }
}

export async function clearDriveFileCache(): Promise<void> {
  if (!driveFileStore) return;
  try {
    await clear(driveFileStore);
  } catch {
    /* ignore cache clear failure */
  }
}
