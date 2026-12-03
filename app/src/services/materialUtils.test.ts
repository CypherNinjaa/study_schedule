import { describe, expect, it } from 'vitest';
import {
  buildMaterialViewHash,
  classifyFileExtension,
  extractGoogleDriveUrlInfo,
  formatFileSize,
  getFileExtension,
  joinLocalPath,
  parseMaterialViewHash,
  resolveViewerMode,
  sortFolderEntries,
} from './materialUtils';

describe('getFileExtension', () => {
  it('extracts lowercase extensions across normal and uppercase names', () => {
    expect(getFileExtension('Syllabus.pdf')).toBe('pdf');
    expect(getFileExtension('LECTURE_03.PPTX')).toBe('pptx');
    expect(getFileExtension('folder/sub/Notes.tar.gz')).toBe('gz');
  });

  it('handles dotfiles and extensionless names cleanly', () => {
    expect(getFileExtension('README')).toBe('');
    expect(getFileExtension('.gitignore')).toBe('');
    expect(getFileExtension('trailing.')).toBe('');
  });
});

describe('classifyFileExtension', () => {
  it('opens PDF, images, web video, audio, and plain text in browser by default', () => {
    const pdf = classifyFileExtension('Syllabus.pdf');
    expect(pdf.category).toBe('pdf');
    expect(pdf.defaultAction).toBe('browser');
    expect(pdf.suggestedApps[0].id).toBe('browser-pdf');

    const img = classifyFileExtension('Architecture.PNG');
    expect(img.category).toBe('image');
    expect(img.defaultAction).toBe('browser');

    const mp4 = classifyFileExtension('Lecture1.mp4');
    expect(mp4.category).toBe('video');
    expect(mp4.defaultAction).toBe('browser');

    const mp3 = classifyFileExtension('Podcast.mp3');
    expect(mp3.category).toBe('audio');
    expect(mp3.defaultAction).toBe('browser');

    const txt = classifyFileExtension('summary.txt');
    expect(txt.category).toBe('text');
    expect(txt.defaultAction).toBe('browser');
  });

  it('recommends Microsoft PowerPoint for .ppt/.pptx files', () => {
    for (const file of ['Unit1.ppt', 'Week03_Slides.pptx']) {
      const cls = classifyFileExtension(file);
      expect(cls.category).toBe('presentation');
      expect(cls.defaultAction).toBe('ask-app');
      expect(cls.suggestedApps[0].name).toBe('Microsoft PowerPoint');
      expect(cls.suggestedApps[0].recommended).toBe(true);
      expect(cls.suggestedApps[0].action).toBe('system-open');
    }
  });

  it('recommends Microsoft Word and Excel for office documents', () => {
    const doc = classifyFileExtension('Lab_Report.docx');
    expect(doc.category).toBe('document');
    expect(doc.defaultAction).toBe('ask-app');
    expect(doc.suggestedApps[0].name).toBe('Microsoft Word');

    const xls = classifyFileExtension('Grades.xlsx');
    expect(xls.category).toBe('spreadsheet');
    expect(xls.defaultAction).toBe('ask-app');
    expect(xls.suggestedApps[0].name).toBe('Microsoft Excel');
  });

  it('recommends VLC for desktop videos, VS Code for code, and Archive manager for zips', () => {
    const mkv = classifyFileExtension('Recording.mkv');
    expect(mkv.defaultAction).toBe('ask-app');
    expect(mkv.suggestedApps[0].name).toBe('VLC Media Player');

    const py = classifyFileExtension('train_model.py');
    expect(py.category).toBe('code');
    expect(py.defaultAction).toBe('ask-app');
    expect(py.suggestedApps[0].name).toContain('VS Code');

    const ipynb = classifyFileExtension('Lab2.ipynb');
    expect(ipynb.category).toBe('code');
    expect(ipynb.defaultAction).toBe('ask-app');

    const zip = classifyFileExtension('Dataset.zip');
    expect(zip.category).toBe('archive');
    expect(zip.defaultAction).toBe('ask-app');
  });

  it('provides a clean fallback for unknown or extensionless files', () => {
    const bin = classifyFileExtension('data.custom');
    expect(bin.category).toBe('other');
    expect(bin.label).toBe('CUSTOM File');
    expect(bin.defaultAction).toBe('ask-app');

    const plain = classifyFileExtension('Makefile');
    expect(plain.category).toBe('other');
    expect(plain.label).toBe('File');
  });
});

