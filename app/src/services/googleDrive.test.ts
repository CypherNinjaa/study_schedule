import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDefaultData } from '@/data/defaults';
import { serialize } from './schema';
import {
  DRIVE_SYNC_DEBOUNCE_MS,
  DriveHttpError,
  buildDriveMultipartRequest,
  connectGoogleDrive,
  disconnectGoogleDrive,
  fetchDriveFileContent,
  getDriveAccount,
  getDriveEmbedPreviewUrl,
  getDriveSession,
  getDriveStateSnapshot,
  isDriveLocalDirty,
  isDriveSessionValid,
  listDriveFolderEntries,
  loadWorkspaceFromDrive,
  markDriveLocalDirty,
  parseFolderUploadFiles,
  reconcileDriveFolderMaterials,
  reconnectGoogleDrive,
  refreshDriveSnapshotFromStorage,
  resetDriveSyncState,
  saveWorkspaceToDrive,
  scheduleDriveWorkspaceSync,
  syncWorkspaceWithDrive,
  uploadFolderToDrive,
  type DriveSession,
} from './googleDrive';

describe('isDriveSessionValid', () => {
  it('returns true only when token exists and expires beyond the 60s buffer', () => {
    const now = 1_000_000;
    const valid: DriveSession = {
      accessToken: 'ya29.test',
      expiresAt: now + 120_000,
    };
    const expiringSoon: DriveSession = {
      accessToken: 'ya29.test',
      expiresAt: now + 30_000,
    };
    const emptyToken: DriveSession = {
      accessToken: '',
      expiresAt: now + 300_000,
    };

    expect(isDriveSessionValid(valid, now)).toBe(true);
    expect(isDriveSessionValid(expiringSoon, now)).toBe(false);
    expect(isDriveSessionValid(emptyToken, now)).toBe(false);
    expect(isDriveSessionValid(null, now)).toBe(false);
  });

  it('safely returns null in non-browser environment', () => {
    expect(getDriveSession()).toBeNull();
  });
});

describe('buildDriveMultipartRequest', () => {
  it('builds a valid multipart/related request body containing JSON metadata and file payload', async () => {
    const payload = new Blob(['Hello StudyOS'], { type: 'text/plain' });
    const { body, contentType } = buildDriveMultipartRequest(
      { name: 'Notes.txt', parents: ['folder-123'] },
      payload,
      'test_boundary',
    );

    expect(contentType).toBe('multipart/related; boundary=test_boundary');
    const text = await body.text();
    expect(text).toContain('--test_boundary\r\nContent-Type: application/json; charset=UTF-8');
    expect(text).toContain('"name":"Notes.txt"');
    expect(text).toContain('"parents":["folder-123"]');
    expect(text).toContain('Content-Type: text/plain');
    expect(text).toContain('Hello StudyOS');
    expect(text.endsWith('\r\n--test_boundary--')).toBe(true);
  });
});

