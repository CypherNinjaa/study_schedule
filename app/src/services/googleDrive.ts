import type { AppData, StudyMaterial } from '@/types';
import { classifyFileExtension, stripFileExtension } from './materialUtils';
import { parseJSON, serialize, validateAndMigrate } from './schema';
import { mergeAppData } from './syncMerge';

export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
export const STUDYOS_FOLDER_NAME = 'StudyOS Materials';
export const DRIVE_DATA_FILENAME = 'productivity-data.json';
const SESSION_KEY = 'pos:gdrive-session';
const ACCOUNT_KEY = 'pos:gdrive-account';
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

export interface DriveAccount {
  email?: string;
  displayName?: string;
  photoUrl?: string;
  folderId?: string;
  dataFileId?: string;
  connectedAt: string;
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
  requestAccessToken: (opts?: { prompt?: string; hint?: string }) => void;
}

interface WindowWithGoogle extends Window {
  google?: {
    accounts?: {
      oauth2?: {
        initTokenClient: (config: {
          client_id: string;
          scope: string;
          prompt?: string;
          login_hint?: string;
          callback: (resp: GoogleTokenResponse) => void;
          error_callback?: (err: { type?: string; message?: string }) => void;
        }) => GoogleTokenClient;
        revoke?: (token: string, done?: () => void) => void;
      };
    };
  };
}

let scriptPromise: Promise<void> | null = null;
let connectInFlight: Promise<DriveSession> | null = null;

function getPrimaryStorage(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    if (window.localStorage) return window.localStorage;
  } catch {
    /* ignore restricted localStorage */
  }
  try {
    if (window.sessionStorage) return window.sessionStorage;
  } catch {
    /* ignore restricted sessionStorage */
  }
  return null;
}

function readStorageItem(key: string): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const val = window.localStorage?.getItem(key);
    if (val !== null && val !== undefined) return val;
  } catch {
    /* ignore */
  }
  try {
    const legacy = window.sessionStorage?.getItem(key);
    if (legacy !== null && legacy !== undefined) return legacy;
  } catch {
    /* ignore */
  }
  return null;
}

function writeStorageItem(key: string, value: string): void {
  const storage = getPrimaryStorage();
  if (!storage) return;
  try {
    storage.setItem(key, value);
  } catch {
    /* ignore storage quota errors */
  }
  // Remove legacy sessionStorage copy once persisted into localStorage.
  try {
    if (
      typeof window !== 'undefined' &&
      window.localStorage &&
      storage === window.localStorage &&
      window.sessionStorage
    ) {
      window.sessionStorage.removeItem(key);
    }
  } catch {
    /* ignore */
  }
}

function removeStorageItem(key: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage?.removeItem(key);
  } catch {
    /* ignore */
  }
  try {
    window.sessionStorage?.removeItem(key);
  } catch {
    /* ignore */
  }
}

