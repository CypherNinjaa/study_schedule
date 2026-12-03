import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Cloud,
  Copy,
  Download,
  ExternalLink,
  FileQuestion,
  Loader2,
  Maximize,
  Maximize2,
  Minimize2,
  MoreHorizontal,
  Music,
  RefreshCw,
  RotateCw,
  Search,
  WrapText,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { getCategoryIcon } from '@/components/materials/categoryIcons';
import type { OpenWithTarget } from '@/components/materials/OpenWithModal';
import type { MaterialViewerTarget } from '@/components/materials/viewerTypes';
import { GoogleMark } from '@/components/ui/GoogleMark';
import {
  downloadFileHandle,
  ensureHandleReadPermission,
} from '@/services/fileStorage';
import { getCachedDriveFile, putCachedDriveFile } from '@/services/driveFileCache';
import {
  downloadDriveFileBlob,
  DriveHttpError,
  fetchDriveFileContent,
  getDriveEmbedPreviewUrl,
  getDriveServerSnapshot,
  getDriveStateSnapshot,
  isGoogleWorkspaceMime,
  reconnectGoogleDrive,
  subscribeDriveState,
} from '@/services/googleDrive';
import {
  buildMaterialViewHash,
  classifyFileExtension,
  formatFileSize,
  getFileExtension,
  resolveViewerMode,
} from '@/services/materialUtils';
import { useFeedbackStore } from '@/store/useFeedbackStore';
import { cn } from '@/utils/misc';

const LazyMaterialPdfViewer = lazy(() => import('./MaterialPdfViewer'));

type LoadedContent =
  | {
      kind: 'pdf';
      arrayBuffer: ArrayBuffer;
      blob: Blob;
      fileName: string;
      mimeType: string;
      fromCache: boolean;
    }
  | {
      kind: 'epub';
      arrayBuffer: ArrayBuffer;
      blob: Blob;
      fileName: string;
      mimeType: string;
      fromCache: boolean;
    }
  | {
      kind: 'image';
      objectUrl: string;
      blob: Blob;
      fileName: string;
      mimeType: string;
      fromCache: boolean;
    }
  | {
      kind: 'video';
      objectUrl: string;
      blob: Blob;
      fileName: string;
      mimeType: string;
      fromCache: boolean;
    }
  | {
      kind: 'audio';
      objectUrl: string;
      blob: Blob;
      fileName: string;
      mimeType: string;
      fromCache: boolean;
    }
  | {
      kind: 'text';
      text: string;
      blob: Blob;
      fileName: string;
      mimeType: string;
      fromCache: boolean;
    }
  | {
      kind: 'embed';
      embedUrl: string;
      fileName: string;
      mimeType: string;
    }
  | {
      kind: 'unsupported';
      blob: Blob | null;
      fileName: string;
      mimeType: string;
      fromCache: boolean;
    };

type ViewerPhase = 'loading' | 'ready' | 'auth-required' | 'error';

function triggerBlobDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName || 'study-material';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 15_000);
}

/* ---------------------------------------------------------------- */
/* Sub-Viewers                                                      */
/* ---------------------------------------------------------------- */

function ImagePreviewPane({ src, alt }: { src: string; alt: string }) {
  const [fit, setFit] = useState(true);
  const [zoom, setZoom] = useState(100);
  const [rotation, setRotation] = useState(0);

  return (
    <div className="flex h-full min-h-0 flex-col bg-bg">
      <div className="flex items-center justify-end gap-1.5 border-b border-line bg-surface/95 px-3 py-2 text-xs">
        <button
          type="button"
          className="btn-icon h-7 w-7"
          onClick={() => {
            setFit(false);
            setZoom((z) => Math.max(25, z - 25));
          }}
          title="Zoom out"
          aria-label="Zoom out"
        >
          <ZoomOut size={14} />
        </button>
        <span className="min-w-[4.5ch] text-center font-medium tabular text-ink">
          {fit ? 'Fit' : `${zoom}%`}
        </span>
        <button
          type="button"
          className="btn-icon h-7 w-7"
          onClick={() => {
            setFit(false);
            setZoom((z) => Math.min(350, z + 25));
          }}
          title="Zoom in"
          aria-label="Zoom in"
        >
          <ZoomIn size={14} />
        </button>
        <button
          type="button"
          className={cn(
            'btn-outline btn-xs h-7 gap-1 px-2',
            fit && 'border-accent bg-accent-soft text-accent',
          )}
          onClick={() => {
            setFit(true);
            setZoom(100);
          }}
        >
          <Maximize size={12} /> Fit
        </button>
        <button
          type="button"
          className="btn-icon h-7 w-7"
          onClick={() => setRotation((r) => (r + 90) % 360)}
          title="Rotate 90°"
          aria-label="Rotate 90 degrees"
        >
          <RotateCw size={14} />
        </button>
      </div>

      <div className="flex flex-1 items-center justify-center overflow-auto bg-elevated/60 p-4 sm:p-8">
        <img
          src={src}
          alt={alt}
          className={cn(
            'rounded-md shadow-xl transition-transform duration-150 select-none',
            fit && 'max-h-full max-w-full object-contain',
          )}
          style={{
            transform: `${fit ? '' : `scale(${zoom / 100}) `}rotate(${rotation}deg)`.trim(),
            transformOrigin: 'center center',
          }}
        />
      </div>
    </div>
  );
}

