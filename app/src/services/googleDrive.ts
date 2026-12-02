import type { AppData, StudyMaterial } from '@/types';
import { classifyFileExtension, stripFileExtension } from './materialUtils';
import { parseJSON, serialize, validateAndMigrate } from './schema';
import { mergeAppData } from './syncMerge';

export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
export const STUDYOS_FOLDER_NAME = 'StudyOS Materials';
export const DRIVE_DATA_FILENAME = 'productivity-data.json';
const SESSION_KEY = 'pos:gdrive-session';
const EXPIRY_BUFFER_MS = 60_000;

export interface DriveSession {
  accessToken: string;
  expiresAt: number;
  email?: string;
  displayName?: string;
  photoUrl?: string;
  folderId?: string;
  dataFileId?: string;
}

export interface DriveUploadedFile {
  id: string;
  name: string;
  mimeType: string;
  size?: number;
  webViewLink?: string;
}

interface GoogleTokenResponse {
  access_token?: string;
  expires_in?: number;
  error?: string;
  error_description?: string;
}

interface GoogleTokenClient {
  requestAccessToken: (opts?: { prompt?: string }) => void;
}

interface WindowWithGoogle extends Window {
  google?: {
    accounts?: {
      oauth2?: {
        initTokenClient: (config: {
          client_id: string;
          scope: string;
          callback: (resp: GoogleTokenResponse) => void;
          error_callback?: (err: { type?: string; message?: string }) => void;
        }) => GoogleTokenClient;
        revoke?: (token: string, done?: () => void) => void;
      };
    };
  };
}

let scriptPromise: Promise<void> | null = null;

export function getGoogleClientId(): string {
  const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
  return env?.VITE_GOOGLE_CLIENT_ID?.trim() || '';
}

export function isGoogleDriveConfigured(): boolean {
  return Boolean(getGoogleClientId());
}

export function isDriveSessionValid(
  session: DriveSession | null | undefined,
  nowMs = Date.now(),
): session is DriveSession {
  if (!session || !session.accessToken) return false;
  return Number.isFinite(session.expiresAt) && session.expiresAt > nowMs + EXPIRY_BUFFER_MS;
}

export function getDriveSession(nowMs = Date.now()): DriveSession | null {
  if (typeof window === 'undefined' || typeof window.sessionStorage === 'undefined') {
    return null;
  }
  try {
    const raw = window.sessionStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<DriveSession>;
    if (
      typeof parsed.accessToken === 'string' &&
      typeof parsed.expiresAt === 'number' &&
      isDriveSessionValid(parsed as DriveSession, nowMs)
    ) {
      return parsed as DriveSession;
    }
    window.sessionStorage.removeItem(SESSION_KEY);
  } catch {
    /* ignore malformed session cache */
  }
  return null;
}

export interface DriveSyncSnapshot {
  session: DriveSession | null;
  syncStatus: 'idle' | 'syncing' | 'synced' | 'error';
  lastSyncedAt: string | null;
  error: string | null;
}

const driveListeners = new Set<() => void>();
let currentSnapshot: DriveSyncSnapshot = {
  session: getDriveSession(),
  syncStatus: 'idle',
  lastSyncedAt: null,
  error: null,
};
const SERVER_SNAPSHOT: DriveSyncSnapshot = {
  session: null,
  syncStatus: 'idle',
  lastSyncedAt: null,
  error: null,
};

function updateDriveSnapshot(patch: Partial<DriveSyncSnapshot>): void {
  currentSnapshot = { ...currentSnapshot, ...patch };
  for (const l of driveListeners) l();
}

export function subscribeDriveState(listener: () => void): () => void {
  driveListeners.add(listener);
  return () => driveListeners.delete(listener);
}

export function getDriveStateSnapshot(): DriveSyncSnapshot {
  return currentSnapshot;
}

export function getDriveServerSnapshot(): DriveSyncSnapshot {
  return SERVER_SNAPSHOT;
}

let driveSyncTimer: ReturnType<typeof setTimeout> | null = null;
let lastKnownRemoteModifiedTime: string | null = null;
let localDirtySinceSync = false;

export function resetDriveSyncState(): void {
  lastKnownRemoteModifiedTime = null;
  localDirtySinceSync = false;
  if (driveSyncTimer) {
    clearTimeout(driveSyncTimer);
    driveSyncTimer = null;
  }
}

export function markDriveLocalDirty(): void {
  localDirtySinceSync = true;
}

function saveDriveSession(session: DriveSession | null): void {
  const prevSession = currentSnapshot.session;
  const accountChanged = Boolean(
    prevSession &&
      session &&
      ((prevSession.email && session.email && prevSession.email !== session.email) ||
        (!prevSession.email && prevSession.accessToken !== session.accessToken)),
  );
  if (!session || accountChanged) {
    lastKnownRemoteModifiedTime = null;
    if (!session) {
      localDirtySinceSync = false;
    }
  }

  if (typeof window !== 'undefined' && typeof window.sessionStorage !== 'undefined') {
    try {
      if (!session) {
        window.sessionStorage.removeItem(SESSION_KEY);
      } else {
        window.sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
      }
    } catch {
      /* ignore storage quota errors */
    }
  }
  updateDriveSnapshot({
    session,
    syncStatus: session ? currentSnapshot.syncStatus : 'idle',
    error: session ? currentSnapshot.error : null,
  });
}