describe('joinLocalPath', () => {
  it('joins Windows paths with backslashes and strips trailing separators', () => {
    expect(joinLocalPath('D:\\Study\\Data Science Notes\\', ['Unit 1', 'Slides.pptx'])).toBe(
      'D:\\Study\\Data Science Notes\\Unit 1\\Slides.pptx',
    );
    expect(joinLocalPath('C:\\Notes', ['Syllabus.pdf'])).toBe('C:\\Notes\\Syllabus.pdf');
  });

  it('joins POSIX paths with forward slashes', () => {
    expect(joinLocalPath('/Users/vikash/notes/', ['unit1', 'notes.md'])).toBe(
      '/Users/vikash/notes/unit1/notes.md',
    );
  });

  it('returns null when basePath is empty or missing', () => {
    expect(joinLocalPath(undefined, ['a.pdf'])).toBeNull();
    expect(joinLocalPath('   ', ['a.pdf'])).toBeNull();
  });
});

describe('sortFolderEntries', () => {
  const sample = [
    { kind: 'file' as const, name: 'Week2.pptx', size: 2048, lastModified: 200 },
    { kind: 'directory' as const, name: 'Unit 2' },
    { kind: 'file' as const, name: 'Syllabus.pdf', size: 512, lastModified: 500 },
    { kind: 'directory' as const, name: 'Unit 1' },
    { kind: 'file' as const, name: 'Lab.docx', size: 4096, lastModified: 100 },
  ];

  it('always groups directories before files and sorts directories alphabetically', () => {
    const byName = sortFolderEntries(sample, 'name');
    expect(byName.map((e) => e.name)).toEqual([
      'Unit 1',
      'Unit 2',
      'Lab.docx',
      'Syllabus.pdf',
      'Week2.pptx',
    ]);
  });

  it('sorts files by type, modified timestamp, and size while keeping folders first', () => {
    const byType = sortFolderEntries(sample, 'type');
    expect(byType.map((e) => e.name)).toEqual([
      'Unit 1',
      'Unit 2',
      'Lab.docx',
      'Syllabus.pdf',
      'Week2.pptx',
    ]);

    const byMod = sortFolderEntries(sample, 'modified');
    expect(byMod.map((e) => e.name)).toEqual([
      'Unit 1',
      'Unit 2',
      'Syllabus.pdf',
      'Week2.pptx',
      'Lab.docx',
    ]);

    const bySize = sortFolderEntries(sample, 'size');
    expect(bySize.map((e) => e.name)).toEqual([
      'Unit 1',
      'Unit 2',
      'Lab.docx',
      'Week2.pptx',
      'Syllabus.pdf',
    ]);
  });
});

describe('formatFileSize', () => {
  it('formats B, KB, MB, GB cleanly', () => {
    expect(formatFileSize(undefined)).toBe('');
    expect(formatFileSize(500)).toBe('500 B');
    expect(formatFileSize(2048)).toBe('2.0 KB');
    expect(formatFileSize(5 * 1024 * 1024)).toBe('5.0 MB');
  });
});