function InlineEpubPane({ data }: { data: ArrayBuffer }) {
  const viewerRef = useRef<HTMLDivElement>(null);
  const renditionRef = useRef<{ prev: () => void; next: () => void; destroy: () => void } | null>(
    null,
  );
  const bookRef = useRef<{ destroy: () => void } | null>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const mountEl = viewerRef.current;
    if (!mountEl) return;
    let cancelled = false;
    setReady(false);
    setError(null);

    const init = async () => {
      try {
        const ePub = (await import('epubjs')).default;
        if (cancelled) return;
        const epubBook = ePub(data.slice(0));
        bookRef.current = epubBook as unknown as { destroy: () => void };

        const rendition = epubBook.renderTo(mountEl, {
          width: '100%',
          height: '100%',
          spread: 'none',
          flow: 'paginated',
        });
        renditionRef.current = rendition as unknown as {
          prev: () => void;
          next: () => void;
          destroy: () => void;
        };

        const isDark = document.documentElement.dataset.theme === 'dark';
        const fg = isDark ? '#e5e7eb' : '#1f2937';
        const bg = isDark ? '#131416' : '#fbfbf9';

        rendition.themes.default({
          body: {
            color: `${fg} !important`,
            'background-color': `${bg} !important`,
            'font-size': '17px !important',
            'line-height': '1.65 !important',
            padding: '24px !important',
            'max-width': '74ch !important',
            margin: '0 auto !important',
          },
          'p, li, span, div, h1, h2, h3, h4': {
            color: `${fg} !important`,
          },
        });

        await rendition.display();
        if (!cancelled) setReady(true);
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Unable to open EPUB file.');
        }
      }
    };

    void init();

    return () => {
      cancelled = true;
      try {
        renditionRef.current?.destroy();
      } catch {
        /* ignore */
      }
      try {
        bookRef.current?.destroy();
      } catch {
        /* ignore */
      }
      renditionRef.current = null;
      bookRef.current = null;
    };
  }, [data]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        renditionRef.current?.prev();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        renditionRef.current?.next();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  if (error) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-center">
        <div className="max-w-md rounded-card border border-danger/30 bg-surface p-5">
          <p className="text-sm font-semibold text-danger">Unable to render EPUB</p>
          <p className="mt-1 text-xs text-muted">{error}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="relative flex h-full min-h-0 flex-1 bg-bg">
      <button
        type="button"
        onClick={() => renditionRef.current?.prev()}
        className="absolute left-2 top-1/2 z-10 -translate-y-1/2 rounded-full border border-line bg-surface/90 p-2 text-ink shadow hover:bg-elevated"
        title="Previous page"
        aria-label="Previous page"
      >
        <ChevronLeft size={18} />
      </button>

      <div ref={viewerRef} className="h-full w-full flex-1 overflow-hidden" />

      <button
        type="button"
        onClick={() => renditionRef.current?.next()}
        className="absolute right-2 top-1/2 z-10 -translate-y-1/2 rounded-full border border-line bg-surface/90 p-2 text-ink shadow hover:bg-elevated"
        title="Next page"
        aria-label="Next page"
      >
        <ChevronRight size={18} />
      </button>

      {!ready && (
        <div className="absolute inset-0 flex items-center justify-center gap-2 bg-bg/90 text-xs text-muted">
          <Loader2 size={16} className="animate-spin text-accent" />
          <span>Loading EPUB chapter…</span>
        </div>
      )}
    </div>
  );
}