export function loadGoogleIdentityScript(): Promise<void> {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return Promise.reject(new Error('Google Identity Services requires a browser environment.'));
  }
  const win = window as WindowWithGoogle;
  if (win.google?.accounts?.oauth2) {
    return Promise.resolve();
  }
  if (scriptPromise) return scriptPromise;

  scriptPromise = new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      'script[src="https://accounts.google.com/gsi/client"]',
    );
    if (existing) {
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener(
        'error',
        () => {
          scriptPromise = null;
          reject(new Error('Failed to load Google Sign-In script.'));
        },
        { once: true },
      );
      return;
    }

    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.onload = () => {
      if ((window as WindowWithGoogle).google?.accounts?.oauth2) {
        resolve();
      } else {
        scriptPromise = null;
        reject(new Error('Google Identity Services did not initialize cleanly.'));
      }
    };
    script.onerror = () => {
      scriptPromise = null;
      reject(new Error('Failed to load Google Sign-In script. Check your internet connection.'));
    };
    document.head.appendChild(script);
  });

  return scriptPromise;
}

async function fetchDriveUser(
  token: string,
): Promise<{ email?: string; displayName?: string; photoUrl?: string }> {
  try {
    const res = await fetch(
      'https://www.googleapis.com/drive/v3/about?fields=user(displayName,emailAddress,photoLink)',
      { headers: { Authorization: `Bearer ${token}` } },
    );
    if (!res.ok) return {};
    const body = (await res.json()) as {
      user?: { displayName?: string; emailAddress?: string; photoLink?: string };
    };
    return {
      displayName: body.user?.displayName,
      email: body.user?.emailAddress,
      photoUrl: body.user?.photoLink,
    };
  } catch {
    return {};
  }
}

export async function connectGoogleDrive(opts?: {
  prompt?: '' | 'consent' | 'select_account';
}): Promise<DriveSession> {
  const clientId = getGoogleClientId();
  if (!clientId) {
    throw new Error(
      'Google Client ID is not configured (missing VITE_GOOGLE_CLIENT_ID).',
    );
  }

  await loadGoogleIdentityScript();
  const oauth2 = (window as WindowWithGoogle).google?.accounts?.oauth2;
  if (!oauth2) {
    throw new Error('Google OAuth client is unavailable.');
  }

  const tokenResp = await new Promise<GoogleTokenResponse>((resolve, reject) => {
    const client = oauth2.initTokenClient({
      client_id: clientId,
      scope: DRIVE_SCOPE,
      callback: (resp) => {
        if (resp.error || !resp.access_token) {
          reject(new Error(resp.error_description || resp.error || 'Google sign-in failed.'));
          return;
        }
        resolve(resp);
      },
      error_callback: (err) => {
        reject(new Error(err.message || err.type || 'Google sign-in window closed.'));
      },
    });
    client.requestAccessToken({ prompt: opts?.prompt ?? '' });
  });

  const accessToken = tokenResp.access_token!;
  const expiresInSec = typeof tokenResp.expires_in === 'number' ? tokenResp.expires_in : 3600;
  const userInfo = await fetchDriveUser(accessToken);
  const existing = getDriveSession();

  const session: DriveSession = {
    accessToken,
    expiresAt: Date.now() + expiresInSec * 1000,
    email: userInfo.email ?? existing?.email,
    displayName: userInfo.displayName ?? existing?.displayName,
    photoUrl: userInfo.photoUrl ?? existing?.photoUrl,
    folderId: existing?.folderId,
    dataFileId: existing?.dataFileId,
  };
  saveDriveSession(session);
  return session;
}

export function disconnectGoogleDrive(): void {
  const session = getDriveSession();
  const win = typeof window !== 'undefined' ? (window as WindowWithGoogle) : null;
  if (session?.accessToken && win?.google?.accounts?.oauth2?.revoke) {
    try {
      win.google.accounts.oauth2.revoke(session.accessToken);
    } catch {
      /* ignore revoke failure */
    }
  }
  saveDriveSession(null);
}

async function getValidDriveSession(): Promise<DriveSession> {
  const existing = getDriveSession();
  if (existing) return existing;
  return connectGoogleDrive();
}