describe('loadWorkspaceFromDrive', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('unwraps parseJSON cleanly and restores a serialized returning-user workspace', async () => {
    const sample = createDefaultData();
    sample.profile.name = 'Vikash';
    sample.profile.onboarded = true;
    sample.xp.entries = [
      {
        id: 'xp-1',
        date: '2026-12-02',
        at: '2026-12-02T10:00:00.000Z',
        source: 'study_session',
        refKey: 'study:1',
        amount: 10662,
        label: 'Focus session',
      },
    ];

    const jsonText = serialize(sample);
    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const u = String(input);
      if (u.includes('StudyOS%20Materials')) {
        return new Response(JSON.stringify({ files: [{ id: 'folder-1', name: 'StudyOS Materials' }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (u.includes('productivity-data.json')) {
        return new Response(JSON.stringify({ files: [{ id: 'data-1', name: 'productivity-data.json' }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (u.includes('/files/data-1?alt=media')) {
        return new Response(jsonText, { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response('{}', { status: 404 });
    });

    vi.stubGlobal('fetch', mockFetch);

    const res = await loadWorkspaceFromDrive({
      accessToken: 'ya29.test',
      expiresAt: Date.now() + 3600_000,
      email: 'vikash@example.com',
    });

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.fileId).toBe('data-1');
      expect(res.data?.profile.name).toBe('Vikash');
      expect(res.data?.profile.onboarded).toBe(true);
      expect(res.data?.xp.total).toBe(10662);
    }
  });
});

function stubSessionWindow(session: DriveSession) {
  const store = new Map<string, string>([['pos:gdrive-session', JSON.stringify(session)]]);
  vi.stubGlobal('window', {
    sessionStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    },
  });
}

describe('folder upload & cloud listing', () => {
  afterEach(() => {
    resetDriveSyncState();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('parses webkitRelativePath subfolders and filters system junk', () => {
    const mk = (name: string, rel: string, size = 100) => {
      const f = new File(['x'], name, { type: 'application/pdf' });
      Object.defineProperty(f, 'webkitRelativePath', { value: rel });
      Object.defineProperty(f, 'size', { value: size });
      return f;
    };

    const parsed = parseFolderUploadFiles([
      mk('desktop.ini', 'Data Science/desktop.ini', 20),
      mk('Syllabus.pdf', 'Data Science/Syllabus.pdf', 500),
      mk('Slides.pptx', 'Data Science/Unit 1/Week 2/Slides.pptx', 900),
    ]);

    expect(parsed.rootFolderName).toBe('Data Science');
    expect(parsed.items).toHaveLength(2);
    expect(parsed.totalSize).toBe(1400);
    expect(parsed.items[0].subDirs).toEqual([]);
    expect(parsed.items[1].subDirs).toEqual(['Unit 1', 'Week 2']);
    expect(parsed.items[1].fileName).toBe('Slides.pptx');
  });

  it('creates nested Drive folders once and uploads each file into its parent folder', async () => {
    stubSessionWindow({ accessToken: 'ya29.folder', expiresAt: Date.now() + 3600_000 });

    let seq = 1;
    const createdFolders: { name: string; parent: string; id: string }[] = [];
    const uploadedParents: string[] = [];

    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const u = String(input);
      const method = init?.method || 'GET';
      if (u.includes('StudyOS%20Materials')) {
        return new Response(JSON.stringify({ files: [{ id: 'studyos-root', name: 'StudyOS Materials' }] }), {
          status: 200,
        });
      }
      if (u.includes('/drive/v3/files?q=')) {
        return new Response(JSON.stringify({ files: [] }), { status: 200 });
      }
      if (u.endsWith('/drive/v3/files?fields=id') && method === 'POST') {
        const meta = JSON.parse(String(init?.body || '{}')) as { name: string; parents: string[] };
        const id = `dir-${seq++}`;
        createdFolders.push({ name: meta.name, parent: meta.parents[0], id });
        return new Response(JSON.stringify({ id }), { status: 200 });
      }
      if (u.includes('/upload/drive/v3/files?uploadType=multipart') && init?.body) {
        const bodyText = await (init.body as Blob).text();
        uploadedParents.push(bodyText);
        return new Response(JSON.stringify({ id: `file-${seq++}` }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', mockFetch);

    const mk = (name: string, rel: string) => {
      const f = new File(['hello'], name, { type: 'text/plain' });
      Object.defineProperty(f, 'webkitRelativePath', { value: rel });
      return f;
    };

    const progressEvents: number[] = [];
    const result = await uploadFolderToDrive(
      [
        mk('Syllabus.txt', 'ML Notes/Syllabus.txt'),
        mk('Deck1.txt', 'ML Notes/Unit 1/Deck1.txt'),
        mk('Deck2.txt', 'ML Notes/Unit 1/Deck2.txt'),
      ],
      { onProgress: (p) => progressEvents.push(p.pct) },
    );

    expect(result.name).toBe('ML Notes');
    expect(result.fileCount).toBe(3);
    // Created `ML Notes` under `studyos-root`, and `Unit 1` under `ML Notes` (cached for Deck2!)
    expect(createdFolders.map((f) => f.name)).toEqual(['ML Notes', 'Unit 1']);
    expect(progressEvents).toEqual([33, 67, 100]);
    expect(uploadedParents).toHaveLength(3);
  });

  it('lists Drive folder entries separating subdirectories and files', async () => {
    stubSessionWindow({ accessToken: 'ya29.list', expiresAt: Date.now() + 3600_000 });

    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            files: [
              {
                id: 'sub-1',
                name: 'Unit 1',
                mimeType: 'application/vnd.google-apps.folder',
                modifiedTime: '2026-12-02T10:00:00.000Z',
              },
              {
                id: 'f-1',
                name: 'Notes.pdf',
                mimeType: 'application/pdf',
                size: '2048',
                modifiedTime: '2026-12-02T11:00:00.000Z',
                webViewLink: 'https://drive.google.com/file/d/f-1/view',
              },
            ],
          }),
          { status: 200 },
        ),
      ),
    );

    const listed = await listDriveFolderEntries('root-folder-id');
    expect(listed.status).toBe('ok');
    expect(listed.entries).toHaveLength(2);
    expect(listed.entries[0]).toMatchObject({ id: 'sub-1', name: 'Unit 1', kind: 'directory' });
    expect(listed.entries[1]).toMatchObject({
      id: 'f-1',
      name: 'Notes.pdf',
      kind: 'file',
      size: 2048,
    });
  });
});

describe('reconcileDriveFolderMaterials & cross-device syncWorkspaceWithDrive', () => {
  afterEach(() => {
    resetDriveSyncState();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('discovers uploaded Drive files & folders while skipping JSON, existing materials, and tombstones', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const u = String(input);
        if (u.includes('StudyOS%20Materials')) {
          return new Response(
            JSON.stringify({ files: [{ id: 'folder-root', name: 'StudyOS Materials' }] }),
            { status: 200 },
          );
        }
        if (u.includes('folder-root')) {
          return new Response(
            JSON.stringify({
              files: [
                { id: 'json-1', name: 'productivity-data.json', mimeType: 'application/json' },
                { id: 'd-already', name: 'Existing.pdf', mimeType: 'application/pdf', size: '1024' },
                { id: 'd-tomb-drive', name: 'Removed.pdf', mimeType: 'application/pdf', size: '500' },
                { id: 'd-tomb-synth', name: 'Removed2.pdf', mimeType: 'application/pdf', size: '500' },
                { id: 'd-new-pdf', name: 'Unit1-Notes.pdf', mimeType: 'application/pdf', size: '4096' },
                {
                  id: 'd-new-dir',
                  name: 'Data Science Folder',
                  mimeType: 'application/vnd.google-apps.folder',
                },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response('{}', { status: 404 });
      }),
    );

    const data = createDefaultData('2026-12-03T10:00:00.000Z');
    data.studyMaterials = [
      {
        id: 'mat_existing',
        title: 'Existing',
        description: '',
        type: 'pdf',
        subjectId: null,
        topicId: null,
        tags: [],
        cloudProvider: 'gdrive',
        driveFileId: 'd-already',
        createdAt: '2026-12-03T09:00:00.000Z',
        lastOpenedAt: null,
      },
    ];
    data.deletedMaterialIds = {
      'drive:d-tomb-drive': '2026-12-03T09:30:00.000Z',
      mat_drv_d_tomb_unused: '2026-12-03T09:30:00.000Z',
      'mat_drv_d-tomb-synth': '2026-12-03T09:30:00.000Z',
    };

    const res = await reconcileDriveFolderMaterials('ya29.test', data);
    expect(res.addedCount).toBe(2);
    expect(res.data.studyMaterials.map((m) => [m.driveFileId, m.type, m.title])).toEqual([
      ['d-already', 'pdf', 'Existing'],
      ['d-new-pdf', 'pdf', 'Unit1-Notes'],
      ['d-new-dir', 'folder', 'Data Science Folder'],
    ]);
  });

  it('merges PC uploaded materials onto Phone even when Phone has a newer lastUpdated timestamp', async () => {
    stubSessionWindow({ accessToken: 'ya29.phone', expiresAt: Date.now() + 3600_000 });

    const pcRemote = createDefaultData('2026-12-03T10:00:00.000Z');
    pcRemote.profile.onboarded = true;
    pcRemote.lastUpdated = '2026-12-03T10:05:00.000Z';
    pcRemote.studyMaterials = [
      {
        id: 'mat_pc_pdf',
        title: 'Lecture Slides',
        description: 'Uploaded from PC',
        type: 'pdf',
        subjectId: null,
        topicId: null,
        tags: ['ds'],
        cloudProvider: 'gdrive',
        driveFileId: 'drv_pc_1',
        fileName: 'Lecture Slides.pdf',
        createdAt: '2026-12-03T10:04:00.000Z',
        lastOpenedAt: null,
      },
    ];

    const phoneLocal = createDefaultData('2026-12-03T12:00:00.000Z');
    phoneLocal.profile.onboarded = true;
    phoneLocal.lastUpdated = '2026-12-03T12:00:00.000Z'; // NEWER than remote!
    phoneLocal.studyMaterials = [];

    let currentLocal = phoneLocal;
    let patchedJsonOnDrive: string | null = null;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const u = String(input);
        const method = init?.method || 'GET';
        if (u.includes('StudyOS%20Materials')) {
          return new Response(
            JSON.stringify({ files: [{ id: 'folder-root', name: 'StudyOS Materials' }] }),
            { status: 200 },
          );
        }
        if (u.includes('productivity-data.json')) {
          return new Response(
            JSON.stringify({
              files: [{ id: 'data-1', name: 'productivity-data.json', modifiedTime: '2026-12-03T10:05:00.000Z' }],
            }),
            { status: 200 },
          );
        }
        if (u.includes('/files/data-1?fields=id,modifiedTime')) {
          return new Response(
            JSON.stringify({ id: 'data-1', modifiedTime: '2026-12-03T10:05:00.000Z' }),
            { status: 200 },
          );
        }
        if (u.includes('/files/data-1?alt=media')) {
          return new Response(serialize(pcRemote), { status: 200 });
        }
        if (u.includes('folder-root')) {
          return new Response(
            JSON.stringify({
              files: [
                { id: 'drv_pc_1', name: 'Lecture Slides.pdf', mimeType: 'application/pdf', size: '2048' },
                { id: 'drv_pc_dir', name: 'ML Folder', mimeType: 'application/vnd.google-apps.folder' },
              ],
            }),
            { status: 200 },
          );
        }
        if (u.includes('/upload/drive/v3/files/data-1') && method === 'PATCH') {
          patchedJsonOnDrive = String(init?.body || '');
          return new Response(
            JSON.stringify({ id: 'data-1', modifiedTime: '2026-12-03T12:01:00.000Z' }),
            { status: 200 },
          );
        }
        return new Response('{}', { status: 404 });
      }),
    );

    const res = await syncWorkspaceWithDrive({
      getData: () => currentLocal,
      applyRemote: async (d) => {
        currentLocal = d;
      },
      mode: 'auto',
    });

    expect(res.ok).toBe(true);
    expect(res.totalMaterials).toBe(2);
    expect(currentLocal.studyMaterials.map((m) => m.driveFileId)).toEqual(['drv_pc_1', 'drv_pc_dir']);
    expect(patchedJsonOnDrive).toContain('drv_pc_dir');
    expect(patchedJsonOnDrive).toContain('drv_pc_1');
  });

  it('reconciles uploaded Drive folder contents on manual pull (Restore from Drive) even when JSON lacked them', async () => {
    stubSessionWindow({ accessToken: 'ya29.restore', expiresAt: Date.now() + 3600_000 });

    const remoteEmptyMats = createDefaultData('2026-12-03T10:00:00.000Z');
    remoteEmptyMats.profile.onboarded = true;
    remoteEmptyMats.studyMaterials = [];

    let currentLocal = createDefaultData('2026-12-03T11:00:00.000Z');
    currentLocal.profile.onboarded = true;
    let pushedToDrive = false;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const u = String(input);
        const method = init?.method || 'GET';
        if (u.includes('StudyOS%20Materials')) {
          return new Response(
            JSON.stringify({ files: [{ id: 'folder-root', name: 'StudyOS Materials' }] }),
            { status: 200 },
          );
        }
        if (u.includes('productivity-data.json')) {
          return new Response(
            JSON.stringify({
              files: [{ id: 'data-1', name: 'productivity-data.json', modifiedTime: '2026-12-03T10:00:00.000Z' }],
            }),
            { status: 200 },
          );
        }
        if (u.includes('/files/data-1?fields=id,modifiedTime')) {
          return new Response(
            JSON.stringify({ id: 'data-1', modifiedTime: '2026-12-03T10:00:00.000Z' }),
            { status: 200 },
          );
        }
        if (u.includes('/files/data-1?alt=media')) {
          return new Response(serialize(remoteEmptyMats), { status: 200 });
        }
        if (u.includes('folder-root')) {
          return new Response(
            JSON.stringify({
              files: [
                { id: 'drv_orphan_1', name: 'Syllabus.pdf', mimeType: 'application/pdf', size: '5120' },
                { id: 'drv_orphan_dir', name: 'PYQ Folder', mimeType: 'application/vnd.google-apps.folder' },
              ],
            }),
            { status: 200 },
          );
        }
        if (u.includes('/upload/drive/v3/files/data-1') && method === 'PATCH') {
          pushedToDrive = true;
          return new Response(
            JSON.stringify({ id: 'data-1', modifiedTime: '2026-12-03T11:05:00.000Z' }),
            { status: 200 },
          );
        }
        return new Response('{}', { status: 404 });
      }),
    );

    const res = await syncWorkspaceWithDrive({
      getData: () => currentLocal,
      applyRemote: async (d) => {
        currentLocal = d;
      },
      mode: 'pull',
      forceReconcileMaterials: true,
    });

    expect(res.ok).toBe(true);
    expect(res.action).toBe('pulled');
    expect(res.addedMaterials).toBe(2);
    expect(res.totalMaterials).toBe(2);
    expect(currentLocal.studyMaterials.map((m) => m.title)).toEqual(['Syllabus', 'PYQ Folder']);
    expect(pushedToDrive).toBe(true);
  });
});

describe('Google Drive anti-flooding safeguards', () => {
  afterEach(() => {
    vi.useRealTimers();
    resetDriveSyncState();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('coalesces 10 rapid edits into a single Drive PATCH after debounce', async () => {
    vi.useFakeTimers({ now: 1_764_700_000_000 });
    stubSessionWindow({
      accessToken: 'ya29.burst',
      expiresAt: Date.now() + 3600_000,
      folderId: 'folder-root',
      dataFileId: 'data-1',
    });

    let patchCount = 0;
    const data = createDefaultData('2026-12-03T10:00:00.000Z');
    data.profile.onboarded = true;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const u = String(input);
        const method = init?.method || 'GET';
        if (u.includes('/upload/drive/v3/files/data-1') && method === 'PATCH') {
          patchCount += 1;
          return new Response(
            JSON.stringify({ id: 'data-1', modifiedTime: new Date(Date.now()).toISOString() }),
            { status: 200 },
          );
        }
        return new Response('{}', { status: 404 });
      }),
    );

    for (let i = 0; i < 10; i++) {
      data.profile.name = `User ${i}`;
      markDriveLocalDirty();
      scheduleDriveWorkspaceSync(() => data);
      await vi.advanceTimersByTimeAsync(300);
    }

    expect(patchCount).toBe(0);
    expect(getDriveStateSnapshot().syncStatus).toBe('queued');

    await vi.advanceTimersByTimeAsync(DRIVE_SYNC_DEBOUNCE_MS + 100);
    expect(patchCount).toBe(1);
    expect(isDriveLocalDirty()).toBe(false);
  });

  it('skips redundant PATCH uploads when workspace content fingerprint is unchanged', async () => {
    stubSessionWindow({
      accessToken: 'ya29.dedup',
      expiresAt: Date.now() + 3600_000,
      folderId: 'folder-root',
      dataFileId: 'data-1',
    });

    let patchCount = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const u = String(input);
        const method = init?.method || 'GET';
        if (u.includes('/upload/drive/v3/files/data-1') && method === 'PATCH') {
          patchCount += 1;
          return new Response(
            JSON.stringify({ id: 'data-1', modifiedTime: '2026-12-03T10:01:00.000Z' }),
            { status: 200 },
          );
        }
        return new Response('{}', { status: 404 });
      }),
    );

    const data = createDefaultData('2026-12-03T10:00:00.000Z');
    const first = await saveWorkspaceToDrive(data);
    expect(first.ok).toBe(true);
    expect(patchCount).toBe(1);

    const identicalWithNewerStamp = { ...data, lastUpdated: '2026-12-03T23:59:59.000Z' };
    const second = await saveWorkspaceToDrive(identicalWithNewerStamp);
    expect(second).toMatchObject({ ok: true, fileId: 'data-1', skipped: true });
    expect(patchCount).toBe(1);
  });

  it('preserves dirty state if edits happen while a Drive upload is in flight', async () => {
    stubSessionWindow({
      accessToken: 'ya29.inflight',
      expiresAt: Date.now() + 3600_000,
      folderId: 'folder-root',
      dataFileId: 'data-1',
    });

    let releasePatch: (() => void) | undefined;
    const patchGate = new Promise<void>((res) => {
      releasePatch = res;
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const u = String(input);
        if (u.includes('/upload/drive/v3/files/data-1') && init?.method === 'PATCH') {
          await patchGate;
          return new Response(
            JSON.stringify({ id: 'data-1', modifiedTime: '2026-12-03T10:02:00.000Z' }),
            { status: 200 },
          );
        }
        return new Response('{}', { status: 404 });
      }),
    );

    const data = createDefaultData('2026-12-03T10:00:00.000Z');
    markDriveLocalDirty();
    const inFlight = saveWorkspaceToDrive(data);

    // Wait a tick so fetch starts, then record another edit before upload resolves.
    await new Promise((r) => setTimeout(r, 10));
    markDriveLocalDirty();
    releasePatch?.();

    const res = await inFlight;
    expect(res.ok).toBe(true);
    expect(isDriveLocalDirty()).toBe(true);
    expect(getDriveStateSnapshot().pendingChanges).toBe(true);
    expect(getDriveStateSnapshot().syncStatus).toBe('queued');
  });

  it('activates exponential backoff on HTTP 429 and skips silent sync calls until cooldown ends', async () => {
    vi.useFakeTimers({ now: 1_764_700_000_000 });
    stubSessionWindow({
      accessToken: 'ya29.backoff',
      expiresAt: Date.now() + 3600_000,
      folderId: 'folder-root',
      dataFileId: 'data-1',
    });

    let fetchCalls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        fetchCalls += 1;
        return new Response('Rate Limit Exceeded', {
          status: 429,
          headers: { 'Retry-After': '12' },
        });
      }),
    );

    const data = createDefaultData('2026-12-03T10:00:00.000Z');
    const failed = await saveWorkspaceToDrive(data);
    expect(failed.ok).toBe(false);
    expect(fetchCalls).toBe(1);
    expect((getDriveStateSnapshot().backoffUntil ?? 0) >= Date.now() + 11_000).toBe(true);

    const skippedDuringBackoff = await syncWorkspaceWithDrive({
      getData: () => data,
      applyRemote: async () => {},
      mode: 'auto',
      silent: true,
    });
    expect(skippedDuringBackoff).toMatchObject({ ok: true, action: 'noop', throttled: true });
    expect(fetchCalls).toBe(1);
  });

  it('throttles repeated manual sync clicks within cooldown when workspace is clean', async () => {
    vi.useFakeTimers({ now: 1_764_700_000_000 });
    stubSessionWindow({
      accessToken: 'ya29.cooldown',
      expiresAt: Date.now() + 3600_000,
      folderId: 'folder-root',
      dataFileId: 'data-1',
    });

    const remoteData = createDefaultData('2026-12-03T10:00:00.000Z');
    remoteData.profile.onboarded = true;
    let currentLocal = structuredClone(remoteData);
    let fetchCalls = 0;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        fetchCalls += 1;
        const u = String(input);
        if (u.includes('/files/data-1?fields=id,modifiedTime')) {
          return new Response(
            JSON.stringify({ id: 'data-1', modifiedTime: '2026-12-03T10:00:00.000Z', trashed: false }),
            { status: 200 },
          );
        }
        if (u.includes('/files/data-1?alt=media')) {
          return new Response(serialize(remoteData), { status: 200 });
        }
        if (u.includes('StudyOS%20Materials') || u.includes('folder-root')) {
          return new Response(JSON.stringify({ files: [] }), { status: 200 });
        }
        return new Response('{}', { status: 404 });
      }),
    );

    const first = await syncWorkspaceWithDrive({
      getData: () => currentLocal,
      applyRemote: async (d) => {
        currentLocal = d;
      },
      mode: 'auto',
      silent: false,
    });
    expect(first.ok).toBe(true);
    const callsAfterFirst = fetchCalls;
    expect(callsAfterFirst).toBeGreaterThan(0);

    await vi.advanceTimersByTimeAsync(500);
    const second = await syncWorkspaceWithDrive({
      getData: () => currentLocal,
      applyRemote: async (d) => {
        currentLocal = d;
      },
      mode: 'auto',
      silent: false,
    });
    expect(second).toMatchObject({ ok: true, action: 'noop', throttled: true });
    expect(fetchCalls).toBe(callsAfterFirst);
  });
});

