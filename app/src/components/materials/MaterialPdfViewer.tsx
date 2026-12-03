import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import {
  ChevronLeft,
  ChevronRight,
  Loader2,
  Maximize,
  Moon,
  RotateCw,
  Sun,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { cn } from '@/utils/misc';

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.mjs',
  import.meta.url,
).toString();

interface MaterialPdfViewerProps {
  data: ArrayBuffer;
}

interface PdfScrollPageProps {
  pdf: PDFDocumentProxy;
  pageNum: number;
  scale: number;
  rotation: number;
  fallbackSize: { width: number; height: number };
  nightInvert: boolean;
  scrollRoot: HTMLDivElement | null;
  registerPageEl: (pageNum: number, el: HTMLDivElement | null) => void;
}

function PdfScrollPage({
  pdf,
  pageNum,
  scale,
  rotation,
  fallbackSize,
  nightInvert,
  scrollRoot,
  registerPageEl,
}: PdfScrollPageProps) {
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [inView, setInView] = useState(pageNum <= 2);
  const [rendering, setRendering] = useState(false);
  const [renderedOnce, setRenderedOnce] = useState(false);
  const [naturalSize, setNaturalSize] = useState<{ width: number; height: number } | null>(null);

  const setRefs = useCallback(
    (node: HTMLDivElement | null) => {
      wrapperRef.current = node;
      registerPageEl(pageNum, node);
    },
    [pageNum, registerPageEl],
  );

  useEffect(() => {
    const el = wrapperRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      setInView(true);
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setInView(true);
          } else {
            setInView(false);
          }
        }
      },
      {
        root: scrollRoot,
        rootMargin: '700px 0px',
      },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [scrollRoot]);

  useEffect(() => {
    if (!inView) return;
    const canvas = canvasRef.current;
    if (!canvas) return;

    let cancelled = false;
    let activeTask: { cancel: () => void; promise: Promise<void> } | null = null;
    setRendering(true);

    void pdf
      .getPage(pageNum)
      .then((page) => {
        if (cancelled) return;
        const unitViewport = page.getViewport({ scale: 1, rotation });
        setNaturalSize((prev) =>
          prev && prev.width === unitViewport.width && prev.height === unitViewport.height
            ? prev
            : { width: unitViewport.width, height: unitViewport.height },
        );

        const viewport = page.getViewport({ scale, rotation });
        const dpr = typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1;

        canvas.width = Math.max(1, Math.floor(viewport.width * dpr));
        canvas.height = Math.max(1, Math.floor(viewport.height * dpr));
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;

        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        const renderParams = {
          canvasContext: ctx,
          viewport,
          canvas,
          ...(dpr !== 1 ? { transform: [dpr, 0, 0, dpr, 0, 0] } : {}),
        };
        const task = page.render(renderParams) as unknown as {
          cancel: () => void;
          promise: Promise<void>;
        };
        activeTask = task;
        return task.promise;
      })
      .then(() => {
        if (!cancelled) {
          setRendering(false);
          setRenderedOnce(true);
        }
      })
      .catch((err: unknown) => {
        const name = (err as { name?: string } | null)?.name;
        if (name !== 'RenderingCancelledException' && !cancelled) {
          setRendering(false);
        }
      });

    return () => {
      cancelled = true;
      if (activeTask) {
        try {
          activeTask.cancel();
        } catch {
          /* ignore render cancel */
        }
      }
    };
  }, [inView, pdf, pageNum, scale, rotation]);

  const dim = naturalSize ?? fallbackSize;
  const cssWidth = Math.max(160, Math.floor(dim.width * scale));
  const cssHeight = Math.max(200, Math.floor(dim.height * scale));

  return (
    <div
      ref={setRefs}
      data-page-number={pageNum}
      className="relative mx-auto overflow-hidden rounded-md border border-line/70 bg-white shadow-lg"
      style={{
        width: `${cssWidth}px`,
        minHeight: `${cssHeight}px`,
        filter: nightInvert ? 'invert(0.92) hue-rotate(180deg)' : undefined,
      }}
    >
      <canvas ref={canvasRef} className="block" />
      {(!inView || (!renderedOnce && rendering)) && (
        <div
          className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 bg-white/85 text-neutral-500"
          style={{ filter: nightInvert ? 'invert(1)' : undefined }}
        >
          <Loader2 size={18} className="animate-spin" />
          <span className="text-[11px] tabular">Page {pageNum}</span>
        </div>
      )}
    </div>
  );
}