export async function ensureStudyOSFolder(token: string): Promise<string> {
  const existing = getDriveSession();
  if (existing?.folderId && existing.accessToken === token) {
    return existing.folderId;
  }

  const q = encodeURIComponent(
    `name = '${STUDYOS_FOLDER_NAME}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`,
  );
  const listRes = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name)&orderBy=createdTime%20asc&pageSize=5`,
    { headers: { Authorization: `Bearer ${token}` } },
  );

  if (listRes.status === 401) {
    saveDriveSession(null);
    throw new Error('Google Drive session expired. Please reconnect and try again.');
  }

  if (listRes.ok) {
    const data = (await listRes.json()) as { files?: { id: string; name: string }[] };
    const found = data.files?.[0];
    if (found?.id) {
      if (existing && existing.accessToken === token) {
        saveDriveSession({ ...existing, folderId: found.id });
      }
      return found.id;
    }
  }

  const createRes = await fetch('https://www.googleapis.com/drive/v3/files?fields=id', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      name: STUDYOS_FOLDER_NAME,
      mimeType: 'application/vnd.google-apps.folder',
    }),
  });

  if (!createRes.ok) {
    throw new Error('Failed to create StudyOS Materials folder in Google Drive.');
  }

  const created = (await createRes.json()) as { id: string };
  if (existing && existing.accessToken === token) {
    saveDriveSession({ ...existing, folderId: created.id });
  }
  return created.id;
}

export function buildDriveMultipartRequest(
  metadata: Record<string, unknown>,
  file: Blob,
  boundary = `studyos_${Date.now().toString(36)}`,
): { body: Blob; contentType: string } {
  const delimiter = `--${boundary}\r\n`;
  const closeDelimiter = `\r\n--${boundary}--`;
  const metadataPart =
    delimiter +
    'Content-Type: application/json; charset=UTF-8\r\n\r\n' +
    JSON.stringify(metadata) +
    '\r\n';
  const fileHeader =
    delimiter +
    `Content-Type: ${file.type || 'application/octet-stream'}\r\n\r\n`;

  return {
    body: new Blob([metadataPart, fileHeader, file, closeDelimiter], {
      type: `multipart/related; boundary=${boundary}`,
    }),
    contentType: `multipart/related; boundary=${boundary}`,
  };
}

export async function uploadFileToDrive(
  file: File,
  opts?: { onProgress?: (pct: number) => void },
): Promise<DriveUploadedFile> {
  const session = await getValidDriveSession();
  const folderId = await ensureStudyOSFolder(session.accessToken);

  const metadata = {
    name: file.name,
    parents: [folderId],
  };
  const { body, contentType } = buildDriveMultipartRequest(metadata, file);

  const url =
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,mimeType,size,webViewLink';

  const result = await new Promise<DriveUploadedFile>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url, true);
    xhr.setRequestHeader('Authorization', `Bearer ${session.accessToken}`);
    xhr.setRequestHeader('Content-Type', contentType);

    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && opts?.onProgress) {
        const pct = Math.min(100, Math.round((ev.loaded / ev.total) * 100));
        opts.onProgress(pct);
      }
    };

    xhr.onload = () => {
      if (xhr.status === 401) {
        saveDriveSession(null);
        reject(new Error('Google Drive authorization expired. Please try uploading again.'));
        return;
      }
      if (xhr.status < 200 || xhr.status >= 300) {
        let errMsg = `Drive upload failed (${xhr.status})`;
        try {
          const parsed = JSON.parse(xhr.responseText) as { error?: { message?: string } };
          if (parsed?.error?.message) errMsg = parsed.error.message;
        } catch {
          /* ignore */
        }
        reject(new Error(errMsg));
        return;
      }

      try {
        const parsed = JSON.parse(xhr.responseText) as {
          id: string;
          name: string;
          mimeType?: string;
          size?: string | number;
          webViewLink?: string;
        };
        opts?.onProgress?.(100);
        resolve({
          id: parsed.id,
          name: parsed.name,
          mimeType: parsed.mimeType || file.type || 'application/octet-stream',
          size: parsed.size !== undefined ? Number(parsed.size) : file.size,
          webViewLink: parsed.webViewLink || `https://drive.google.com/file/d/${parsed.id}/view`,
        });
      } catch {
        reject(new Error('Invalid response received from Google Drive.'));
      }
    };

    xhr.onerror = () => {
      reject(new Error('Network error while uploading file to Google Drive.'));
    };

    xhr.send(body);
  });

  return result;
}

export async function downloadDriveFileBlob(fileId: string): Promise<Blob> {
  const session = await getValidDriveSession();
  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
    {
      headers: { Authorization: `Bearer ${session.accessToken}` },
    },
  );
  if (res.status === 401) {
    saveDriveSession(null);
    throw new Error('Google Drive authorization expired. Reconnect and try again.');
  }
  if (!res.ok) {
    throw new Error(`Unable to download file from Google Drive (${res.status}).`);
  }
  return res.blob();
}

export async function openDriveFile(
  file: { driveFileId: string; driveWebViewLink?: string; fileName?: string },
  mode: 'web' | 'download',
): Promise<boolean> {
  if (mode === 'web') {
    const viewUrl =
      file.driveWebViewLink || `https://drive.google.com/file/d/${file.driveFileId}/view`;
    window.open(viewUrl, '_blank', 'noopener,noreferrer');
    return true;
  }

  const blob = await downloadDriveFileBlob(file.driveFileId);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = file.fileName || 'study-material';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 15000);
  return true;
}

/* ---------------------------------------------------------------- */
/* Workspace JSON Sync (productivity-data.json on Google Drive)     */
/* ---------------------------------------------------------------- */

