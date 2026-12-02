import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDefaultData } from '@/data/defaults';
import { serialize } from './schema';
import {
  buildDriveMultipartRequest,
  getDriveSession,
  isDriveSessionValid,
  loadWorkspaceFromDrive,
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