export default function MaterialPdfViewer({ data }: MaterialPdfViewerProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const pageElsRef = useRef(new Map<number, HTMLDivElement>());

  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageInput, setPageInput] = useState('1');
  const [fitWidth, setFitWidth] = useState(true);
  const [zoomPercent, setZoomPercent] = useState(100);
  const [rotation, setRotation] = useState(0);
  const [nightInvert, setNightInvert] = useState(false);
  const [containerWidth, setContainerWidth] = useState(0);
  const [baseSize, setBaseSize] = useState<{ width: number; height: number }>({
    width: 612,
    height: 792,
  });

  useEffect(() => {
    let cancelled = false;
    setPdf(null);
    setLoadError(null);
    setNumPages(0);
    setCurrentPage(1);
    setPageInput('1');

    const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(data.slice(0)) });
    void loadingTask.promise
      .then(async (doc) => {
        if (cancelled) {
          void loadingTask.destroy().catch(() => {});
          return;
        }
        setPdf(doc);
        setNumPages(doc.numPages);
        try {
          const first = await doc.getPage(1);
          if (!cancelled) {
            const vp = first.getViewport({ scale: 1 });
            setBaseSize({ width: vp.width, height: vp.height });
          }
        } catch {
          /* fallback A4/Letter dimensions already set */
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : 'Unable to parse PDF document.');
        }
      });

    return () => {
      cancelled = true;
      void loadingTask.destroy().catch(() => {});
    };
  }, [data]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    setContainerWidth(el.clientWidth);
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        setContainerWidth(entry.contentRect.width);
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const rotatedBaseSize = useMemo(() => {
    if (rotation % 180 === 90) {
      return { width: baseSize.height, height: baseSize.width };
    }
    return baseSize;
  }, [baseSize, rotation]);

  const fitScale = useMemo(() => {
    if (containerWidth <= 0 || rotatedBaseSize.width <= 0) return 1.1;
    const pad = containerWidth < 640 ? 24 : 56;
    const avail = Math.max(260, containerWidth - pad);
    return Math.min(2.2, Math.max(0.45, avail / rotatedBaseSize.width));
  }, [containerWidth, rotatedBaseSize.width]);

  const effectiveScale = fitWidth ? fitScale : zoomPercent / 100;
  const displayZoomPct = Math.round(effectiveScale * 100);

  const registerPageEl = useCallback((pageNum: number, el: HTMLDivElement | null) => {
    if (el) {
      pageElsRef.current.set(pageNum, el);
    } else {
      pageElsRef.current.delete(pageNum);
    }
  }, []);

  const jumpToPage = useCallback(
    (targetPage: number) => {
      if (numPages <= 0) return;
      const clamped = Math.max(1, Math.min(numPages, targetPage));
      setCurrentPage(clamped);
      setPageInput(String(clamped));
      const el = pageElsRef.current.get(clamped);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    },
    [numPages],
  );

  const handleScroll = useCallback(() => {
    const root = scrollRef.current;
    if (!root || numPages <= 0) return;
    const threshold = root.getBoundingClientRect().top + root.clientHeight * 0.35;
    let active = 1;
    for (let p = 1; p <= numPages; p++) {
      const el = pageElsRef.current.get(p);
      if (!el) continue;
      if (el.getBoundingClientRect().top <= threshold) {
        active = p;
      } else {
        break;
      }
    }
    setCurrentPage((prev) => {
      if (prev !== active) setPageInput(String(active));
      return active;
    });
  }, [numPages]);

  const pageNumbers = useMemo(
    () => Array.from({ length: numPages }, (_, idx) => idx + 1),
    [numPages],
  );

  return (
    <div className="flex h-full min-h-0 flex-col bg-bg">
      {/* PDF Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-surface/95 px-3 py-2 text-xs">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            className="btn-icon h-7 w-7"
            disabled={!pdf || currentPage <= 1}
            onClick={() => jumpToPage(currentPage - 1)}
            title="Previous page"
            aria-label="Previous page"
          >
            <ChevronLeft size={15} />
          </button>

          <form
            className="flex items-center gap-1"
            onSubmit={(e) => {
              e.preventDefault();
              const parsed = Number.parseInt(pageInput, 10);
              if (Number.isFinite(parsed)) jumpToPage(parsed);
            }}
          >
            <input
              type="text"
              inputMode="numeric"
              value={pageInput}
              onChange={(e) => setPageInput(e.target.value)}
              onBlur={() => {
                const parsed = Number.parseInt(pageInput, 10);
                if (Number.isFinite(parsed)) {
                  jumpToPage(parsed);
                } else {
                  setPageInput(String(currentPage));
                }
              }}
              disabled={!pdf}
              aria-label="Current page"
              className="input h-7 w-12 px-1.5 text-center text-xs tabular"
            />
            <span className="text-muted tabular">/ {numPages || '—'}</span>
          </form>

          <button
            type="button"
            className="btn-icon h-7 w-7"
            disabled={!pdf || currentPage >= numPages}
            onClick={() => jumpToPage(currentPage + 1)}
            title="Next page"
            aria-label="Next page"
          >
            <ChevronRight size={15} />
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            className="btn-icon h-7 w-7"
            onClick={() => {
              const base = fitWidth ? displayZoomPct : zoomPercent;
              setFitWidth(false);
              setZoomPercent(Math.max(50, base - 20));
            }}
            title="Zoom out"
            aria-label="Zoom out"
          >
            <ZoomOut size={14} />
          </button>

          <span className="min-w-[4.5ch] text-center font-medium tabular text-ink">
            {displayZoomPct}%
          </span>

          <button
            type="button"
            className="btn-icon h-7 w-7"
            onClick={() => {
              const base = fitWidth ? displayZoomPct : zoomPercent;
              setFitWidth(false);
              setZoomPercent(Math.min(250, base + 20));
            }}
            title="Zoom in"
            aria-label="Zoom in"
          >
            <ZoomIn size={14} />
          </button>

          <button
            type="button"
            onClick={() => setFitWidth(true)}
            className={cn(
              'btn-outline btn-xs h-7 gap-1 px-2',
              fitWidth && 'border-accent bg-accent-soft text-accent',
            )}
            title="Fit PDF page width to viewport"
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

          <button
            type="button"
            className={cn(
              'btn-icon h-7 w-7',
              nightInvert && 'bg-accent-soft text-accent',
            )}
            onClick={() => setNightInvert((v) => !v)}
            title="Toggle night reading contrast"
            aria-label="Toggle night reading contrast"
          >
            {nightInvert ? <Sun size={14} /> : <Moon size={14} />}
          </button>
        </div>
      </div>

      {/* Scrollable PDF pages */}
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="flex-1 overflow-auto bg-elevated/50 px-3 py-4 sm:px-6 sm:py-6"
      >
        {loadError ? (
          <div className="mx-auto mt-12 max-w-md rounded-card border border-danger/30 bg-surface p-6 text-center">
            <p className="text-sm font-semibold text-danger">Unable to render PDF</p>
            <p className="mt-1 text-xs text-muted">{loadError}</p>
          </div>
        ) : !pdf ? (
          <div className="flex h-full items-center justify-center gap-2 text-xs text-muted">
            <Loader2 size={16} className="animate-spin text-accent" />
            <span>Rendering PDF pages…</span>
          </div>
        ) : (
          <div className="mx-auto flex flex-col items-center gap-4">
            {pageNumbers.map((pageNum) => (
              <PdfScrollPage
                key={pageNum}
                pdf={pdf}
                pageNum={pageNum}
                scale={effectiveScale}
                rotation={rotation}
                fallbackSize={rotatedBaseSize}
                nightInvert={nightInvert}
                scrollRoot={scrollRef.current}
                registerPageEl={registerPageEl}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