export async function findAllStudyOSFolders(token: string): Promise<string[]> {
  try {
    const q = encodeURIComponent(
      `name = '${STUDYOS_FOLDER_NAME}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`,
    );
    const res = await fetch(
      `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name)&orderBy=createdTime%20asc&pageSize=10`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    if (res.status === 401) {
      saveDriveSession(null);
      return [];
    }
    if (!res.ok) return [];
    const payload = (await res.json()) as { files?: { id: string }[] };
    return (payload.files ?? []).map((f) => f.id).filter(Boolean);
  } catch {
    return [];
  }
}

export async function findDriveDataFile(
  token: string,
  folderId: string,
  skipCache = false,
): Promise<string | null> {
  const existing = getDriveSession();
  if (!skipCache && existing?.dataFileId && existing.accessToken === token) {
    return existing.dataFileId;
  }

  const queries = [
    `name = '${DRIVE_DATA_FILENAME}' and trashed = false`,
    `name = '${DRIVE_DATA_FILENAME}' and '${folderId}' in parents and trashed = false`,
  ];

  for (const rawQ of queries) {
    const q = encodeURIComponent(rawQ);
    const res = await fetch(
      `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name,modifiedTime)&orderBy=modifiedTime%20desc&pageSize=5`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    if (res.status === 401) {
      saveDriveSession(null);
      return null;
    }
    if (!res.ok) continue;
    const data = (await res.json()) as { files?: { id: string; name: string }[] };
    const foundId = data.files?.[0]?.id ?? null;
    if (foundId) {
      if (existing && existing.accessToken === token) {
        saveDriveSession({ ...existing, dataFileId: foundId });
      }
      return foundId;
    }
  }
  return null;
}

/**
 * Discovers files and folders inside "StudyOS Materials" on Google Drive that are missing from
 * `data.studyMaterials` (and not marked deleted in tombstones), returning an updated snapshot.
 */
export async function reconcileDriveFolderMaterials(
  token: string,
  data: AppData,
  folderIdsOverride?: string[],
): Promise<{ data: AppData; addedCount: number }> {
  const folderIds =
    folderIdsOverride && folderIdsOverride.length > 0
      ? folderIdsOverride
      : await findAllStudyOSFolders(token);
  if (folderIds.length === 0) return { data, addedCount: 0 };

  const existingDriveIds = new Set(
    (data.studyMaterials ?? []).map((m) => m.driveFileId).filter((id): id is string => Boolean(id)),
  );
  const deletedMap = data.deletedMaterialIds ?? {};
  const discovered: StudyMaterial[] = [];

  for (const fid of folderIds) {
    try {
      const q = encodeURIComponent(`'${fid}' in parents and trashed = false`);
      const res = await fetch(
        `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name,mimeType,size,createdTime,modifiedTime,webViewLink)&pageSize=200`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
      if (!res.ok) continue;
      const payload = (await res.json()) as {
        files?: {
          id: string;
          name: string;
          mimeType?: string;
          size?: string | number;
          createdTime?: string;
          modifiedTime?: string;
          webViewLink?: string;
        }[];
      };

      for (const f of payload.files ?? []) {
        if (!f.id || !f.name) continue;
        if (f.name === DRIVE_DATA_FILENAME) continue;
        if (existingDriveIds.has(f.id)) continue;

        const synthId = `mat_drv_${f.id}`;
        if (deletedMap[synthId] || deletedMap[`drive:${f.id}`]) continue;

        const isFolder = f.mimeType === 'application/vnd.google-apps.folder';
        const fallbackLink = isFolder
          ? `https://drive.google.com/drive/folders/${f.id}`
          : `https://drive.google.com/file/d/${f.id}/view`;

        discovered.push({
          id: synthId,
          title: isFolder ? f.name : stripFileExtension(f.name) || f.name,
          description: '',
          type: isFolder ? 'folder' : classifyFileExtension(f.name).materialType,
          subjectId: null,
          topicId: null,
          tags: [],
          cloudProvider: 'gdrive',
          driveFileId: f.id,
          driveWebViewLink: f.webViewLink || fallbackLink,
          fileName: f.name,
          fileSize: !isFolder && f.size !== undefined ? Number(f.size) : undefined,
          mimeType: f.mimeType,
          createdAt: f.createdTime || f.modifiedTime || new Date().toISOString(),
          lastOpenedAt: null,
        });
        existingDriveIds.add(f.id);
      }
    } catch {
      /* ignore individual folder listing errors so workspace restore still succeeds */
    }
  }

  if (discovered.length === 0) {
    return { data, addedCount: 0 };
  }

  return {
    data: {
      ...data,
      studyMaterials: [...(data.studyMaterials ?? []), ...discovered],
      lastUpdated: new Date().toISOString(),
    },
    addedCount: discovered.length,
  };
}

export async function loadWorkspaceFromDrive(
  sessionOverride?: DriveSession,
): Promise<
  | { ok: true; data: AppData | null; fileId: string | null; reconciledCount?: number }
  | { ok: false; error: string }
> {
  const session = sessionOverride ?? getDriveSession();
  if (!session) return { ok: false, error: 'Google Drive is not connected.' };

  try {
    const folderId = await ensureStudyOSFolder(session.accessToken);
    const fileId = await findDriveDataFile(session.accessToken, folderId, true);
    if (!fileId) {
      return { ok: true, data: null, fileId: null, reconciledCount: 0 };
    }

    const res = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
      { headers: { Authorization: `Bearer ${session.accessToken}` } },
    );
    if (res.status === 401) {
      saveDriveSession(null);
      return { ok: false, error: 'Google Drive session expired.' };
    }
    if (!res.ok) {
      return { ok: false, error: `Could not read workspace file (${res.status}).` };
    }
    const text = await res.text();
    const parsed = parseJSON(text);
    if (!parsed.ok) {
      return {
        ok: false,
        error: `Invalid Drive workspace JSON: ${parsed.error}`,
      };
    }
    const validated = validateAndMigrate(parsed.value);
    if (!validated.ok || !validated.data) {
      return {
        ok: false,
        error: validated.errors.join(' ') || 'Drive workspace file is invalid.',
      };
    }

    const foundFolders = await findAllStudyOSFolders(session.accessToken);
    const targetFolders = foundFolders.length > 0 ? foundFolders : [folderId];
    const reconciled = await reconcileDriveFolderMaterials(
      session.accessToken,
      validated.data,
      targetFolders,
    );

    const current = getDriveSession();
    if (current && current.accessToken === session.accessToken) {
      saveDriveSession({ ...current, folderId, dataFileId: fileId });
    }
    return {
      ok: true,
      data: reconciled.data,
      fileId,
      reconciledCount: reconciled.addedCount,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unable to load workspace from Google Drive.',
    };
  }
}

export async function saveWorkspaceToDrive(
  data: AppData,
): Promise<{ ok: true; fileId: string } | { ok: false; error: string }> {
  const session = getDriveSession();
  if (!session) return { ok: false, error: 'Not connected' };

  updateDriveSnapshot({ syncStatus: 'syncing', error: null });
  try {
    const folderId = await ensureStudyOSFolder(session.accessToken);
    const existingFileId = await findDriveDataFile(session.accessToken, folderId);
    const jsonText = serialize(data);

    if (existingFileId) {
      const res = await fetch(
        `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(existingFileId)}?uploadType=media&fields=id,modifiedTime`,
        {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${session.accessToken}`,
            'Content-Type': 'application/json; charset=UTF-8',
          },
          body: jsonText,
        },
      );
      if (res.status === 401) {
        saveDriveSession(null);
        return { ok: false, error: 'Google Drive session expired.' };
      }
      if (!res.ok) {
        const errMsg = `Failed to update Drive backup (${res.status}).`;
        updateDriveSnapshot({ syncStatus: 'error', error: errMsg });
        return { ok: false, error: errMsg };
      }
      try {
        const updated = (await res.json()) as { id?: string; modifiedTime?: string };
        if (updated.modifiedTime) lastKnownRemoteModifiedTime = updated.modifiedTime;
      } catch {
        /* ignore optional body */
      }
      localDirtySinceSync = false;
      updateDriveSnapshot({
        syncStatus: 'synced',
        lastSyncedAt: new Date().toISOString(),
        error: null,
      });
      return { ok: true, fileId: existingFileId };
    }

    const blob = new Blob([jsonText], { type: 'application/json' });
    const { body, contentType } = buildDriveMultipartRequest(
      {
        name: DRIVE_DATA_FILENAME,
        parents: [folderId],
        mimeType: 'application/json',
      },
      blob,
    );
    const res = await fetch(
      'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,modifiedTime',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${session.accessToken}`,
          'Content-Type': contentType,
        },
        body,
      },
    );
    if (res.status === 401) {
      saveDriveSession(null);
      return { ok: false, error: 'Google Drive session expired.' };
    }
    if (!res.ok) {
      const errMsg = `Failed to create Drive backup (${res.status}).`;
      updateDriveSnapshot({ syncStatus: 'error', error: errMsg });
      return { ok: false, error: errMsg };
    }
    const created = (await res.json()) as { id: string; modifiedTime?: string };
    if (created.modifiedTime) lastKnownRemoteModifiedTime = created.modifiedTime;
    localDirtySinceSync = false;
    const latest = getDriveSession();
    if (latest && latest.accessToken === session.accessToken) {
      saveDriveSession({ ...latest, folderId, dataFileId: created.id });
    }
    updateDriveSnapshot({
      syncStatus: 'synced',
      lastSyncedAt: new Date().toISOString(),
      error: null,
    });
    return { ok: true, fileId: created.id };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'Unable to save workspace to Google Drive.';
    updateDriveSnapshot({ syncStatus: 'error', error: errMsg });
    return {
      ok: false,
      error: errMsg,
    };
  }
}

export function scheduleDriveWorkspaceSync(
  getData: () => AppData | null,
  applyRemote?: (d: AppData) => Promise<void>,
): void {
  if (!getDriveSession()) return;
  if (driveSyncTimer) clearTimeout(driveSyncTimer);
  driveSyncTimer = setTimeout(() => {
    driveSyncTimer = null;
    const latest = getData();
    if (!latest || !getDriveSession()) return;
    if (applyRemote) {
      void syncWorkspaceWithDrive({ getData, applyRemote, mode: 'auto', silent: true });
    } else {
      void saveWorkspaceToDrive(latest);
    }
  }, 2000);
}

/* ---------------------------------------------------------------- */
/* Google Drive Folder Upload, Listing & Trash                      */
/* ---------------------------------------------------------------- */

const IGNORED_UPLOAD_FILES = new Set(['desktop.ini', '.ds_store', 'thumbs.db']);

export interface ParsedFolderUploadItem {
  file: File;
  subDirs: string[];
  fileName: string;
  relativePath: string;
}

export interface ParsedFolderUpload {
  rootFolderName: string;
  items: ParsedFolderUploadItem[];
  totalSize: number;
}

export function parseFolderUploadFiles(files: File[]): ParsedFolderUpload {
  let rootFolderName = '';
  let totalSize = 0;
  const items: ParsedFolderUploadItem[] = [];

  for (const file of files) {
    const baseName = file.name.trim();
    if (!baseName || IGNORED_UPLOAD_FILES.has(baseName.toLowerCase())) continue;

    const rel = ((file as File & { webkitRelativePath?: string }).webkitRelativePath || baseName).replace(
      /\\/g,
      '/',
    );
    const parts = rel.split('/').filter(Boolean);
    if (parts.length >= 2) {
      if (!rootFolderName) rootFolderName = parts[0];
      const subDirs = parts.slice(1, -1);
      const fileName = parts[parts.length - 1];
      items.push({ file, subDirs, fileName, relativePath: parts.join('/') });
    } else {
      items.push({ file, subDirs: [], fileName: baseName, relativePath: baseName });
    }
    totalSize += file.size || 0;
  }

  return {
    rootFolderName: rootFolderName || 'Study Folder',
    items,
    totalSize,
  };
}

async function createOrFindDriveFolder(
  token: string,
  name: string,
  parentId: string,
): Promise<string> {
  const escapedName = name.replace(/'/g, "\\'");
  const q = encodeURIComponent(
    `name = '${escapedName}' and '${parentId}' in parents and mimeType = 'application/vnd.google-apps.folder' and trashed = false`,
  );
  const findRes = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id)&pageSize=3`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  if (findRes.status === 401) {
    saveDriveSession(null);
    throw new Error('Google Drive authorization expired. Please reconnect and try again.');
  }
  if (findRes.ok) {
    const found = (await findRes.json()) as { files?: { id: string }[] };
    if (found.files?.[0]?.id) return found.files[0].id;
  }

  const createRes = await fetch('https://www.googleapis.com/drive/v3/files?fields=id', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      name,
      mimeType: 'application/vnd.google-apps.folder',
      parents: [parentId],
    }),
  });
  if (!createRes.ok) {
    throw new Error(`Failed to create folder "${name}" in Google Drive.`);
  }
  const created = (await createRes.json()) as { id: string };
  return created.id;
}

export interface DriveUploadedFolder {
  id: string;
  name: string;
  webViewLink: string;
  fileCount: number;
  totalSize: number;
}

export async function uploadFolderToDrive(
  files: File[],
  opts?: {
    onProgress?: (p: { current: number; total: number; pct: number; fileName: string }) => void;
  },
): Promise<DriveUploadedFolder> {
  const parsed = parseFolderUploadFiles(files);
  if (parsed.items.length === 0) {
    throw new Error('Selected folder does not contain any uploadable files.');
  }

  const session = await getValidDriveSession();
  const studyOsFolderId = await ensureStudyOSFolder(session.accessToken);
  const rootFolderId = await createOrFindDriveFolder(
    session.accessToken,
    parsed.rootFolderName,
    studyOsFolderId,
  );

  const folderIdCache = new Map<string, string>([['', rootFolderId]]);
  const ensureNestedPath = async (subDirs: string[]): Promise<string> => {
    let curKey = '';
    let parentId = rootFolderId;
    for (const dirName of subDirs) {
      const nextKey = curKey ? `${curKey}/${dirName}` : dirName;
      const cached = folderIdCache.get(nextKey);
      if (cached) {
        parentId = cached;
      } else {
        parentId = await createOrFindDriveFolder(session.accessToken, dirName, parentId);
        folderIdCache.set(nextKey, parentId);
      }
      curKey = nextKey;
    }
    return parentId;
  };

  const total = parsed.items.length;
  for (let i = 0; i < total; i++) {
    const item = parsed.items[i];
    const targetParentId = await ensureNestedPath(item.subDirs);
    const { body, contentType } = buildDriveMultipartRequest(
      { name: item.fileName, parents: [targetParentId] },
      item.file,
    );
    const res = await fetch(
      'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${session.accessToken}`,
          'Content-Type': contentType,
        },
        body,
      },
    );
    if (res.status === 401) {
      saveDriveSession(null);
      throw new Error('Google Drive authorization expired during folder upload.');
    }
    if (!res.ok) {
      throw new Error(`Failed uploading "${item.fileName}" (${res.status}).`);
    }
    opts?.onProgress?.({
      current: i + 1,
      total,
      pct: Math.round(((i + 1) / total) * 100),
      fileName: item.fileName,
    });
  }

  return {
    id: rootFolderId,
    name: parsed.rootFolderName,
    webViewLink: `https://drive.google.com/drive/folders/${rootFolderId}`,
    fileCount: total,
    totalSize: parsed.totalSize,
  };
}

