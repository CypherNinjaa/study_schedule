import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDefaultData } from '@/data/defaults';
import { serialize } from './schema';
import {
  buildDriveMultipartRequest,
  getDriveSession,
  isDriveSessionValid,
  listDriveFolderEntries,
  loadWorkspaceFromDrive,
  parseFolderUploadFiles,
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

describe('folder upload & cloud listing', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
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
