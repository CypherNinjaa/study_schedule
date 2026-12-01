import type { MaterialType } from '@/types';

export type AppAction = 'browser' | 'system-open' | 'web-viewer';

export interface AppSuggestion {
  id: string;
  name: string;
  subtitle: string;
  recommended?: boolean;
  action: AppAction;
  webUrl?: string;
}

export type FileCategory =
  | 'pdf'
  | 'presentation'
  | 'document'
  | 'spreadsheet'
  | 'image'
  | 'video'
  | 'audio'
  | 'text'
  | 'code'
  | 'ebook'
  | 'archive'
  | 'other';

export interface FileClassification {
  ext: string;
  category: FileCategory;
  materialType: MaterialType;
  label: string;
  color: string;
  defaultAction: 'browser' | 'ask-app';
  suggestedApps: AppSuggestion[];
}

export type FolderSortKey = 'name' | 'type' | 'modified' | 'size';

export function formatFileSize(bytes?: number): string {
  if (bytes === undefined || bytes === null || Number.isNaN(bytes) || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(1)} MB`;
  const gb = mb / 1024;
  return `${gb.toFixed(2)} GB`;
}

export function getFileExtension(fileName: string): string {
  const base = fileName.trim().split(/[\\/]/).pop() ?? '';
  const dotIdx = base.lastIndexOf('.');
  // Ignore leading dotfiles like `.gitignore` and filenames without an extension
  if (dotIdx <= 0 || dotIdx === base.length - 1) return '';
  return base.slice(dotIdx + 1).toLowerCase();
}

export function stripFileExtension(fileName: string): string {
  const ext = getFileExtension(fileName);
  if (!ext) return fileName;
  return fileName.slice(0, fileName.length - ext.length - 1);
}

const PRESENTATION_EXTS = new Set(['ppt', 'pptx', 'pps', 'ppsx', 'odp', 'key']);
const DOCUMENT_EXTS = new Set(['doc', 'docx', 'odt', 'rtf']);
const SPREADSHEET_EXTS = new Set(['xls', 'xlsx', 'ods']);
const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'bmp']);
const BROWSER_VIDEO_EXTS = new Set(['mp4', 'webm', 'ogv']);
const DESKTOP_VIDEO_EXTS = new Set(['mkv', 'avi', 'mov', 'wmv']);
const AUDIO_EXTS = new Set(['mp3', 'wav', 'm4a', 'aac', 'ogg', 'flac']);
const TEXT_EXTS = new Set(['txt', 'md', 'json', 'csv', 'html', 'htm', 'xml', 'log']);
const CODE_EXTS = new Set([
  'py',
  'js',
  'ts',
  'tsx',
  'jsx',
  'java',
  'c',
  'cpp',
  'h',
  'cs',
  'go',
  'rs',
  'sql',
  'ipynb',
  'r',
]);
const EBOOK_EXTS = new Set(['epub', 'mobi']);
const ARCHIVE_EXTS = new Set(['zip', 'rar', '7z', 'tar', 'gz']);

export function classifyFileExtension(fileName: string): FileClassification {
  const ext = getFileExtension(fileName);

  if (ext === 'pdf') {
    return {
      ext,
      category: 'pdf',
      materialType: 'pdf',
      label: 'PDF Document',
      color: '#ef4444',
      defaultAction: 'browser',
      suggestedApps: [
        {
          id: 'browser-pdf',
          name: 'Browser PDF Viewer',
          subtitle: 'Opens instantly in a new browser tab',
          recommended: true,
          action: 'browser',
        },
        {
          id: 'system-pdf',
          name: 'System Default PDF App',
          subtitle: 'Download / open with Adobe Acrobat or Edge',
          action: 'system-open',
        },
      ],
    };
  }

  if (PRESENTATION_EXTS.has(ext)) {
    return {
      ext,
      category: 'presentation',
      materialType: 'other',
      label: 'Presentation',
      color: '#ea580c',
      defaultAction: 'ask-app',
      suggestedApps: [
        {
          id: 'powerpoint',
          name: 'Microsoft PowerPoint',
          subtitle: 'Download & click Open file to launch in PowerPoint',
          recommended: true,
          action: 'system-open',
        },
        {
          id: 'libreoffice-impress',
          name: 'LibreOffice Impress',
          subtitle: 'Open slides with your installed desktop suite',
          action: 'system-open',
        },
        {
          id: 'powerpoint-web',
          name: 'PowerPoint for the Web',
          subtitle: 'Open Microsoft 365 web editor in a new tab',
          action: 'web-viewer',
          webUrl: 'https://www.office.com/launch/powerpoint',
        },
      ],
    };
  }

  if (DOCUMENT_EXTS.has(ext)) {
    return {
      ext,
      category: 'document',
      materialType: 'other',
      label: 'Document',
      color: '#2563eb',
      defaultAction: 'ask-app',
      suggestedApps: [
        {
          id: 'ms-word',
          name: 'Microsoft Word',
          subtitle: 'Download & click Open file to launch in Word',
          recommended: true,
          action: 'system-open',
        },
        {
          id: 'libreoffice-writer',
          name: 'LibreOffice Writer',
          subtitle: 'Open document with your installed desktop suite',
          action: 'system-open',
        },
        {
          id: 'word-web',
          name: 'Word for the Web',
          subtitle: 'Open Microsoft 365 web editor in a new tab',
          action: 'web-viewer',
          webUrl: 'https://www.office.com/launch/word',
        },
      ],
    };
  }

  if (SPREADSHEET_EXTS.has(ext)) {
    return {
      ext,
      category: 'spreadsheet',
      materialType: 'other',
      label: 'Spreadsheet',
      color: '#16a34a',
      defaultAction: 'ask-app',
      suggestedApps: [
        {
          id: 'ms-excel',
          name: 'Microsoft Excel',
          subtitle: 'Download & click Open file to launch in Excel',
          recommended: true,
          action: 'system-open',
        },
        {
          id: 'libreoffice-calc',
          name: 'LibreOffice Calc',
          subtitle: 'Open workbook in your desktop spreadsheet app',
          action: 'system-open',
        },
      ],
    };
  }

  if (IMAGE_EXTS.has(ext)) {
    return {
      ext,
      category: 'image',
      materialType: 'image',
      label: 'Image',
      color: '#0ea5e9',
      defaultAction: 'browser',
      suggestedApps: [
        {
          id: 'browser-image',
          name: 'Browser Image Viewer',
          subtitle: 'Preview high-res diagram directly in browser',
          recommended: true,
          action: 'browser',
        },
        {
          id: 'system-image',
          name: 'System Default Viewer',
          subtitle: 'Download & open in Windows Photos / Preview',
          action: 'system-open',
        },
      ],
    };
  }

  if (BROWSER_VIDEO_EXTS.has(ext)) {
    return {
      ext,
      category: 'video',
      materialType: 'video',
      label: 'Video',
      color: '#6366f1',
      defaultAction: 'browser',
      suggestedApps: [
        {
          id: 'browser-video',
          name: 'Browser Video Player',
          subtitle: 'Stream video directly inside a browser tab',
          recommended: true,
          action: 'browser',
        },
        {
          id: 'vlc-video',
          name: 'VLC Media Player',
          subtitle: 'Download & open with desktop media player',
          action: 'system-open',
        },
      ],
    };
  }

  if (DESKTOP_VIDEO_EXTS.has(ext)) {
    return {
      ext,
      category: 'video',
      materialType: 'video',
      label: 'Video',
      color: '#6366f1',
      defaultAction: 'ask-app',
      suggestedApps: [
        {
          id: 'vlc-desktop-video',
          name: 'VLC Media Player',
          subtitle: 'Recommended for MKV / AVI / MOV containers',
          recommended: true,
          action: 'system-open',
        },
        {
          id: 'try-browser-video',
          name: 'Try Browser Player',
          subtitle: 'Attempt direct playback in a browser tab',
          action: 'browser',
        },
      ],
    };
  }

  if (AUDIO_EXTS.has(ext)) {
    return {
      ext,
      category: 'audio',
      materialType: 'audio',
      label: 'Audio',
      color: '#a855f7',
      defaultAction: 'browser',
      suggestedApps: [
        {
          id: 'browser-audio',
          name: 'Browser Audio Player',
          subtitle: 'Listen directly in a browser tab',
          recommended: true,
          action: 'browser',
        },
        {
          id: 'system-audio',
          name: 'System Default Player',
          subtitle: 'Download & open in desktop audio app',
          action: 'system-open',
        },
      ],
    };
  }

  if (TEXT_EXTS.has(ext)) {
    return {
      ext,
      category: 'text',
      materialType: 'other',
      label: 'Text / Notes',
      color: '#14b8a6',
      defaultAction: 'browser',
      suggestedApps: [
        {
          id: 'browser-text',
          name: 'Browser Viewer',
          subtitle: 'Read text, markdown or CSV directly in browser',
          recommended: true,
          action: 'browser',
        },
        {
          id: 'vscode-notepad',
          name: 'VS Code / Notepad',
          subtitle: 'Download & edit in your desktop text editor',
          action: 'system-open',
        },
      ],
    };
  }

  if (CODE_EXTS.has(ext)) {
    return {
      ext,
      category: 'code',
      materialType: 'other',
      label: 'Code / Notebook',
      color: '#06b6d4',
      defaultAction: 'ask-app',
      suggestedApps: [
        {
          id: 'vscode-ide',
          name: 'VS Code / Default IDE',
          subtitle: 'Download & open in your code editor or Jupyter',
          recommended: true,
          action: 'system-open',
        },
        {
          id: 'browser-raw-text',
          name: 'View Raw Text in Browser',
          subtitle: 'Inspect source file directly in a browser tab',
          action: 'browser',
        },
      ],
    };
  }

  if (EBOOK_EXTS.has(ext)) {
    return {
      ext,
      category: 'ebook',
      materialType: 'other',
      label: 'eBook',
      color: '#8b5cf6',
      defaultAction: 'ask-app',
      suggestedApps: [
        {
          id: 'calibre-ebook',
          name: 'Calibre / System eBook Reader',
          subtitle: 'Download & open with your desktop eBook reader',
          recommended: true,
          action: 'system-open',
        },
      ],
    };
  }

  if (ARCHIVE_EXTS.has(ext)) {
    return {
      ext,
      category: 'archive',
      materialType: 'other',
      label: 'Archive',
      color: '#78716c',
      defaultAction: 'ask-app',
      suggestedApps: [
        {
          id: 'archive-explorer',
          name: 'File Explorer / 7-Zip',
          subtitle: 'Download & extract with your archive manager',
          recommended: true,
          action: 'system-open',
        },
      ],
    };
  }

  return {
    ext,
    category: 'other',
    materialType: 'other',
    label: ext ? `${ext.toUpperCase()} File` : 'File',
    color: '#64748b',
    defaultAction: 'ask-app',
    suggestedApps: [
      {
        id: 'system-default',
        name: 'System Default App',
        subtitle: 'Download & click Open file to launch default app',
        recommended: true,
        action: 'system-open',
      },
      {
        id: 'try-browser',
        name: 'Try Opening in Browser',
        subtitle: 'Attempt rendering directly in a new tab',
        action: 'browser',
      },
    ],
  };
}

export function joinLocalPath(basePath: string | undefined, segments: string[]): string | null {
  const trimmed = basePath?.trim();
  if (!trimmed) return null;
  const sep = trimmed.includes('\\') || /^[a-zA-Z]:/.test(trimmed) ? '\\' : '/';
  const cleanedBase = trimmed.replace(/[\\/]+$/, '');
  const cleanedSegments = segments.map((s) => s.replace(/^[\\/]+|[\\/]+$/g, '')).filter(Boolean);
  if (cleanedSegments.length === 0) return cleanedBase;
  return `${cleanedBase}${sep}${cleanedSegments.join(sep)}`;
}

export function sortFolderEntries<
  T extends { kind: 'file' | 'directory'; name: string; size?: number; lastModified?: number },
>(entries: T[], sortBy: FolderSortKey): T[] {
  const compareNames = (a: string, b: string) =>
    a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

  return [...entries].sort((a, b) => {
    if (a.kind !== b.kind) {
      return a.kind === 'directory' ? -1 : 1;
    }
    if (a.kind === 'directory') {
      return compareNames(a.name, b.name);
    }
    if (sortBy === 'type') {
      const extCmp = getFileExtension(a.name).localeCompare(getFileExtension(b.name));
      return extCmp !== 0 ? extCmp : compareNames(a.name, b.name);
    }
    if (sortBy === 'modified') {
      const modCmp = (b.lastModified ?? 0) - (a.lastModified ?? 0);
      return modCmp !== 0 ? modCmp : compareNames(a.name, b.name);
    }
    if (sortBy === 'size') {
      const sizeCmp = (b.size ?? 0) - (a.size ?? 0);
      return sizeCmp !== 0 ? sizeCmp : compareNames(a.name, b.name);
    }
    return compareNames(a.name, b.name);
  });
}