export interface DriveFolderEntry {
  id: string;
  name: string;
  kind: 'file' | 'directory';
  size?: number;
  lastModified?: number;
  mimeType?: string;
  webViewLink?: string;
}

export async function listDriveFolderEntries(folderId: string): Promise<{
  status: 'ok' | 'auth-required' | 'error';
  entries: DriveFolderEntry[];
  error?: string;
}> {
  const session = getDriveSession();
  if (!session) {
    return { status: 'auth-required', entries: [] };
  }

  try {
    const q = encodeURIComponent(`'${folderId}' in parents and trashed = false`);
    const res = await fetch(
      `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name,mimeType,size,modifiedTime,webViewLink)&pageSize=200`,
      { headers: { Authorization: `Bearer ${session.accessToken}` } },
    );
    if (res.status === 401) {
      saveDriveSession(null);
      return { status: 'auth-required', entries: [] };
    }
    if (!res.ok) {
      return { status: 'error', entries: [], error: `Google Drive error (${res.status})` };
    }
    const payload = (await res.json()) as {
      files?: {
        id: string;
        name: string;
        mimeType?: string;
        size?: string | number;
        modifiedTime?: string;
        webViewLink?: string;
      }[];
    };
    const entries: DriveFolderEntry[] = (payload.files ?? []).map((f) => {
      const isDir = f.mimeType === 'application/vnd.google-apps.folder';
      return {
        id: f.id,
        name: f.name,
        kind: isDir ? 'directory' : 'file',
        size: !isDir && f.size !== undefined ? Number(f.size) : undefined,
        lastModified: f.modifiedTime ? Date.parse(f.modifiedTime) || undefined : undefined,
        mimeType: f.mimeType,
        webViewLink:
          f.webViewLink ||
          (isDir
            ? `https://drive.google.com/drive/folders/${f.id}`
            : `https://drive.google.com/file/d/${f.id}/view`),
      };
    });
    return { status: 'ok', entries };
  } catch (err) {
    return {
      status: 'error',
      entries: [],
      error: err instanceof Error ? err.message : 'Could not list Google Drive folder.',
    };
  }
}