function createStorageMock(initial?: [string, string][]) {
  const map = new Map<string, string>(initial);
  return {
    map,
    storage: {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v);
      },
      removeItem: (k: string) => {
        map.delete(k);
      },
    },
  };
}

describe('persistent Google Drive auth, account memory & file fetching', () => {
  afterEach(() => {
    resetDriveSyncState();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('migrates valid sessionStorage token into localStorage and remembers DriveAccount', () => {
    const validSession: DriveSession = {
      accessToken: 'ya29.legacy',
      expiresAt: Date.now() + 3600_000,
      email: 'vikash@example.com',
      displayName: 'Vikash',
      folderId: 'folder-abc',
    };
    const localMock = createStorageMock();
    const sessionMock = createStorageMock([['pos:gdrive-session', JSON.stringify(validSession)]]);
    vi.stubGlobal('window', {
      localStorage: localMock.storage,
      sessionStorage: sessionMock.storage,
    });

    const loaded = getDriveSession();
    expect(loaded?.accessToken).toBe('ya29.legacy');
    expect(localMock.map.has('pos:gdrive-session')).toBe(true);
    expect(sessionMock.map.has('pos:gdrive-session')).toBe(false);
    expect(getDriveAccount()).toMatchObject({
      email: 'vikash@example.com',
      displayName: 'Vikash',
      folderId: 'folder-abc',
    });
  });

  it('preserves DriveAccount and sets needsReconnect when stored access token expires', () => {
    const expiredSession: DriveSession = {
      accessToken: 'ya29.old',
      expiresAt: Date.now() - 10_000,
      email: 'vikash@example.com',
      displayName: 'Vikash',
      folderId: 'folder-1',
      dataFileId: 'data-1',
    };
    const localMock = createStorageMock([['pos:gdrive-session', JSON.stringify(expiredSession)]]);
    vi.stubGlobal('window', { localStorage: localMock.storage });

    expect(getDriveSession()).toBeNull();
    expect(localMock.map.has('pos:gdrive-session')).toBe(false);
    expect(getDriveAccount()).toMatchObject({
      email: 'vikash@example.com',
      displayName: 'Vikash',
      folderId: 'folder-1',
      dataFileId: 'data-1',
    });

    refreshDriveSnapshotFromStorage();
    const snap = getDriveStateSnapshot();
    expect(snap.session).toBeNull();
    expect(snap.needsReconnect).toBe(true);
    expect(snap.account?.email).toBe('vikash@example.com');
  });

  it('keeps DriveAccount on HTTP 401 expiry and clears both only on explicit disconnect', async () => {
    const activeSession: DriveSession = {
      accessToken: 'ya29.revoked',
      expiresAt: Date.now() + 3600_000,
      email: 'vikash@example.com',
      displayName: 'Vikash',
      folderId: 'folder-1',
    };
    const localMock = createStorageMock([['pos:gdrive-session', JSON.stringify(activeSession)]]);
    vi.stubGlobal('window', { localStorage: localMock.storage });
    refreshDriveSnapshotFromStorage();

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('Unauthorized', { status: 401 })),
    );

    await expect(
      fetchDriveFileContent('file-1', { requireExistingSession: true }),
    ).rejects.toMatchObject({
      name: 'DriveHttpError',
      status: 401,
    });

    expect(getDriveSession()).toBeNull();
    expect(getDriveAccount()?.email).toBe('vikash@example.com');
    expect(getDriveStateSnapshot().needsReconnect).toBe(true);

    disconnectGoogleDrive();
    expect(getDriveAccount()).toBeNull();
    expect(getDriveStateSnapshot().needsReconnect).toBe(false);
  });

  it('passes login_hint and silent prompt when reconnecting a remembered account, and omits hint on switch', async () => {
    const localMock = createStorageMock([
      [
        'pos:gdrive-account',
        JSON.stringify({
          email: 'vikash@example.com',
          displayName: 'Vikash',
          connectedAt: '2026-12-03T10:00:00.000Z',
        }),
      ],
    ]);

    const initConfigs: Array<{ login_hint?: string }> = [];
    const requestOpts: Array<{ prompt?: string; hint?: string }> = [];

    vi.stubGlobal('import', undefined);
    vi.stubGlobal('document', {
      querySelector: () => null,
      head: { appendChild: vi.fn() },
    });
    vi.stubGlobal('window', {
      localStorage: localMock.storage,
      google: {
        accounts: {
          oauth2: {
            initTokenClient: (cfg: {
              login_hint?: string;
              callback: (resp: { access_token?: string; expires_in?: number }) => void;
            }) => {
              initConfigs.push({ login_hint: cfg.login_hint });
              return {
                requestAccessToken: (opts: { prompt?: string; hint?: string } = {}) => {
                  requestOpts.push(opts);
                  cfg.callback({ access_token: 'ya29.fresh', expires_in: 3600 });
                },
              };
            },
          },
        },
      },
    });
    vi.stubEnv('VITE_GOOGLE_CLIENT_ID', 'test-client-id.apps.googleusercontent.com');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({ user: { emailAddress: 'vikash@example.com', displayName: 'Vikash' } }),
          { status: 200 },
        ),
      ),
    );

    const resumed = await reconnectGoogleDrive();
    expect(resumed.accessToken).toBe('ya29.fresh');
    expect(initConfigs[0]).toEqual({ login_hint: 'vikash@example.com' });
    expect(requestOpts[0]).toEqual({ prompt: '', hint: 'vikash@example.com' });

    await connectGoogleDrive({ prompt: 'select_account' });
    expect(initConfigs[1]).toEqual({ login_hint: undefined });
    expect(requestOpts[1]).toEqual({ prompt: 'select_account' });
  });

  it('builds /preview embed URLs and exports Google Workspace files as PDF', async () => {
    expect(getDriveEmbedPreviewUrl('abc123')).toBe('https://drive.google.com/file/d/abc123/preview');
    expect(getDriveEmbedPreviewUrl('doc1', 'docs')).toBe(
      'https://docs.google.com/document/d/doc1/preview',
    );
    expect(getDriveEmbedPreviewUrl('slide1', 'slides')).toBe(
      'https://docs.google.com/presentation/d/slide1/preview',
    );
    expect(getDriveEmbedPreviewUrl('sheet1', 'sheets')).toBe(
      'https://docs.google.com/spreadsheets/d/sheet1/preview',
    );

    const localMock = createStorageMock([
      [
        'pos:gdrive-session',
        JSON.stringify({ accessToken: 'ya29.ok', expiresAt: Date.now() + 3600_000 }),
      ],
    ]);
    vi.stubGlobal('window', { localStorage: localMock.storage });

    const requestedUrls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const u = String(input);
        requestedUrls.push(u);
        if (u.includes('missing-id')) {
          return new Response('Not Found', { status: 404 });
        }
        return new Response(new Uint8Array([37, 80, 68, 70]), {
          status: 200,
          headers: { 'Content-Type': 'application/pdf' },
        });
      }),
    );

    const exported = await fetchDriveFileContent('gdoc-1', {
      mimeType: 'application/vnd.google-apps.presentation',
      requireExistingSession: true,
    });
    expect(exported.exportedAsPdf).toBe(true);
    expect(exported.mimeType).toBe('application/pdf');
    expect(requestedUrls[0]).toContain('/files/gdoc-1/export?mimeType=application%2Fpdf');

    const rawPdf = await fetchDriveFileContent('pdf-1', {
      mimeType: 'application/pdf',
      requireExistingSession: true,
    });
    expect(rawPdf.exportedAsPdf).toBe(false);
    expect(requestedUrls[1]).toContain('/files/pdf-1?alt=media');

    await expect(
      fetchDriveFileContent('missing-id', { requireExistingSession: true }),
    ).rejects.toBeInstanceOf(DriveHttpError);
  });
});
