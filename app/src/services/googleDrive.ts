import type { AppData } from '@/types';
import { parseJSON, serialize, validateAndMigrate } from './schema';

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

function saveDriveSession(session: DriveSession | null): void {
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

let driveSyncTimer: ReturnType<typeof setTimeout> | null = null;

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
    `name = '${DRIVE_DATA_FILENAME}' and '${folderId}' in parents and trashed = false`,
    `name = '${DRIVE_DATA_FILENAME}' and trashed = false`,
  ];

  for (const rawQ of queries) {
    const q = encodeURIComponent(rawQ);
    const res = await fetch(
      `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name,modifiedTime)&orderBy=modifiedTime%20desc&pageSize=3`,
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

export async function loadWorkspaceFromDrive(
  sessionOverride?: DriveSession,
): Promise<{ ok: true; data: AppData | null; fileId: string | null } | { ok: false; error: string }> {
  const session = sessionOverride ?? getDriveSession();
  if (!session) return { ok: false, error: 'Google Drive is not connected.' };

  try {
    const folderId = await ensureStudyOSFolder(session.accessToken);
    const fileId = await findDriveDataFile(session.accessToken, folderId, true);
    if (!fileId) {
      return { ok: true, data: null, fileId: null };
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

    const current = getDriveSession();
    if (current && current.accessToken === session.accessToken) {
      saveDriveSession({ ...current, folderId, dataFileId: fileId });
    }
    return { ok: true, data: validated.data, fileId };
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
        `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(existingFileId)}?uploadType=media&fields=id`,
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
      return { ok: false, error: 'Google Drive session expired.' };
    }
    if (!res.ok) {
      const errMsg = `Failed to create Drive backup (${res.status}).`;
      updateDriveSnapshot({ syncStatus: 'error', error: errMsg });
      return { ok: false, error: errMsg };
    }
    const created = (await res.json()) as { id: string };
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

export function scheduleDriveWorkspaceSync(getData: () => AppData | null): void {
  if (!getDriveSession()) return;
  if (driveSyncTimer) clearTimeout(driveSyncTimer);
  driveSyncTimer = setTimeout(() => {
    driveSyncTimer = null;
    const latest = getData();
    if (latest && getDriveSession()) {
      void saveWorkspaceToDrive(latest);
    }
  }, 5000);
}