export async function trashDriveFile(fileId: string): Promise<boolean> {
  const session = getDriveSession();
  if (!session) return false;
  try {
    const res = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`,
      {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${session.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ trashed: true }),
      },
    );
    return res.ok;
  } catch {
    return false;
  }
}

/* ---------------------------------------------------------------- */
/* Two-way Cross-Device Google Drive Workspace Sync                 */
/* ---------------------------------------------------------------- */

export interface DriveWorkspaceSyncResult {
  ok: boolean;
  action?: 'pushed' | 'pulled' | 'merged' | 'noop';
  addedMaterials?: number;
  totalMaterials?: number;
  error?: string;
}

let driveSyncInFlight: Promise<DriveWorkspaceSyncResult> | null = null;

function sameWorkspaceContent(a: AppData, b: AppData): boolean {
  return serialize({ ...a, lastUpdated: '' }) === serialize({ ...b, lastUpdated: '' });
}

async function fetchRemoteDataMeta(
  token: string,
  folderId: string,
): Promise<{ fileId: string; modifiedTime: string | null } | null> {
  const fileId = await findDriveDataFile(token, folderId, true);
  if (!fileId) return null;
  try {
    const res = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?fields=id,modifiedTime`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    if (!res.ok) return { fileId, modifiedTime: null };
    const meta = (await res.json()) as { id?: string; modifiedTime?: string };
    return { fileId, modifiedTime: meta.modifiedTime ?? null };
  } catch {
    return { fileId, modifiedTime: null };
  }
}

