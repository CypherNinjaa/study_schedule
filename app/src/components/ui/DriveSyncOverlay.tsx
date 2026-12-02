import { createPortal } from 'react-dom';
import { Loader2 } from 'lucide-react';
import { GoogleMark } from './GoogleMark';

/**
 * Full-screen interaction-blocking overlay displayed during explicit Google Drive
 * sign-in or sync/restore so users cannot accidentally tap other buttons mid-sync.
 */
export function DriveSyncOverlay({
  open,
  title = 'Syncing with Google Drive…',
  subtitle = 'Please wait a moment.',
}: {
  open: boolean;
  title?: string;
  subtitle?: string;
}) {
  if (!open || typeof document === 'undefined') return null;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-busy="true"
      aria-label={title}
      className="fixed inset-0 z-[70] flex items-center justify-center bg-bg/80 p-4 backdrop-blur-sm animate-fade-in touch-none select-none"
    >
      <div className="card w-full max-w-xs border-line/80 p-5 text-center shadow-xl">
        <div className="relative mx-auto flex h-12 w-12 items-center justify-center rounded-full border border-line/60 bg-elevated">
          <GoogleMark size={20} />
          <Loader2
            size={48}
            className="pointer-events-none absolute inset-0 h-12 w-12 animate-spin text-accent"
            strokeWidth={1.75}
          />
        </div>
        <p className="mt-3.5 text-sm font-semibold text-ink">{title}</p>
        <p className="mt-1 text-xs text-muted">{subtitle}</p>
      </div>
    </div>,
    document.body,
  );
}
