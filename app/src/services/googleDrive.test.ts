import { describe, expect, it } from 'vitest';
import {
  buildDriveMultipartRequest,
  getDriveSession,
  isDriveSessionValid,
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