export function syncWorkspaceWithDrive(opts: {
  getData: () => AppData | null;
  applyRemote: (d: AppData) => Promise<void>;
  mode?: 'auto' | 'push' | 'pull';
  silent?: boolean;
  forceReconcileMaterials?: boolean;
}): Promise<DriveWorkspaceSyncResult> {
  if (driveSyncInFlight) return driveSyncInFlight;

  driveSyncInFlight = (async () => {
    const session = getDriveSession();
    if (!session) return { ok: false, error: 'Google Drive is not connected.' };
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return { ok: false, error: 'Offline' };
    }

    const mode = opts.mode ?? 'auto';
    const localData = opts.getData();
    if (!localData) return { ok: true, action: 'noop' as const, addedMaterials: 0, totalMaterials: 0 };

    if (!opts.silent || localDirtySinceSync) {
      updateDriveSnapshot({ syncStatus: 'syncing', error: null });
    }

    try {
      const folderId = await ensureStudyOSFolder(session.accessToken);
      const remoteMeta = await fetchRemoteDataMeta(session.accessToken, folderId);

      // Branch A: No productivity-data.json on Drive yet.
      if (!remoteMeta) {
        const { data: reconciledLocal, addedCount } = await reconcileDriveFolderMaterials(
          session.accessToken,
          localData,
        );
        if (addedCount > 0) {
          await opts.applyRemote(reconciledLocal);
          const pushed = await saveWorkspaceToDrive(reconciledLocal);
          return pushed.ok
            ? {
                ok: true,
                action: 'pulled' as const,
                addedMaterials: addedCount,
                totalMaterials: reconciledLocal.studyMaterials.length,
              }
            : { ok: false, error: pushed.error };
        }
        if (mode === 'pull') {
          updateDriveSnapshot({ syncStatus: 'synced', error: null });
          return {
            ok: true,
            action: 'noop' as const,
            addedMaterials: 0,
            totalMaterials: localData.studyMaterials.length,
          };
        }
        const pushed = await saveWorkspaceToDrive(localData);
        return pushed.ok
          ? {
              ok: true,
              action: 'pushed' as const,
              addedMaterials: 0,
              totalMaterials: localData.studyMaterials.length,
            }
          : { ok: false, error: pushed.error };
      }

      // Branch B: productivity-data.json exists on Drive.
      const hadKnownRemote = lastKnownRemoteModifiedTime !== null;
      const remoteChanged =
        remoteMeta.modifiedTime === null ||
        remoteMeta.modifiedTime !== lastKnownRemoteModifiedTime;

      if (mode === 'pull') {
        const loaded = await loadWorkspaceFromDrive(session);
        if (!loaded.ok) {
          updateDriveSnapshot({ syncStatus: 'error', error: loaded.error });
          return { ok: false, error: loaded.error };
        }
        if (remoteMeta.modifiedTime) {
          lastKnownRemoteModifiedTime = remoteMeta.modifiedTime;
        }
        if (loaded.data) {
          const reconciledAdded = loaded.reconciledCount ?? 0;
          await opts.applyRemote(loaded.data);
          localDirtySinceSync = false;
          if (reconciledAdded > 0) {
            const pushed = await saveWorkspaceToDrive(loaded.data);
            if (!pushed.ok) {
              return { ok: false, error: pushed.error };
            }
          } else {
            updateDriveSnapshot({
              syncStatus: 'synced',
              lastSyncedAt: new Date().toISOString(),
              error: null,
            });
          }
          return {
            ok: true,
            action: 'pulled' as const,
            addedMaterials: reconciledAdded,
            totalMaterials: loaded.data.studyMaterials.length,
          };
        }
      }

      if (mode !== 'pull' && remoteChanged) {
        const loaded = await loadWorkspaceFromDrive(session);
        if (!loaded.ok) {
          updateDriveSnapshot({ syncStatus: 'error', error: loaded.error });
          return { ok: false, error: loaded.error };
        }
        if (remoteMeta.modifiedTime) {
          lastKnownRemoteModifiedTime = remoteMeta.modifiedTime;
        }

        if (loaded.data) {
          const remoteData = loaded.data;
          const reconciledAdded = loaded.reconciledCount ?? 0;

          if (
            (!localData.profile.onboarded && remoteData.profile.onboarded) ||
            (hadKnownRemote && !localDirtySinceSync)
          ) {
            await opts.applyRemote(remoteData);
            localDirtySinceSync = false;
            if (reconciledAdded > 0) {
              const pushed = await saveWorkspaceToDrive(remoteData);
              if (!pushed.ok) {
                return { ok: false, error: pushed.error };
              }
            } else {
              updateDriveSnapshot({
                syncStatus: 'synced',
                lastSyncedAt: new Date().toISOString(),
                error: null,
              });
            }
            return {
              ok: true,
              action: 'pulled' as const,
              addedMaterials: reconciledAdded,
              totalMaterials: remoteData.studyMaterials.length,
            };
          }

          // First sync of a session (!hadKnownRemote) or concurrent local edits (localDirtySinceSync):
          // always merge rather than letting clock skew or newer empty local state overwrite Drive!
          const merged = mergeAppData(localData, remoteData);
          const localNeedsUpdate = !sameWorkspaceContent(localData, merged);
          const remoteNeedsPush =
            localDirtySinceSync ||
            mode === 'push' ||
            reconciledAdded > 0 ||
            !sameWorkspaceContent(remoteData, merged);

          if (localNeedsUpdate) {
            await opts.applyRemote(merged);
          }

          if (remoteNeedsPush) {
            const pushed = await saveWorkspaceToDrive(merged);
            return pushed.ok
              ? {
                  ok: true,
                  action: localNeedsUpdate ? ('merged' as const) : ('pushed' as const),
                  addedMaterials: reconciledAdded,
                  totalMaterials: merged.studyMaterials.length,
                }
              : { ok: false, error: pushed.error };
          }

          localDirtySinceSync = false;
          updateDriveSnapshot({
            syncStatus: 'synced',
            lastSyncedAt: new Date().toISOString(),
            error: null,
          });
          return {
            ok: true,
            action: localNeedsUpdate ? ('pulled' as const) : ('noop' as const),
            addedMaterials: reconciledAdded,
            totalMaterials: merged.studyMaterials.length,
          };
        }
      }

      if (!remoteChanged && (opts.forceReconcileMaterials || !opts.silent)) {
        const { data: reconciled, addedCount } = await reconcileDriveFolderMaterials(
          session.accessToken,
          localData,
        );
        if (addedCount > 0) {
          await opts.applyRemote(reconciled);
          const pushed = await saveWorkspaceToDrive(reconciled);
          return pushed.ok
            ? {
                ok: true,
                action: 'pulled' as const,
                addedMaterials: addedCount,
                totalMaterials: reconciled.studyMaterials.length,
              }
            : { ok: false, error: pushed.error };
        }
      }

      if (localDirtySinceSync || mode === 'push') {
        const pushed = await saveWorkspaceToDrive(localData);
        return pushed.ok
          ? {
              ok: true,
              action: 'pushed' as const,
              addedMaterials: 0,
              totalMaterials: localData.studyMaterials.length,
            }
          : { ok: false, error: pushed.error };
      }

      updateDriveSnapshot({
        syncStatus: 'synced',
        lastSyncedAt: currentSnapshot.lastSyncedAt ?? new Date().toISOString(),
        error: null,
      });
      return {
        ok: true,
        action: 'noop' as const,
        addedMaterials: 0,
        totalMaterials: localData.studyMaterials.length,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Drive sync failed.';
      updateDriveSnapshot({ syncStatus: 'error', error: msg });
      return { ok: false, error: msg };
    }
  })().finally(() => {
    driveSyncInFlight = null;
  });

  return driveSyncInFlight;
}

export function startDriveAutoSync(
  getData: () => AppData | null,
  applyRemote: (d: AppData) => Promise<void>,
): () => void {
  let lastFocusCheck = 0;
  const runSilent = () => {
    if (!getDriveSession()) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    void syncWorkspaceWithDrive({ getData, applyRemote, mode: 'auto', silent: true });
  };

  const onVisibleOrFocus = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    const now = Date.now();
    if (now - lastFocusCheck < 3000) return;
    lastFocusCheck = now;
    runSilent();
  };

  // Run an initial check on startup if already connected, then poll every 15s while visible.
  runSilent();
  const interval = setInterval(() => {
    if (typeof document === 'undefined' || document.visibilityState !== 'hidden') {
      runSilent();
    }
  }, 15_000);

  if (typeof window !== 'undefined') {
    window.addEventListener('focus', onVisibleOrFocus);
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibleOrFocus);
  }

  return () => {
    clearInterval(interval);
    if (typeof window !== 'undefined') {
      window.removeEventListener('focus', onVisibleOrFocus);
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibleOrFocus);
    }
  };
}