function readStoredAccount(): DriveAccount | null {
  const raw = readStorageItem(ACCOUNT_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<DriveAccount>;
    if (!parsed || typeof parsed !== 'object') return null;
    if (
      typeof parsed.email !== 'string' &&
      typeof parsed.displayName !== 'string' &&
      typeof parsed.folderId !== 'string' &&
      typeof parsed.dataFileId !== 'string' &&
      typeof parsed.connectedAt !== 'string'
    ) {
      return null;
    }
    return {
      email: typeof parsed.email === 'string' ? parsed.email : undefined,
      displayName: typeof parsed.displayName === 'string' ? parsed.displayName : undefined,
      photoUrl: typeof parsed.photoUrl === 'string' ? parsed.photoUrl : undefined,
      folderId: typeof parsed.folderId === 'string' ? parsed.folderId : undefined,
      dataFileId: typeof parsed.dataFileId === 'string' ? parsed.dataFileId : undefined,
      connectedAt:
        typeof parsed.connectedAt === 'string' ? parsed.connectedAt : new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

function saveDriveAccount(account: DriveAccount | null): void {
  if (!account) {
    removeStorageItem(ACCOUNT_KEY);
    return;
  }
  writeStorageItem(ACCOUNT_KEY, JSON.stringify(account));
}

function mergeAccountWithSession(
  session: Partial<DriveSession>,
  prev: DriveAccount | null,
): DriveAccount {
  return {
    email: session.email ?? prev?.email,
    displayName: session.displayName ?? prev?.displayName,
    photoUrl: session.photoUrl ?? prev?.photoUrl,
    folderId: session.folderId ?? prev?.folderId,
    dataFileId: session.dataFileId ?? prev?.dataFileId,
    connectedAt: prev?.connectedAt ?? new Date().toISOString(),
  };
}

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

export function getDriveAccount(): DriveAccount | null {
  const existing = readStoredAccount();
  if (existing) return existing;

  // Backfill account metadata if a valid or legacy session exists without ACCOUNT_KEY.
  const raw = readStorageItem(SESSION_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<DriveSession>;
    if (
      parsed &&
      (parsed.email || parsed.displayName || parsed.photoUrl || parsed.folderId || parsed.dataFileId)
    ) {
      const account = mergeAccountWithSession(parsed, null);
      saveDriveAccount(account);
      return account;
    }
  } catch {
    /* ignore malformed session cache */
  }
  return null;
}

export function getDriveSession(nowMs = Date.now()): DriveSession | null {
  if (typeof window === 'undefined') return null;
  let localRaw: string | null = null;
  let legacySessionRaw: string | null = null;
  try {
    localRaw = window.localStorage?.getItem(SESSION_KEY) ?? null;
  } catch {
    /* ignore */
  }
  try {
    legacySessionRaw = window.sessionStorage?.getItem(SESSION_KEY) ?? null;
  } catch {
    /* ignore */
  }

  const raw = localRaw ?? legacySessionRaw;
  if (!raw) return null;

  try {
    const parsed = JSON.parse(raw) as Partial<DriveSession>;
    if (
      typeof parsed.accessToken === 'string' &&
      typeof parsed.expiresAt === 'number' &&
      isDriveSessionValid(parsed as DriveSession, nowMs)
    ) {
      // Migrate legacy sessionStorage session into localStorage transparently.
      if (!localRaw && legacySessionRaw && typeof window.localStorage !== 'undefined') {
        writeStorageItem(SESSION_KEY, JSON.stringify(parsed));
      }
      if (!readStoredAccount()) {
        saveDriveAccount(mergeAccountWithSession(parsed, null));
      }
      return parsed as DriveSession;
    }

    // Session expired: preserve account identity so the user never has to re-pick their account.
    if (parsed && typeof parsed === 'object') {
      const prevAccount = readStoredAccount();
      if (
        prevAccount ||
        parsed.email ||
        parsed.displayName ||
        parsed.photoUrl ||
        parsed.folderId ||
        parsed.dataFileId
      ) {
        saveDriveAccount(mergeAccountWithSession(parsed, prevAccount));
      }
    }
    removeStorageItem(SESSION_KEY);
  } catch {
    removeStorageItem(SESSION_KEY);
  }
  return null;
}

export const DRIVE_SYNC_DEBOUNCE_MS = 5_000;
export const DRIVE_MIN_PUSH_INTERVAL_MS = 8_000;
export const DRIVE_MAX_WAIT_MS = 25_000;
export const DRIVE_MANUAL_SYNC_COOLDOWN_MS = 4_000;
export const DRIVE_POLL_INTERVAL_MS = 30_000;

export interface DriveSyncSnapshot {
  session: DriveSession | null;
  account: DriveAccount | null;
  needsReconnect: boolean;
  syncStatus: 'idle' | 'queued' | 'syncing' | 'synced' | 'error';
  lastSyncedAt: string | null;
  error: string | null;
  pendingChanges?: boolean;
  backoffUntil?: number | null;
}

const initialSession = getDriveSession();
const initialAccount = getDriveAccount();

const driveListeners = new Set<() => void>();
let currentSnapshot: DriveSyncSnapshot = {
  session: initialSession,
  account: initialAccount,
  needsReconnect: !initialSession && Boolean(initialAccount),
  syncStatus: 'idle',
  lastSyncedAt: null,
  error: null,
  pendingChanges: false,
  backoffUntil: null,
};
const SERVER_SNAPSHOT: DriveSyncSnapshot = {
  session: null,
  account: null,
  needsReconnect: false,
  syncStatus: 'idle',
  lastSyncedAt: null,
  error: null,
  pendingChanges: false,
  backoffUntil: null,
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
let localEditRevision = 0;
let syncedEditRevision = 0;
let firstDirtyAtMs: number | null = null;
let lastPushCompletedAtMs = 0;
let lastManualSyncAtMs = 0;
let lastSyncedContentSnapshot: string | null = null;
let consecutiveRateLimitErrors = 0;
let backoffUntilMs = 0;
let scheduledSyncCallbacks: {
  getData: () => AppData | null;
  applyRemote?: (d: AppData) => Promise<void>;
} | null = null;

function canonicalWorkspaceContent(data: AppData): string {
  return serialize({ ...data, lastUpdated: '' });
}

export function isDriveLocalDirty(): boolean {
  return localEditRevision > syncedEditRevision;
}

export function resetDriveSyncState(): void {
  lastKnownRemoteModifiedTime = null;
  localEditRevision = 0;
  syncedEditRevision = 0;
  firstDirtyAtMs = null;
  lastPushCompletedAtMs = 0;
  lastManualSyncAtMs = 0;
  lastSyncedContentSnapshot = null;
  consecutiveRateLimitErrors = 0;
  backoffUntilMs = 0;
  scheduledSyncCallbacks = null;
  connectInFlight = null;
  if (driveSyncTimer) {
    clearTimeout(driveSyncTimer);
    driveSyncTimer = null;
  }
  updateDriveSnapshot({
    session: null,
    account: null,
    needsReconnect: false,
    syncStatus: 'idle',
    pendingChanges: false,
    backoffUntil: null,
    error: null,
  });
}

export function markDriveLocalDirty(): void {
  localEditRevision += 1;
  if (firstDirtyAtMs === null) {
    firstDirtyAtMs = Date.now();
  }
  if (getDriveSession()) {
    updateDriveSnapshot({
      pendingChanges: true,
      syncStatus: currentSnapshot.syncStatus === 'syncing' ? 'syncing' : 'queued',
    });
  } else if (getDriveAccount()) {
    updateDriveSnapshot({
      pendingChanges: true,
    });
  }
}

function parseRetryAfterMs(headerVal: string | null): number | null {
  if (!headerVal) return null;
  const trimmed = headerVal.trim();
  const sec = Number(trimmed);
  if (Number.isFinite(sec) && sec > 0) {
    return Math.min(300_000, Math.round(sec * 1000));
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    const delta = dateMs - Date.now();
    return delta > 0 ? Math.min(300_000, delta) : null;
  }
  return null;
}

function isRateLimitOrTransient(status: number, bodyText = ''): boolean {
  if (status === 429 || status === 500 || status === 502 || status === 503 || status === 504) {
    return true;
  }
  if (status === 403) {
    const lower = bodyText.toLowerCase();
    return (
      lower.includes('ratelimitexceeded') ||
      lower.includes('userratelimitexceeded') ||
      lower.includes('quota')
    );
  }
  return false;
}

function recordDriveBackoff(status: number, retryAfterHeader: string | null, bodyText = ''): boolean {
  if (!isRateLimitOrTransient(status, bodyText)) return false;
  consecutiveRateLimitErrors += 1;
  const retryMs =
    parseRetryAfterMs(retryAfterHeader) ??
    Math.min(300_000, 10_000 * 2 ** (consecutiveRateLimitErrors - 1));
  backoffUntilMs = Date.now() + retryMs;
  updateDriveSnapshot({
    syncStatus: 'error',
    backoffUntil: backoffUntilMs,
    pendingChanges: isDriveLocalDirty(),
  });
  return true;
}

function clearDriveBackoff(): void {
  consecutiveRateLimitErrors = 0;
  backoffUntilMs = 0;
}

function clearDriveAccessToken(): void {
  const existingSession = currentSnapshot.session;
  const existingAccount = readStoredAccount();
  let nextAccount = existingAccount;
  if (existingSession) {
    nextAccount = mergeAccountWithSession(existingSession, existingAccount);
    saveDriveAccount(nextAccount);
  }
  removeStorageItem(SESSION_KEY);
  if (driveSyncTimer) {
    clearTimeout(driveSyncTimer);
    driveSyncTimer = null;
  }
  updateDriveSnapshot({
    session: null,
    account: nextAccount,
    needsReconnect: Boolean(nextAccount),
    syncStatus: 'idle',
    pendingChanges: isDriveLocalDirty(),
  });
}

export function refreshDriveSnapshotFromStorage(): void {
  const session = getDriveSession();
  const account = getDriveAccount();
  const needsReconnect = !session && Boolean(account);
  const prev = currentSnapshot;
  const sameSession =
    (prev.session === null && session === null) ||
    (prev.session !== null &&
      session !== null &&
      prev.session.accessToken === session.accessToken &&
      prev.session.expiresAt === session.expiresAt &&
      prev.session.folderId === session.folderId &&
      prev.session.dataFileId === session.dataFileId);
  const sameAccount =
    (prev.account === null && account === null) ||
    (prev.account !== null &&
      account !== null &&
      prev.account.email === account.email &&
      prev.account.displayName === account.displayName &&
      prev.account.folderId === account.folderId &&
      prev.account.dataFileId === account.dataFileId);
  if (sameSession && sameAccount && prev.needsReconnect === needsReconnect) {
    return;
  }
  updateDriveSnapshot({
    session,
    account,
    needsReconnect,
    syncStatus: session ? prev.syncStatus : 'idle',
    pendingChanges: session || account ? isDriveLocalDirty() : false,
    error: session ? prev.error : null,
  });
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('storage', (ev) => {
    if (ev.key === null || ev.key === SESSION_KEY || ev.key === ACCOUNT_KEY) {
      refreshDriveSnapshotFromStorage();
    }
  });
}

function saveDriveSession(session: DriveSession | null): void {
  const prevSession = currentSnapshot.session;
  const prevAccount = currentSnapshot.account ?? readStoredAccount();
  const prevEmail = prevSession?.email ?? prevAccount?.email;
  const accountChanged = Boolean(
    session &&
      ((prevEmail && session.email && prevEmail !== session.email) ||
        (prevSession && !prevEmail && !session.email && prevSession.accessToken !== session.accessToken)),
  );
  if (!session || accountChanged) {
    lastKnownRemoteModifiedTime = null;
    lastSyncedContentSnapshot = null;
    consecutiveRateLimitErrors = 0;
    backoffUntilMs = 0;
    scheduledSyncCallbacks = null;
    if (!session) {
      localEditRevision = 0;
      syncedEditRevision = 0;
      firstDirtyAtMs = null;
      lastPushCompletedAtMs = 0;
      lastManualSyncAtMs = 0;
      if (driveSyncTimer) {
        clearTimeout(driveSyncTimer);
        driveSyncTimer = null;
      }
    }
  }

  if (!session) {
    removeStorageItem(SESSION_KEY);
    removeStorageItem(ACCOUNT_KEY);
    updateDriveSnapshot({
      session: null,
      account: null,
      needsReconnect: false,
      syncStatus: 'idle',
      pendingChanges: false,
      backoffUntil: null,
      error: null,
    });
    return;
  }

  writeStorageItem(SESSION_KEY, JSON.stringify(session));
  const nextAccount = mergeAccountWithSession(session, accountChanged ? null : prevAccount);
  saveDriveAccount(nextAccount);
  updateDriveSnapshot({
    session,
    account: nextAccount,
    needsReconnect: false,
    syncStatus: currentSnapshot.syncStatus,
    pendingChanges: isDriveLocalDirty(),
    backoffUntil: backoffUntilMs > Date.now() ? backoffUntilMs : null,
    error: null,
  });
}

export function preloadGoogleIdentityScript(): void {
  if (!isGoogleDriveConfigured()) return;
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  void loadGoogleIdentityScript().catch(() => {});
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
  prompt?: '' | 'consent' | 'select_account' | 'none';
  loginHint?: string;
  timeoutMs?: number;
}): Promise<DriveSession> {
  if (connectInFlight) return connectInFlight;

  const clientId = getGoogleClientId();
  if (!clientId) {
    throw new Error(
      'Google Client ID is not configured (missing VITE_GOOGLE_CLIENT_ID).',
    );
  }

  connectInFlight = (async () => {
    await loadGoogleIdentityScript();
    const oauth2 = (window as WindowWithGoogle).google?.accounts?.oauth2;
    if (!oauth2) {
      throw new Error('Google OAuth client is unavailable.');
    }

    const existing = getDriveSession();
    const remembered = getDriveAccount();
    const hint =
      opts?.prompt === 'select_account'
        ? opts?.loginHint
        : (opts?.loginHint ?? existing?.email ?? remembered?.email);
    const resolvedPrompt = opts?.prompt ?? (hint ? '' : 'select_account');

    const tokenResp = await new Promise<GoogleTokenResponse>((resolve, reject) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        fn();
      };
      if (resolvedPrompt === 'none') {
        timer = setTimeout(() => {
          finish(() => reject(new Error('Silent Google authorization timed out.')));
        }, opts?.timeoutMs ?? 8000);
      }

      const client = oauth2.initTokenClient({
        client_id: clientId,
        scope: DRIVE_SCOPE,
        ...(hint ? { login_hint: hint } : {}),
        callback: (resp) => {
          if (resp.error || !resp.access_token) {
            finish(() =>
              reject(new Error(resp.error_description || resp.error || 'Google sign-in failed.')),
            );
            return;
          }
          finish(() => resolve(resp));
        },
        error_callback: (err) => {
          finish(() =>
            reject(new Error(err.message || err.type || 'Google sign-in window closed.')),
          );
        },
      });
      client.requestAccessToken({
        prompt: resolvedPrompt,
        ...(hint ? { hint } : {}),
      });
    });

    const accessToken = tokenResp.access_token!;
    const expiresInSec = typeof tokenResp.expires_in === 'number' ? tokenResp.expires_in : 3600;
    const userInfo = await fetchDriveUser(accessToken);
    const prevMeta = existing ?? remembered;
    const isSameUser =
      !prevMeta?.email || !userInfo.email || prevMeta.email === userInfo.email;

    const session: DriveSession = {
      accessToken,
      expiresAt: Date.now() + expiresInSec * 1000,
      email: userInfo.email ?? (isSameUser ? prevMeta?.email : undefined),
      displayName: userInfo.displayName ?? (isSameUser ? prevMeta?.displayName : undefined),
      photoUrl: userInfo.photoUrl ?? (isSameUser ? prevMeta?.photoUrl : undefined),
      folderId: isSameUser ? prevMeta?.folderId : undefined,
      dataFileId: isSameUser ? prevMeta?.dataFileId : undefined,
    };
    saveDriveSession(session);
    return session;
  })().finally(() => {
    connectInFlight = null;
  });

  return connectInFlight;
}

export async function reconnectGoogleDrive(): Promise<DriveSession> {
  const account = getDriveAccount();
  return connectGoogleDrive(
    account?.email
      ? { prompt: '', loginHint: account.email }
      : { prompt: 'select_account' },
  );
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
    clearDriveAccessToken();
    throw new Error('Google Drive session expired. Please resume and try again.');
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
        clearDriveAccessToken();
        reject(new Error('Google Drive authorization expired. Please resume and try uploading again.'));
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

export class DriveHttpError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'DriveHttpError';
    this.status = status;
  }
}