describe('extractGoogleDriveUrlInfo', () => {
  it('extracts file IDs and kinds for Google Drive, Docs, Slides, and Sheets URLs', () => {
    expect(
      extractGoogleDriveUrlInfo('https://drive.google.com/file/d/1AbCDefGhIJkLmNoPqRsTuVwXyZ/view?usp=sharing'),
    ).toEqual({ fileId: '1AbCDefGhIJkLmNoPqRsTuVwXyZ', kind: 'file' });

    expect(
      extractGoogleDriveUrlInfo('https://drive.google.com/open?id=1AbCDefGhIJkLmNoPqRsTuVwXyZ'),
    ).toEqual({ fileId: '1AbCDefGhIJkLmNoPqRsTuVwXyZ', kind: 'file' });

    expect(
      extractGoogleDriveUrlInfo('https://docs.google.com/document/d/1DocIdAbCdEfGhIjKl/edit'),
    ).toEqual({ fileId: '1DocIdAbCdEfGhIjKl', kind: 'docs' });

    expect(
      extractGoogleDriveUrlInfo('https://docs.google.com/presentation/u/0/d/1SlideIdAbCdEfGhIj/present'),
    ).toEqual({ fileId: '1SlideIdAbCdEfGhIj', kind: 'slides' });

    expect(
      extractGoogleDriveUrlInfo('https://docs.google.com/spreadsheets/d/1SheetIdAbCdEfGhIj/edit#gid=0'),
    ).toEqual({ fileId: '1SheetIdAbCdEfGhIj', kind: 'sheets' });
  });

  it('ignores Google Drive folder URLs and non-Drive URLs', () => {
    expect(
      extractGoogleDriveUrlInfo('https://drive.google.com/drive/folders/1AbCDefGhIJkLmNoPqRs'),
    ).toBeNull();
    expect(extractGoogleDriveUrlInfo('https://www.youtube.com/watch?v=dQw4w9WgXcQ')).toBeNull();
    expect(extractGoogleDriveUrlInfo('not a valid url')).toBeNull();
  });
});

describe('resolveViewerMode', () => {
  it('maps extensions and MIME types to in-app viewer modes', () => {
    expect(resolveViewerMode('Notes.pdf')).toBe('pdf');
    expect(resolveViewerMode('Untitled', 'application/pdf')).toBe('pdf');
    expect(resolveViewerMode('Diagram.webp')).toBe('image');
    expect(resolveViewerMode('Lecture.mp4')).toBe('video');
    expect(resolveViewerMode('Podcast.mp3')).toBe('audio');
    expect(resolveViewerMode('Textbook.epub')).toBe('epub');
    expect(resolveViewerMode('Analysis.ipynb')).toBe('text');
    expect(resolveViewerMode('Dataset.csv')).toBe('text');
    expect(resolveViewerMode('Slides.pptx')).toBe('office');
    expect(resolveViewerMode('Google Doc', 'application/vnd.google-apps.document')).toBe('office');
    expect(resolveViewerMode('Lecture.mkv')).toBe('unsupported');
    expect(resolveViewerMode('Archive.zip')).toBe('unsupported');
  });
});

describe('material view hash helpers', () => {
  it('builds and parses material ID and standalone Drive viewer hashes', () => {
    const matHash = buildMaterialViewHash({ materialId: 'mat_123' });
    expect(matHash).toBe('#/materials?view=mat_123');
    expect(parseMaterialViewHash(matHash)).toEqual({
      materialId: 'mat_123',
      driveFileId: undefined,
      fileName: undefined,
      mimeType: undefined,
      driveLinkKind: undefined,
    });

    const driveHash = buildMaterialViewHash({
      driveFileId: 'drv_999',
      fileName: 'Unit 2.pdf',
      mimeType: 'application/pdf',
    });
    expect(parseMaterialViewHash(driveHash)).toEqual({
      materialId: undefined,
      driveFileId: 'drv_999',
      fileName: 'Unit 2.pdf',
      mimeType: 'application/pdf',
      driveLinkKind: undefined,
    });

    expect(parseMaterialViewHash('#/materials')).toBeNull();
    expect(parseMaterialViewHash('#/tasks?view=123')).toBeNull();
  });
});