function parseCsvRows(raw: string, maxRows = 500): { rows: string[][]; truncated: boolean } {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (inQuotes) {
      if (ch === '"') {
        if (raw[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && raw[i + 1] === '\n') i += 1;
      row.push(cell);
      cell = '';
      if (row.some((v) => v.length > 0)) {
        rows.push(row);
      }
      row = [];
      if (rows.length >= maxRows) {
        return { rows, truncated: i < raw.length - 1 };
      }
    } else {
      cell += ch;
    }
  }

  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return { rows, truncated: false };
}

interface ParsedNotebookCell {
  cellType: string;
  source: string;
  outputs: string[];
}

function parseIpynbCells(raw: string): ParsedNotebookCell[] | null {
  try {
    const doc = JSON.parse(raw) as {
      cells?: Array<{
        cell_type?: string;
        source?: string | string[];
        outputs?: Array<{
          text?: string | string[];
          data?: Record<string, string | string[]>;
          ename?: string;
          evalue?: string;
        }>;
      }>;
    };
    if (!Array.isArray(doc?.cells)) return null;
    return doc.cells.map((c) => {
      const source = Array.isArray(c.source) ? c.source.join('') : String(c.source ?? '');
      const outputs: string[] = [];
      for (const out of c.outputs ?? []) {
        if (out.text) {
          outputs.push(Array.isArray(out.text) ? out.text.join('') : String(out.text));
        } else if (out.data?.['text/plain']) {
          const plain = out.data['text/plain'];
          outputs.push(Array.isArray(plain) ? plain.join('') : String(plain));
        } else if (out.ename || out.evalue) {
          outputs.push(`${out.ename || 'Error'}: ${out.evalue || ''}`);
        }
      }
      return { cellType: c.cell_type || 'code', source, outputs };
    });
  } catch {
    return null;
  }
}

function renderHighlightedSegments(text: string, query: string): React.ReactNode {
  const trimmed = query.trim();
  if (!trimmed) return text;

  const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const regex = new RegExp(`(${escaped})`, 'gi');
  const parts = text.split(regex);
  if (parts.length <= 1) return text;

  const lower = trimmed.toLowerCase();
  return parts.map((part, idx) =>
    part.toLowerCase() === lower ? (
      <mark key={idx} className="rounded bg-amber-400/35 px-0.5 text-ink">
        {part}
      </mark>
    ) : (
      part
    ),
  );
}

function TextPreviewPane({ text, fileName }: { text: string; fileName: string }) {
  const toast = useFeedbackStore((s) => s.toast);
  const ext = getFileExtension(fileName);
  const isCsv = ext === 'csv';
  const isJson = ext === 'json';
  const isIpynb = ext === 'ipynb';

  const [search, setSearch] = useState('');
  const [wrap, setWrap] = useState(true);
  const [fontSize, setFontSize] = useState(13);
  const [formatted, setFormatted] = useState(isCsv || isJson || isIpynb);

  const parsedCsv = useMemo(() => (isCsv && formatted ? parseCsvRows(text) : null), [isCsv, formatted, text]);
  const parsedNotebook = useMemo(
    () => (isIpynb && formatted ? parseIpynbCells(text) : null),
    [isIpynb, formatted, text],
  );

  const displayText = useMemo(() => {
    if (isJson && formatted) {
      try {
        return JSON.stringify(JSON.parse(text), null, 2);
      } catch {
        return text;
      }
    }
    return text;
  }, [isJson, formatted, text]);

  const matchCount = useMemo(() => {
    const q = search.trim();
    if (!q) return 0;
    const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const matches = displayText.match(new RegExp(escaped, 'gi'));
    return matches ? matches.length : 0;
  }, [displayText, search]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(displayText);
      toast({ kind: 'success', title: 'Copied text to clipboard' });
    } catch {
      toast({ kind: 'error', title: 'Clipboard access blocked' });
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-bg">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-surface/95 px-3 py-2 text-xs">
        <div className="relative min-w-0 flex-1 max-w-sm">
          <Search
            size={13}
            className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted"
          />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Find in file…"
            className="input h-7 pl-7 pr-16 text-xs"
          />
          {search.trim() && (
            <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[10px] tabular text-muted">
              {matchCount} match{matchCount === 1 ? '' : 'es'}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {(isCsv || isJson || isIpynb) && (
            <button
              type="button"
              onClick={() => setFormatted((v) => !v)}
              className={cn(
                'btn-outline btn-xs h-7 px-2',
                formatted && 'border-accent bg-accent-soft text-accent',
              )}
            >
              {formatted ? 'Formatted' : 'Raw'}
            </button>
          )}
          <button
            type="button"
            onClick={() => setWrap((w) => !w)}
            className={cn(
              'btn-outline btn-xs h-7 gap-1 px-2',
              wrap && 'border-accent bg-accent-soft text-accent',
            )}
            title="Toggle line wrap"
          >
            <WrapText size={12} /> Wrap
          </button>
          <button
            type="button"
            className="btn-outline btn-xs h-7 px-2"
            onClick={() => setFontSize((s) => Math.max(11, s - 1))}
            title="Smaller text"
          >
            A-
          </button>
          <button
            type="button"
            className="btn-outline btn-xs h-7 px-2"
            onClick={() => setFontSize((s) => Math.min(22, s + 1))}
            title="Larger text"
          >
            A+
          </button>
          <button
            type="button"
            className="btn-outline btn-xs h-7 gap-1 px-2"
            onClick={() => void handleCopy()}
          >
            <Copy size={12} /> Copy
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-auto p-3 sm:p-6">
        {parsedCsv && parsedCsv.rows.length > 0 ? (
          <div className="mx-auto max-w-6xl space-y-2">
            <div className="overflow-auto rounded-lg border border-line bg-surface">
              <table className="w-full border-collapse text-left" style={{ fontSize: `${fontSize}px` }}>
                <thead className="sticky top-0 bg-elevated text-xs font-semibold text-ink">
                  <tr>
                    {parsedCsv.rows[0].map((header, colIdx) => (
                      <th key={colIdx} className="border-b border-r border-line px-3 py-2 last:border-r-0">
                        {renderHighlightedSegments(header, search)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {parsedCsv.rows.slice(1).map((row, rowIdx) => (
                    <tr key={rowIdx} className="hover:bg-elevated/40">
                      {row.map((cell, colIdx) => (
                        <td
                          key={colIdx}
                          className="border-r border-line/60 px-3 py-1.5 text-ink last:border-r-0"
                        >
                          {renderHighlightedSegments(cell, search)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {parsedCsv.truncated && (
              <p className="text-[11px] text-muted">
                Showing first 500 rows. Switch to Raw or Download to inspect the full CSV.
              </p>
            )}
          </div>
        ) : parsedNotebook ? (
          <div className="mx-auto max-w-4xl space-y-3">
            {parsedNotebook.map((cell, idx) => (
              <div
                key={idx}
                className="overflow-hidden rounded-lg border border-line bg-surface"
              >
                <div className="flex items-center justify-between border-b border-line/60 bg-elevated/60 px-3 py-1 text-[10px] font-mono uppercase tracking-wider text-muted">
                  <span>
                    [{idx + 1}] {cell.cellType}
                  </span>
                </div>
                <pre
                  className={cn(
                    'p-3 font-mono text-ink overflow-x-auto',
                    wrap ? 'whitespace-pre-wrap break-words' : 'whitespace-pre',
                  )}
                  style={{ fontSize: `${fontSize}px` }}
                >
                  {renderHighlightedSegments(cell.source, search)}
                </pre>
                {cell.outputs.length > 0 && (
                  <div className="border-t border-line/60 bg-elevated/30 p-3">
                    <p className="mb-1 text-[10px] font-medium uppercase tracking-wider text-faint">
                      Output
                    </p>
                    <pre
                      className="whitespace-pre-wrap break-words font-mono text-muted"
                      style={{ fontSize: `${Math.max(11, fontSize - 1)}px` }}
                    >
                      {renderHighlightedSegments(cell.outputs.join('\n'), search)}
                    </pre>
                  </div>
                )}
              </div>
            ))}
          </div>
        ) : (
          <pre
            className={cn(
              'mx-auto max-w-5xl rounded-lg border border-line bg-surface p-4 sm:p-6 font-mono leading-relaxed text-ink',
              wrap ? 'whitespace-pre-wrap break-words' : 'whitespace-pre overflow-x-auto',
            )}
            style={{ fontSize: `${fontSize}px` }}
          >
            {renderHighlightedSegments(displayText, search)}
          </pre>
        )}
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- */
/* Main MaterialViewer Portal                                       */
/* ---------------------------------------------------------------- */

export function MaterialViewer({
  target,
  onClose,
  onOpenWith,
}: {
  target: MaterialViewerTarget | null;
  onClose: () => void;
  onOpenWith?: (target: OpenWithTarget) => void;
}) {
  const toast = useFeedbackStore((s) => s.toast);
  const driveState = useSyncExternalStore(
    subscribeDriveState,
    getDriveStateSnapshot,
    getDriveServerSnapshot,
  );

  const rootRef = useRef<HTMLDivElement>(null);
  const activeObjectUrlRef = useRef<string | null>(null);

  const [phase, setPhase] = useState<ViewerPhase>('loading');
  const [progress, setProgress] = useState<number | null>(null);
  const [errorMsg, setErrorMsg] = useState('');
  const [content, setContent] = useState<LoadedContent | null>(null);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [resumingAuth, setResumingAuth] = useState(false);

  const revokeActiveUrl = useCallback(() => {
    if (activeObjectUrlRef.current) {
      URL.revokeObjectURL(activeObjectUrlRef.current);
      activeObjectUrlRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (!target) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [target]);

  useEffect(() => {
    if (!target) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const otherModalOpen = Boolean(
        document.querySelector('[role="dialog"][aria-modal="true"]:not([data-viewer="material"])'),
      );
      if (otherModalOpen) return;
      e.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [target, onClose]);

  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  useEffect(() => {
    if (!target) {
      revokeActiveUrl();
      setContent(null);
      return;
    }

    let cancelled = false;
    const controller = new AbortController();
    const forceRefresh = refreshNonce > 0;

    revokeActiveUrl();
    setPhase('loading');
    setProgress(null);
    setErrorMsg('');
    setContent(null);

    const buildLoadedContent = async (
      blob: Blob,
      rawFileName: string,
      rawMimeType: string,
      fromCache: boolean,
      exportedAsPdf?: boolean,
    ): Promise<LoadedContent> => {
      const effectiveMime = exportedAsPdf ? 'application/pdf' : rawMimeType || blob.type || '';
      const effectiveName =
        exportedAsPdf && !rawFileName.toLowerCase().endsWith('.pdf')
          ? `${rawFileName}.pdf`
          : rawFileName;
      const mode = exportedAsPdf ? 'pdf' : resolveViewerMode(effectiveName, effectiveMime);

      if (mode === 'pdf') {
        const arrayBuffer = await blob.arrayBuffer();
        return {
          kind: 'pdf',
          arrayBuffer,
          blob,
          fileName: effectiveName,
          mimeType: effectiveMime,
          fromCache,
        };
      }

      if (mode === 'epub') {
        const arrayBuffer = await blob.arrayBuffer();
        return {
          kind: 'epub',
          arrayBuffer,
          blob,
          fileName: effectiveName,
          mimeType: effectiveMime,
          fromCache,
        };
      }

      if (mode === 'image' || mode === 'video' || mode === 'audio') {
        const objectUrl = URL.createObjectURL(blob);
        if (cancelled) {
          URL.revokeObjectURL(objectUrl);
        } else {
          activeObjectUrlRef.current = objectUrl;
        }
        return {
          kind: mode,
          objectUrl,
          blob,
          fileName: effectiveName,
          mimeType: effectiveMime,
          fromCache,
        };
      }

      if (mode === 'text') {
        const text = await blob.text();
        return {
          kind: 'text',
          text,
          blob,
          fileName: effectiveName,
          mimeType: effectiveMime,
          fromCache,
        };
      }

      return {
        kind: 'unsupported',
        blob,
        fileName: effectiveName,
        mimeType: effectiveMime,
        fromCache,
      };
    };

    const loadTarget = async () => {
      try {
        // 1. Local File System Access handle
        if (target.localHandle) {
          const perm = await ensureHandleReadPermission(target.localHandle, true);
          if (cancelled) return;
          if (perm !== 'granted') {
            setPhase('error');
            setErrorMsg('Allow read permission when prompted to preview this local file.');
            return;
          }
          const file = await target.localHandle.getFile();
          const loaded = await buildLoadedContent(
            file,
            target.fileName || file.name,
            target.mimeType || file.type || '',
            false,
          );
          if (cancelled) return;
          setContent(loaded);
          setPhase('ready');
          return;
        }

        // 2. Pasted Google Drive / Docs / Slides / Sheets link -> immediate embedded preview on own domain
        if (target.driveFileId && target.driveLinkKind) {
          setContent({
            kind: 'embed',
            embedUrl: getDriveEmbedPreviewUrl(target.driveFileId, target.driveLinkKind),
            fileName: target.fileName,
            mimeType: target.mimeType || '',
          });
          setPhase('ready');
          return;
        }

        // 3. Google Drive uploaded file
        if (target.driveFileId) {
          const mode = resolveViewerMode(target.fileName, target.mimeType);

          // Native Office files (PPTX/DOCX/XLSX) embed cleanly via Google's /preview inside our domain
          if (mode === 'office' && !isGoogleWorkspaceMime(target.mimeType)) {
            setContent({
              kind: 'embed',
              embedUrl: getDriveEmbedPreviewUrl(target.driveFileId, 'file'),
              fileName: target.fileName,
              mimeType: target.mimeType || '',
            });
            setPhase('ready');
            return;
          }

          if (!forceRefresh) {
            const cached = await getCachedDriveFile(target.driveFileId);
            if (cancelled) return;
            if (cached) {
              const loaded = await buildLoadedContent(
                cached.blob,
                cached.fileName || target.fileName,
                cached.mimeType || target.mimeType || '',
                true,
                cached.exportedAsPdf,
              );
              if (cancelled) return;
              setContent(loaded);
              setPhase('ready');
              return;
            }
          }

          const fetched = await fetchDriveFileContent(target.driveFileId, {
            mimeType: target.mimeType,
            requireExistingSession: true,
            signal: controller.signal,
            onProgress: (pct) => {
              if (!cancelled) setProgress(pct);
            },
          });
          if (cancelled) return;

          void putCachedDriveFile({
            fileId: target.driveFileId,
            blob: fetched.blob,
            mimeType: fetched.mimeType,
            fileName: target.fileName,
            size: fetched.blob.size,
            cachedAt: Date.now(),
            exportedAsPdf: fetched.exportedAsPdf,
          });

          const loaded = await buildLoadedContent(
            fetched.blob,
            target.fileName,
            fetched.mimeType,
            false,
            fetched.exportedAsPdf,
          );
          if (cancelled) return;
          setContent(loaded);
          setPhase('ready');
          return;
        }

        setPhase('error');
        setErrorMsg('No local or cloud file source is attached to this material.');
      } catch (err) {
        if (cancelled) return;
        const domErr = err as { name?: string } | null;
        if (domErr?.name === 'AbortError') return;

        if (err instanceof DriveHttpError && err.status === 401) {
          setPhase('auth-required');
          setErrorMsg(err.message);
          return;
        }

        if (
          target.driveFileId &&
          err instanceof DriveHttpError &&
          (err.status === 403 || err.status === 404)
        ) {
          setContent({
            kind: 'embed',
            embedUrl: getDriveEmbedPreviewUrl(target.driveFileId, 'file'),
            fileName: target.fileName,
            mimeType: target.mimeType || '',
          });
          setPhase('ready');
          return;
        }

        setPhase('error');
        setErrorMsg(err instanceof Error ? err.message : 'Unable to load file.');
      }
    };

    void loadTarget();

    return () => {
      cancelled = true;
      controller.abort();
      revokeActiveUrl();
    };
  }, [target, refreshNonce, revokeActiveUrl]);

  const handleResumeDrive = async () => {
    setResumingAuth(true);
    try {
      await reconnectGoogleDrive();
      setRefreshNonce((n) => n + 1);
    } catch (err) {
      toast({
        kind: 'error',
        title: 'Google Drive resume failed',
        message: err instanceof Error ? err.message : 'Unable to resume Google Drive.',
      });
    } finally {
      setResumingAuth(false);
    }
  };

  const handleDownload = async () => {
    if (!target || downloading) return;
    setDownloading(true);
    try {
      if (content && 'blob' in content && content.blob) {
        triggerBlobDownload(content.blob, content.fileName || target.fileName);
        return;
      }
      if (target.localHandle) {
        await downloadFileHandle(target.localHandle);
        return;
      }
      if (target.driveFileId) {
        const blob = await downloadDriveFileBlob(target.driveFileId);
        triggerBlobDownload(blob, target.fileName || target.title);
      }
    } catch (err) {
      toast({
        kind: 'error',
        title: 'Download failed',
        message: err instanceof Error ? err.message : 'Could not download file.',
      });
    } finally {
      setDownloading(false);
    }
  };

  const handleOpenOwnDomainTab = () => {
    if (!target || (!target.materialId && !target.driveFileId)) return;
    const hash = buildMaterialViewHash({
      materialId: target.materialId,
      driveFileId: target.driveFileId || undefined,
      fileName: target.fileName,
      mimeType: target.mimeType,
      driveLinkKind: target.driveLinkKind,
    });
    const url = `${window.location.origin}${window.location.pathname}${hash}`;
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  const toggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement && rootRef.current) {
        await rootRef.current.requestFullscreen();
      } else if (document.fullscreenElement) {
        await document.exitFullscreen();
      }
    } catch {
      /* fullscreen blocked or unsupported */
    }
  };

  if (!target || typeof document === 'undefined') return null;

  const cls = classifyFileExtension(target.fileName);
  const FileIcon = getCategoryIcon(cls.category);
  const formattedSize = formatFileSize(target.fileSize);
  const showRefreshButton = Boolean(target.driveFileId && !target.driveLinkKind);
  const showNewTabButton = Boolean(target.materialId || target.driveFileId);
  const showOpenWithButton = Boolean(
    onOpenWith && (target.driveFileId || target.localHandle || target.fullPath),
  );

  return createPortal(
    <div
      ref={rootRef}
      role="dialog"
      aria-modal="true"
      aria-label={`Viewing ${target.title}`}
      data-viewer="material"
      className="fixed inset-0 z-[45] flex flex-col bg-bg text-ink animate-fade-in"
    >
      {/* Top Viewer Header */}
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-line bg-surface/95 px-3 py-2.5 backdrop-blur sm:px-4">
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <button
            type="button"
            className="btn-outline btn-xs h-8 gap-1.5 shrink-0"
            onClick={onClose}
          >
            <ArrowLeft size={14} /> Back
          </button>

          <div
            className="hidden h-8 w-8 shrink-0 items-center justify-center rounded-md sm:flex"
            style={{ background: `${cls.color}1c`, color: cls.color }}
          >
            <FileIcon size={16} />
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <h2 className="truncate text-sm font-semibold text-ink" title={target.fileName}>
                {target.title || target.fileName}
              </h2>
              {target.subjectCode && (
                <span
                  className="chip hidden shrink-0 text-[10px] sm:inline-flex"
                  style={
                    target.subjectColor
                      ? {
                          borderColor: `${target.subjectColor}40`,
                          background: `${target.subjectColor}15`,
                          color: target.subjectColor,
                        }
                      : undefined
                  }
                >
                  {target.subjectCode}
                </span>
              )}
              {content && 'fromCache' in content && content.fromCache && (
                <span className="chip hidden shrink-0 text-[10px] text-ok sm:inline-flex">
                  Cached offline
                </span>
              )}
            </div>
            <div className="flex items-center gap-2 text-[11px] text-muted">
              <span className="truncate">{target.fileName}</span>
              {formattedSize && <span className="shrink-0 tabular">· {formattedSize}</span>}
            </div>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {showRefreshButton && (
            <button
              type="button"
              className="btn-icon h-8 w-8"
              disabled={phase === 'loading'}
              onClick={() => setRefreshNonce((n) => n + 1)}
              title="Reload fresh copy from Google Drive"
              aria-label="Reload file"
            >
              <RefreshCw size={14} className={cn(phase === 'loading' && 'animate-spin')} />
            </button>
          )}

          {showNewTabButton && (
            <button
              type="button"
              className="btn-outline btn-xs h-8 gap-1.5 hidden sm:inline-flex"
              onClick={handleOpenOwnDomainTab}
              title={`Open in new tab on ${window.location.host}`}
            >
              <ExternalLink size={13} /> New tab
            </button>
          )}

          {(target.driveFileId || target.localHandle || (content && 'blob' in content && content.blob)) && (
            <button
              type="button"
              className="btn-outline btn-xs h-8 gap-1.5"
              disabled={downloading}
              onClick={() => void handleDownload()}
              title="Download file"
            >
              {downloading ? (
                <Loader2 size={13} className="animate-spin" />
              ) : (
                <Download size={13} />
              )}
              <span className="hidden sm:inline">Download</span>
            </button>
          )}

          {showOpenWithButton && (
            <button
              type="button"
              className="btn-outline btn-xs h-8 gap-1"
              onClick={() =>
                onOpenWith?.({
                  fileName: target.fileName,
                  fileSize: target.fileSize,
                  handle: target.localHandle,
                  fullPath: target.fullPath,
                  driveFileId: target.driveFileId,
                  driveWebViewLink: target.driveWebViewLink,
                })
              }
              title="Open with another app"
            >
              <MoreHorizontal size={13} />
              <span className="hidden md:inline">Open with</span>
            </button>
          )}

          <button
            type="button"
            className="btn-icon h-8 w-8"
            onClick={() => void toggleFullscreen()}
            title={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
            aria-label={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
          >
            {isFullscreen ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
          </button>
        </div>
      </header>

      {/* Viewer Body */}
      <main className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        {phase === 'loading' && (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-full bg-accent-soft text-accent">
              <Loader2 size={24} className="animate-spin" />
            </div>
            <div className="space-y-1">
              <p className="text-sm font-semibold text-ink">Opening {target.fileName}…</p>
              <p className="text-xs text-muted">
                {progress !== null
                  ? `Loading inside ${window.location.host} (${progress}%)`
                  : `Loading directly inside ${window.location.host}`}
              </p>
            </div>
            {progress !== null && (
              <div className="h-1.5 w-56 overflow-hidden rounded-full bg-elevated">
                <div
                  className="h-full bg-accent transition-all duration-150"
                  style={{ width: `${progress}%` }}
                />
              </div>
            )}
          </div>
        )}

        {phase === 'auth-required' && (
          <div className="flex flex-1 items-center justify-center p-6">
            <div className="card w-full max-w-md space-y-4 p-6 text-center">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-amber-500/15 text-amber-500">
                <Cloud size={24} />
              </div>
              <div className="space-y-1.5">
                <h3 className="text-base font-semibold text-ink">
                  {driveState.account
                    ? 'Resume Google Drive to view this file'
                    : 'Connect Google Drive to view this file'}
                </h3>
                <p className="text-xs leading-relaxed text-muted">
                  {driveState.account
                    ? `Click once to resume ${driveState.account.email || 'your Google account'} and cache "${target.fileName}" directly inside ${window.location.host}.`
                    : 'Sign in with Google once to load and cache this file inside StudyOS.'}
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  disabled={resumingAuth}
                  onClick={() => void handleResumeDrive()}
                  className="btn-primary btn-sm gap-2"
                >
                  {resumingAuth ? (
                    <Loader2 size={14} className="animate-spin" />
                  ) : (
                    <GoogleMark size={14} />
                  )}
                  {driveState.account ? 'Resume Google Drive' : 'Connect Google Drive'}
                </button>
                <button type="button" className="btn-outline btn-sm" onClick={onClose}>
                  Back
                </button>
              </div>
            </div>
          </div>
        )}

        {phase === 'error' && (
          <div className="flex flex-1 items-center justify-center p-6">
            <div className="card w-full max-w-md space-y-4 p-6 text-center">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-danger/15 text-danger">
                <AlertTriangle size={24} />
              </div>
              <div className="space-y-1">
                <h3 className="text-base font-semibold text-ink">Could not open file</h3>
                <p className="text-xs leading-relaxed text-muted">{errorMsg}</p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  className="btn-primary btn-sm gap-1.5"
                  onClick={() => setRefreshNonce((n) => n + 1)}
                >
                  <RefreshCw size={13} /> Retry
                </button>
                <button type="button" className="btn-outline btn-sm" onClick={onClose}>
                  Back
                </button>
              </div>
            </div>
          </div>
        )}

        {phase === 'ready' && content && (
          <>
            {content.kind === 'pdf' && (
              <Suspense
                fallback={
                  <div className="flex flex-1 items-center justify-center gap-2 text-xs text-muted">
                    <Loader2 size={16} className="animate-spin text-accent" />
                    <span>Starting PDF viewer…</span>
                  </div>
                }
              >
                <LazyMaterialPdfViewer data={content.arrayBuffer} />
              </Suspense>
            )}

            {content.kind === 'image' && (
              <ImagePreviewPane src={content.objectUrl} alt={content.fileName} />
            )}

            {content.kind === 'video' && (
              <div className="flex flex-1 items-center justify-center bg-black/95 p-3 sm:p-6">
                <video
                  src={content.objectUrl}
                  controls
                  playsInline
                  className="max-h-full max-w-full rounded-lg shadow-2xl outline-none"
                />
              </div>
            )}

            {content.kind === 'audio' && (
              <div className="flex flex-1 items-center justify-center p-6">
                <div className="card w-full max-w-md space-y-4 p-6 text-center">
                  <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-purple-500/15 text-purple-400">
                    <Music size={28} />
                  </div>
                  <div>
                    <h3 className="truncate text-sm font-semibold text-ink">
                      {content.fileName}
                    </h3>
                    {formattedSize && (
                      <p className="mt-0.5 text-xs text-muted tabular">{formattedSize}</p>
                    )}
                  </div>
                  <audio src={content.objectUrl} controls className="w-full" />
                </div>
              </div>
            )}

            {content.kind === 'epub' && <InlineEpubPane data={content.arrayBuffer} />}

            {content.kind === 'text' && (
              <TextPreviewPane text={content.text} fileName={content.fileName} />
            )}

            {content.kind === 'embed' && (
              <div className="flex min-h-0 flex-1 flex-col">
                <iframe
                  src={content.embedUrl}
                  title={content.fileName}
                  className="h-full w-full flex-1 border-0 bg-white"
                  allow="autoplay; fullscreen"
                />
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line bg-surface px-3 py-1.5 text-[11px] text-muted">
                  <span>Viewing embedded preview inside {window.location.host}</span>
                  {target.driveFileId && (
                    <button
                      type="button"
                      className="font-medium text-accent hover:underline"
                      onClick={() => void handleDownload()}
                    >
                      Download file for offline or desktop editing
                    </button>
                  )}
                </div>
              </div>
            )}

            {content.kind === 'unsupported' && (
              <div className="flex flex-1 items-center justify-center p-6">
                <div className="card w-full max-w-md space-y-4 p-6 text-center">
                  <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-elevated text-muted">
                    <FileQuestion size={24} />
                  </div>
                  <div className="space-y-1">
                    <h3 className="truncate text-base font-semibold text-ink">
                      {content.fileName}
                    </h3>
                    <p className="text-xs leading-relaxed text-muted">
                      This file type cannot be previewed directly in the browser. Download it or
                      launch a desktop application to open it.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    <button
                      type="button"
                      className="btn-primary btn-sm gap-1.5"
                      onClick={() => void handleDownload()}
                    >
                      <Download size={14} /> Download file
                    </button>
                    {showOpenWithButton && (
                      <button
                        type="button"
                        className="btn-outline btn-sm gap-1.5"
                        onClick={() =>
                          onOpenWith?.({
                            fileName: target.fileName,
                            fileSize: target.fileSize,
                            handle: target.localHandle,
                            fullPath: target.fullPath,
                            driveFileId: target.driveFileId,
                            driveWebViewLink: target.driveWebViewLink,
                          })
                        }
                      >
                        <MoreHorizontal size={14} /> Open with…
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}
          </>
        )}
      </main>
    </div>,
    document.body,
  );
}