const GOOGLE_WORKSPACE_PDF_EXPORT_MIMES = new Set([
  'application/vnd.google-apps.document',
  'application/vnd.google-apps.presentation',
  'application/vnd.google-apps.spreadsheet',
  'application/vnd.google-apps.drawing',
]);

export function isGoogleWorkspaceMime(mimeType?: string): boolean {
  return Boolean(mimeType && GOOGLE_WORKSPACE_PDF_EXPORT_MIMES.has(mimeType.toLowerCase()));
}

export function getDriveEmbedPreviewUrl(
  fileId: string,
  kind: 'file' | 'docs' | 'sheets' | 'slides' = 'file',
): string {
  const safeId = encodeURIComponent(fileId);
  switch (kind) {
    case 'docs':
      return `https://docs.google.com/document/d/${safeId}/preview`;
    case 'slides':
      return `https://docs.google.com/presentation/d/${safeId}/preview`;
    case 'sheets':
      return `https://docs.google.com/spreadsheets/d/${safeId}/preview`;
    default:
      return `https://drive.google.com/file/d/${safeId}/preview`;
  }
}

export async function fetchDriveFileContent(
  fileId: string,
  opts?: {
    mimeType?: string;
    onProgress?: (pct: number | null) => void;
    signal?: AbortSignal;
    requireExistingSession?: boolean;
  },
): Promise<{ blob: Blob; mimeType: string; exportedAsPdf: boolean }> {
  const session = opts?.requireExistingSession
    ? getDriveSession()
    : await getValidDriveSession();
  if (!session) {
    throw new DriveHttpError(
      'Google Drive session paused. Resume Google Drive to load this file.',
      401,
    );
  }

  const exportedAsPdf = isGoogleWorkspaceMime(opts?.mimeType);
  const url = exportedAsPdf
    ? `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/export?mimeType=application%2Fpdf`
    : `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`;

  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${session.accessToken}` },
    signal: opts?.signal,
  });
  if (res.status === 401) {
    clearDriveAccessToken();
    throw new DriveHttpError(
      'Google Drive authorization expired. Resume Google Drive and try again.',
      401,
    );
  }
  if (!res.ok) {
    throw new DriveHttpError(
      `Unable to download file from Google Drive (${res.status}).`,
      res.status,
    );
  }

  const responseMime =
    (exportedAsPdf ? 'application/pdf' : res.headers.get('Content-Type') || opts?.mimeType) ||
    'application/octet-stream';

  if (opts?.onProgress && res.body && typeof res.body.getReader === 'function') {
    const contentLength = Number(res.headers.get('Content-Length') || '0');
    const reader = res.body.getReader();
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    let loaded = 0;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        const copy = new Uint8Array(value.byteLength);
        copy.set(value);
        chunks.push(copy);
        loaded += value.byteLength;
        if (Number.isFinite(contentLength) && contentLength > 0) {
          opts.onProgress(Math.min(100, Math.round((loaded / contentLength) * 100)));
        } else {
          opts.onProgress(null);
        }
      }
    }

    opts.onProgress(100);
    return {
      blob: new Blob(chunks, { type: responseMime }),
      mimeType: responseMime,
      exportedAsPdf,
    };
  }

  const blob = await res.blob();
  const resolvedMime = exportedAsPdf ? 'application/pdf' : blob.type || responseMime;
  return {
    blob: blob.type === resolvedMime ? blob : new Blob([blob], { type: resolvedMime }),
    mimeType: resolvedMime,
    exportedAsPdf,
  };
}

export async function downloadDriveFileBlob(fileId: string): Promise<Blob> {
  const { blob } = await fetchDriveFileContent(fileId);
  return blob;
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
      clearDriveAccessToken();
      return [];
    }
    if (!res.ok) return [];
    const payload = (await res.json()) as { files?: { id: string }[] };
    return (payload.files ?? []).map((f) => f.id).filter(Boolean);
  } catch {
    return [];
  }
}

async function findDriveDataMeta(
  token: string,
  folderId: string,
  skipCache = false,
): Promise<{ fileId: string; modifiedTime: string | null } | null> {
  const existing = getDriveSession();
  if (!skipCache && existing?.dataFileId && existing.accessToken === token) {
    return { fileId: existing.dataFileId, modifiedTime: null };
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
      clearDriveAccessToken();
      return null;
    }
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      if (recordDriveBackoff(res.status, res.headers.get('Retry-After'), errText)) {
        throw new Error(`Google Drive rate limit (${res.status}). Backing off automatically.`);
      }
      continue;
    }
    const data = (await res.json()) as {
      files?: { id: string; name: string; modifiedTime?: string }[];
    };
    const found = data.files?.[0];
    if (found?.id) {
      if (existing && existing.accessToken === token) {
        saveDriveSession({ ...existing, dataFileId: found.id });
      }
      return { fileId: found.id, modifiedTime: found.modifiedTime ?? null };
    }
  }
  return null;
}

export async function findDriveDataFile(
  token: string,
  folderId: string,
  skipCache = false,
): Promise<string | null> {
  const meta = await findDriveDataMeta(token, folderId, skipCache);
  return meta?.fileId ?? null;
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
      clearDriveAccessToken();
      return { ok: false, error: 'Google Drive session expired.' };
    }
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      recordDriveBackoff(res.status, res.headers.get('Retry-After'), errText);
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

    clearDriveBackoff();
    // Fingerprint raw Drive content before local folder reconciliation so new items still push once.
    lastSyncedContentSnapshot = canonicalWorkspaceContent(validated.data);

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
  opts?: { force?: boolean },
): Promise<{ ok: true; fileId: string; skipped?: boolean } | { ok: false; error: string }> {
  const session = getDriveSession();
  if (!session) return { ok: false, error: 'Not connected' };

  const revAtStart = localEditRevision;
  const fingerprint = canonicalWorkspaceContent(data);

  if (
    !opts?.force &&
    session.dataFileId &&
    lastSyncedContentSnapshot !== null &&
    fingerprint === lastSyncedContentSnapshot
  ) {
    syncedEditRevision = Math.max(syncedEditRevision, revAtStart);
    const stillDirty = isDriveLocalDirty();
    firstDirtyAtMs = stillDirty ? (firstDirtyAtMs ?? Date.now()) : null;
    updateDriveSnapshot({
      syncStatus: stillDirty ? 'queued' : 'synced',
      pendingChanges: stillDirty,
      error: null,
    });
    return { ok: true, fileId: session.dataFileId, skipped: true };
  }

  if (!opts?.force && backoffUntilMs > Date.now()) {
    return {
      ok: false,
      error: 'Google Drive rate limit active. Retrying automatically shortly.',
    };
  }

  try {
    const folderId = await ensureStudyOSFolder(session.accessToken);
    const existingFileId = await findDriveDataFile(session.accessToken, folderId);

    if (
      !opts?.force &&
      existingFileId &&
      lastSyncedContentSnapshot !== null &&
      fingerprint === lastSyncedContentSnapshot
    ) {
      syncedEditRevision = Math.max(syncedEditRevision, revAtStart);
      const stillDirty = isDriveLocalDirty();
      firstDirtyAtMs = stillDirty ? (firstDirtyAtMs ?? Date.now()) : null;
      updateDriveSnapshot({
        syncStatus: stillDirty ? 'queued' : 'synced',
        pendingChanges: stillDirty,
        error: null,
      });
      return { ok: true, fileId: existingFileId, skipped: true };
    }

    updateDriveSnapshot({ syncStatus: 'syncing', error: null });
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
        clearDriveAccessToken();
        return { ok: false, error: 'Google Drive session expired.' };
      }
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        const backedOff = recordDriveBackoff(res.status, res.headers.get('Retry-After'), errText);
        const errMsg = backedOff
          ? `Google Drive rate limit hit (${res.status}). Backing off automatically.`
          : `Failed to update Drive backup (${res.status}).`;
        updateDriveSnapshot({
          syncStatus: 'error',
          error: errMsg,
          backoffUntil: backedOff ? backoffUntilMs : null,
          pendingChanges: isDriveLocalDirty(),
        });
        if (backedOff && isDriveLocalDirty() && scheduledSyncCallbacks) {
          scheduleDriveWorkspaceSync(
            scheduledSyncCallbacks.getData,
            scheduledSyncCallbacks.applyRemote,
          );
        }
        return { ok: false, error: errMsg };
      }
      try {
        const updated = (await res.json()) as { id?: string; modifiedTime?: string };
        if (updated.modifiedTime) lastKnownRemoteModifiedTime = updated.modifiedTime;
      } catch {
        /* ignore optional body */
      }
      clearDriveBackoff();
      lastSyncedContentSnapshot = fingerprint;
      lastPushCompletedAtMs = Date.now();
      syncedEditRevision = Math.max(syncedEditRevision, revAtStart);
      const stillDirty = isDriveLocalDirty();
      firstDirtyAtMs = stillDirty ? (firstDirtyAtMs ?? Date.now()) : null;
      updateDriveSnapshot({
        syncStatus: stillDirty ? 'queued' : 'synced',
        lastSyncedAt: new Date().toISOString(),
        pendingChanges: stillDirty,
        backoffUntil: null,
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
      clearDriveAccessToken();
      return { ok: false, error: 'Google Drive session expired.' };
    }
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      const backedOff = recordDriveBackoff(res.status, res.headers.get('Retry-After'), errText);
      const errMsg = backedOff
        ? `Google Drive rate limit hit (${res.status}). Backing off automatically.`
        : `Failed to create Drive backup (${res.status}).`;
      updateDriveSnapshot({
        syncStatus: 'error',
        error: errMsg,
        backoffUntil: backedOff ? backoffUntilMs : null,
        pendingChanges: isDriveLocalDirty(),
      });
      return { ok: false, error: errMsg };
    }
    const created = (await res.json()) as { id: string; modifiedTime?: string };
    if (created.modifiedTime) lastKnownRemoteModifiedTime = created.modifiedTime;
    clearDriveBackoff();
    lastSyncedContentSnapshot = fingerprint;
    lastPushCompletedAtMs = Date.now();
    syncedEditRevision = Math.max(syncedEditRevision, revAtStart);
    const stillDirty = isDriveLocalDirty();
    firstDirtyAtMs = stillDirty ? (firstDirtyAtMs ?? Date.now()) : null;
    const latest = getDriveSession();
    if (latest && latest.accessToken === session.accessToken) {
      saveDriveSession({ ...latest, folderId, dataFileId: created.id });
    }
    updateDriveSnapshot({
      syncStatus: stillDirty ? 'queued' : 'synced',
      lastSyncedAt: new Date().toISOString(),
      pendingChanges: stillDirty,
      backoffUntil: null,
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
  opts?: { delayMs?: number },
): void {
  if (!getDriveSession()) return;
  scheduledSyncCallbacks = { getData, applyRemote };

  const now = Date.now();
  if (firstDirtyAtMs === null) {
    firstDirtyAtMs = now;
  }

  const baseDelay = Math.max(250, opts?.delayMs ?? DRIVE_SYNC_DEBOUNCE_MS);
  const elapsedSinceFirstDirty = Math.max(0, now - firstDirtyAtMs);
  const rawDebounceDelay =
    elapsedSinceFirstDirty >= DRIVE_MAX_WAIT_MS
      ? 0
      : Math.min(baseDelay, Math.max(0, DRIVE_MAX_WAIT_MS - elapsedSinceFirstDirty));
  const cooldownRemain =
    lastPushCompletedAtMs > 0
      ? Math.max(0, lastPushCompletedAtMs + DRIVE_MIN_PUSH_INTERVAL_MS - now)
      : 0;
  const backoffRemain = backoffUntilMs > now ? backoffUntilMs - now : 0;
  const delay = Math.max(rawDebounceDelay, cooldownRemain, backoffRemain);

  if (driveSyncTimer) clearTimeout(driveSyncTimer);

  updateDriveSnapshot({
    pendingChanges: true,
    syncStatus:
      currentSnapshot.syncStatus === 'syncing'
        ? 'syncing'
        : backoffRemain > 0
          ? 'error'
          : 'queued',
  });

  driveSyncTimer = setTimeout(() => {
    driveSyncTimer = null;
    const cbs = scheduledSyncCallbacks;
    if (!cbs || !getDriveSession()) return;
    if (backoffUntilMs > Date.now()) {
      scheduleDriveWorkspaceSync(cbs.getData, cbs.applyRemote, opts);
      return;
    }
    const latest = cbs.getData();
    if (!latest) return;
    if (cbs.applyRemote) {
      void syncWorkspaceWithDrive({
        getData: cbs.getData,
        applyRemote: cbs.applyRemote,
        mode: 'auto',
        silent: true,
      });
    } else {
      void saveWorkspaceToDrive(latest);
    }
  }, delay);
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
    clearDriveAccessToken();
    throw new Error('Google Drive authorization expired. Please resume and try again.');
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
      clearDriveAccessToken();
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
      clearDriveAccessToken();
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
  throttled?: boolean;
  error?: string;
}

let driveSyncInFlight: Promise<DriveWorkspaceSyncResult> | null = null;

function sameWorkspaceContent(a: AppData, b: AppData): boolean {
  return canonicalWorkspaceContent(a) === canonicalWorkspaceContent(b);
}

async function fetchRemoteDataMeta(
  token: string,
  folderId: string,
): Promise<{ fileId: string; modifiedTime: string | null } | null> {
  const cachedId = getDriveSession()?.accessToken === token ? getDriveSession()?.dataFileId : undefined;
  if (cachedId) {
    try {
      const res = await fetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(cachedId)}?fields=id,modifiedTime,trashed`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
      if (res.status === 401) {
        clearDriveAccessToken();
        return null;
      }
      if (res.ok) {
        const meta = (await res.json()) as { id?: string; modifiedTime?: string; trashed?: boolean };
        if (meta.id && !meta.trashed) {
          return { fileId: meta.id, modifiedTime: meta.modifiedTime ?? null };
        }
      } else if (res.status !== 404) {
        const errText = await res.text().catch(() => '');
        if (recordDriveBackoff(res.status, res.headers.get('Retry-After'), errText)) {
          throw new Error(`Google Drive rate limit (${res.status}). Backing off automatically.`);
        }
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes('rate limit')) throw err;
    }
  }

  return findDriveDataMeta(token, folderId, true);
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
    if (!localData) {
      return { ok: true, action: 'noop' as const, addedMaterials: 0, totalMaterials: 0 };
    }

    const now = Date.now();
    if (backoffUntilMs > now && (opts.silent || mode === 'auto')) {
      if (opts.silent) {
        return {
          ok: true,
          action: 'noop' as const,
          throttled: true,
          addedMaterials: 0,
          totalMaterials: localData.studyMaterials.length,
        };
      }
      return {
        ok: false,
        throttled: true,
        error: 'Google Drive rate limit active. Retrying automatically shortly.',
      };
    }

    if (
      !opts.silent &&
      mode === 'auto' &&
      !isDriveLocalDirty() &&
      lastManualSyncAtMs > 0 &&
      now - lastManualSyncAtMs < DRIVE_MANUAL_SYNC_COOLDOWN_MS
    ) {
      return {
        ok: true,
        action: 'noop' as const,
        throttled: true,
        addedMaterials: 0,
        totalMaterials: localData.studyMaterials.length,
      };
    }

    if (!opts.silent) {
      lastManualSyncAtMs = now;
    }

    const revAtStart = localEditRevision;

    if (!opts.silent || isDriveLocalDirty()) {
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
          updateDriveSnapshot({
            syncStatus: isDriveLocalDirty() ? 'queued' : 'synced',
            pendingChanges: isDriveLocalDirty(),
            error: null,
          });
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
          syncedEditRevision = Math.max(syncedEditRevision, revAtStart);
          firstDirtyAtMs = isDriveLocalDirty() ? firstDirtyAtMs : null;
          if (reconciledAdded > 0) {
            const pushed = await saveWorkspaceToDrive(loaded.data);
            if (!pushed.ok) {
              return { ok: false, error: pushed.error };
            }
          } else {
            updateDriveSnapshot({
              syncStatus: isDriveLocalDirty() ? 'queued' : 'synced',
              lastSyncedAt: new Date().toISOString(),
              pendingChanges: isDriveLocalDirty(),
              backoffUntil: null,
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
            (hadKnownRemote && !isDriveLocalDirty())
          ) {
            await opts.applyRemote(remoteData);
            syncedEditRevision = Math.max(syncedEditRevision, revAtStart);
            firstDirtyAtMs = isDriveLocalDirty() ? firstDirtyAtMs : null;
            if (reconciledAdded > 0) {
              const pushed = await saveWorkspaceToDrive(remoteData);
              if (!pushed.ok) {
                return { ok: false, error: pushed.error };
              }
            } else {
              updateDriveSnapshot({
                syncStatus: isDriveLocalDirty() ? 'queued' : 'synced',
                lastSyncedAt: new Date().toISOString(),
                pendingChanges: isDriveLocalDirty(),
                backoffUntil: null,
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

          // First sync of a session (!hadKnownRemote) or concurrent local edits (isDriveLocalDirty()):
          // always merge rather than letting clock skew or newer empty local state overwrite Drive!
          const merged = mergeAppData(localData, remoteData);
          const localNeedsUpdate = !sameWorkspaceContent(localData, merged);
          const remoteNeedsPush =
            isDriveLocalDirty() ||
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

          syncedEditRevision = Math.max(syncedEditRevision, revAtStart);
          firstDirtyAtMs = isDriveLocalDirty() ? firstDirtyAtMs : null;
          updateDriveSnapshot({
            syncStatus: isDriveLocalDirty() ? 'queued' : 'synced',
            lastSyncedAt: new Date().toISOString(),
            pendingChanges: isDriveLocalDirty(),
            backoffUntil: null,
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

      if (isDriveLocalDirty() || mode === 'push') {
        const pushed = await saveWorkspaceToDrive(localData, { force: mode === 'push' });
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
        pendingChanges: false,
        backoffUntil: null,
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
      updateDriveSnapshot({
        syncStatus: 'error',
        error: msg,
        backoffUntil: backoffUntilMs > Date.now() ? backoffUntilMs : null,
      });
      return { ok: false, error: msg };
    }
  })().finally(() => {
    driveSyncInFlight = null;
    if (
      isDriveLocalDirty() &&
      getDriveSession() &&
      scheduledSyncCallbacks &&
      Date.now() >= backoffUntilMs
    ) {
      scheduleDriveWorkspaceSync(
        scheduledSyncCallbacks.getData,
        scheduledSyncCallbacks.applyRemote,
      );
    }
  });

  return driveSyncInFlight;
}

export function startDriveAutoSync(
  getData: () => AppData | null,
  applyRemote: (d: AppData) => Promise<void>,
): () => void {
  preloadGoogleIdentityScript();
  refreshDriveSnapshotFromStorage();

  let lastFocusCheck = 0;
  const runSilent = () => {
    refreshDriveSnapshotFromStorage();
    if (!getDriveSession()) return;
    if (backoffUntilMs > Date.now()) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    void syncWorkspaceWithDrive({ getData, applyRemote, mode: 'auto', silent: true });
  };

  const onVisibleOrFocus = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    const now = Date.now();
    if (now - lastFocusCheck < 5_000) return;
    lastFocusCheck = now;
    runSilent();
  };

  // Run an initial check on startup if already connected, then poll every 30s while visible.
  runSilent();
  const interval = setInterval(() => {
    if (typeof document === 'undefined' || document.visibilityState !== 'hidden') {
      runSilent();
    }
  }, DRIVE_POLL_INTERVAL_MS);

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
