import {
  Check,
  Copy,
  Download,
  ExternalLink,
  Eye,
  Globe,
  Monitor,
} from 'lucide-react';
import { useState } from 'react';
import { Modal } from '@/components/ui/Modal';
import {
  downloadFileHandle,
  openFileHandleInBrowser,
  type FSFileHandle,
} from '@/services/fileStorage';
import { openDriveFile } from '@/services/googleDrive';
import {
  classifyFileExtension,
  formatFileSize,
  type AppSuggestion,
} from '@/services/materialUtils';
import { getCategoryIcon } from '@/components/materials/categoryIcons';
import type { MaterialViewerTarget } from '@/components/materials/viewerTypes';
import { useFeedbackStore } from '@/store/useFeedbackStore';
import { cn } from '@/utils/misc';

export interface OpenWithTarget {
  materialId?: string;
  title?: string;
  fileName: string;
  fileSize?: number;
  mimeType?: string;
  handle?: FSFileHandle | null;
  fullPath?: string | null;
  driveFileId?: string | null;
  driveWebViewLink?: string | null;
}

export function OpenWithModal({
  target,
  onClose,
  onOpenInViewer,
}: {
  target: OpenWithTarget | null;
  onClose: () => void;
  onOpenInViewer?: (target: MaterialViewerTarget) => void;
}) {
  const toast = useFeedbackStore((s) => s.toast);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [copiedPath, setCopiedPath] = useState(false);

  if (!target) return null;

  const classification = classifyFileExtension(target.fileName);
  const FileIcon = getCategoryIcon(classification.category);
  const formattedSize = formatFileSize(target.fileSize);
  const hasSystemOpenApp = classification.suggestedApps.some((a) => a.action === 'system-open');

  const handleCopyPath = async () => {
    if (!target.fullPath) return;
    try {
      await navigator.clipboard.writeText(target.fullPath);
      setCopiedPath(true);
      toast({
        kind: 'info',
        title: 'Path copied',
        message: 'Press Win + R, paste, and press Enter to open directly in your app.',
      });
      setTimeout(() => setCopiedPath(false), 1800);
    } catch {
      toast({ kind: 'error', title: 'Clipboard blocked', message: target.fullPath });
    }
  };

  const handleChooseApp = async (app: AppSuggestion) => {
    if (app.action === 'web-viewer' && app.webUrl) {
      window.open(app.webUrl, '_blank', 'noopener,noreferrer');
      toast({
        kind: 'info',
        title: `Opened ${app.name}`,
        message: 'Upload or select the file inside the web viewer tab.',
      });
      onClose();
      return;
    }

    if (!target.handle) {
      if (target.driveFileId) {
        if (app.action === 'browser' && onOpenInViewer) {
          onOpenInViewer({
            materialId: target.materialId,
            title: target.title || target.fileName,
            fileName: target.fileName,
            fileSize: target.fileSize,
            mimeType: target.mimeType,
            driveFileId: target.driveFileId,
            driveWebViewLink: target.driveWebViewLink,
            fullPath: target.fullPath,
          });
          onClose();
          return;
        }
        setBusyId(app.id);
        try {
          await openDriveFile(
            {
              driveFileId: target.driveFileId,
              driveWebViewLink: target.driveWebViewLink || undefined,
              fileName: target.fileName,
            },
            'download',
          );
          toast({
            kind: 'success',
            title: `Ready for ${app.name}`,
            message: `Click "Open file" in your download bar to launch ${app.name}.`,
          });
          onClose();
        } catch (err) {
          toast({
            kind: 'error',
            title: 'Google Drive access failed',
            message: err instanceof Error ? err.message : 'Could not fetch cloud file.',
          });
        } finally {
          setBusyId(null);
        }
        return;
      }

      if (target.fullPath) {
        await handleCopyPath();
      } else {
        toast({
          kind: 'error',
          title: 'File access unavailable',
          message: 'Re-link the local file or folder to open this file.',
        });
      }
      return;
    }

    setBusyId(app.id);
    try {
      if (app.action === 'browser') {
        if (onOpenInViewer) {
          onOpenInViewer({
            materialId: target.materialId,
            title: target.title || target.fileName,
            fileName: target.fileName,
            fileSize: target.fileSize,
            mimeType: target.mimeType,
            localHandle: target.handle,
            fullPath: target.fullPath,
          });
          onClose();
          return;
        }
        const ok = await openFileHandleInBrowser(target.handle);
        if (ok) {
          toast({ kind: 'success', title: `Opened in ${app.name}` });
          onClose();
        } else {
          toast({
            kind: 'error',
            title: 'Permission denied',
            message: 'Allow read access when prompted to view this file.',
          });
        }
        return;
      }

      const ok = await downloadFileHandle(target.handle);
      if (ok) {
        toast({
          kind: 'success',
          title: `Ready for ${app.name}`,
          message: `Click "Open file" in your browser download bar to launch ${app.name}.`,
        });
        onClose();
      } else {
        toast({
          kind: 'error',
          title: 'Could not prepare file',
          message: 'Grant read access when prompted to open this file.',
        });
      }
    } finally {
      setBusyId(null);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title="Open File With"
      description="Choose which application should open this file."
      size="md"
    >
      <div className="space-y-4">
        {/* Selected file header */}
        <div className="flex items-center gap-3 rounded-lg border border-line bg-elevated/60 p-3">
          <div
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg"
            style={{
              background: `${classification.color}1c`,
              color: classification.color,
            }}
          >
            <FileIcon size={22} />
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold text-ink" title={target.fileName}>
              {target.fileName}
            </p>
            <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted">
              <span className="chip text-[10px]">{classification.label}</span>
              {classification.ext && (
                <span className="font-mono text-[10px] uppercase text-faint">
                  .{classification.ext}
                </span>
              )}
              {formattedSize && <span className="tabular text-[11px]">{formattedSize}</span>}
            </div>
          </div>
        </div>

        {onOpenInViewer && (target.driveFileId || target.handle) && (
          <button
            type="button"
            onClick={() => {
              onOpenInViewer({
                materialId: target.materialId,
                title: target.title || target.fileName,
                fileName: target.fileName,
                fileSize: target.fileSize,
                mimeType: target.mimeType,
                driveFileId: target.driveFileId,
                driveWebViewLink: target.driveWebViewLink,
                localHandle: target.handle,
                fullPath: target.fullPath,
              });
              onClose();
            }}
            className="flex w-full items-center justify-between gap-3 rounded-lg border border-sky-500/40 bg-sky-500/10 p-3 text-left transition-colors hover:bg-sky-500/20"
          >
            <div className="flex items-center gap-3 min-w-0">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-sky-500 text-white">
                <Eye size={16} />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold text-ink">
                    Open in StudyOS Viewer
                  </span>
                  <span className="rounded-full bg-sky-500/20 px-2 py-0.5 text-[10px] font-semibold text-sky-400">
                    In-App
                  </span>
                </div>
                <p className="mt-0.5 text-xs text-muted">
                  View directly inside {typeof window !== 'undefined' ? window.location.host : 'StudyOS'} without leaving this site
                </p>
              </div>
            </div>
            <Eye size={14} className="shrink-0 text-sky-400" />
          </button>
        )}

        {/* Suggested apps */}
        <div className="space-y-2">
          <p className="label">Suggested Apps</p>
          <div className="space-y-2">
            {classification.suggestedApps.map((app) => {
              const isBusy = busyId === app.id;
              const ActionIcon =
                app.action === 'browser'
                  ? Globe
                  : app.action === 'web-viewer'
                    ? ExternalLink
                    : target.handle || target.driveFileId
                      ? Download
                      : Monitor;
              return (
                <button
                  key={app.id}
                  type="button"
                  disabled={isBusy}
                  onClick={() => handleChooseApp(app)}
                  className={cn(
                    'flex w-full items-center justify-between gap-3 rounded-lg border p-3 text-left transition-colors',
                    app.recommended
                      ? 'border-accent/50 bg-accent-soft/40 hover:bg-accent-soft/70'
                      : 'border-line bg-surface hover:border-accent/35 hover:bg-elevated/70',
                    isBusy && 'opacity-60',
                  )}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div
                      className={cn(
                        'flex h-9 w-9 shrink-0 items-center justify-center rounded-md',
                        app.recommended
                          ? 'bg-accent text-white'
                          : 'bg-elevated text-muted border border-line',
                      )}
                    >
                      <ActionIcon size={16} />
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-semibold text-ink">{app.name}</span>
                        {app.recommended && (
                          <span className="rounded-full bg-accent/15 px-2 py-0.5 text-[10px] font-semibold text-accent">
                            Recommended
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 text-xs text-muted">{app.subtitle}</p>
                    </div>
                  </div>
                  <span className="shrink-0 text-xs font-medium text-accent">
                    {isBusy ? 'Opening...' : 'Open'}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Optional direct local path copy */}
        {target.fullPath && (
          <div className="rounded-lg border border-line bg-elevated/40 p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-ink">Direct local path</span>
              <button
                type="button"
                className="btn-outline btn-xs gap-1 text-accent"
                onClick={handleCopyPath}
              >
                {copiedPath ? <Check size={12} /> : <Copy size={12} />}
                {copiedPath ? 'Copied' : 'Copy path'}
              </button>
            </div>
            <p className="truncate rounded bg-surface px-2.5 py-1.5 font-mono text-[11px] text-muted border border-line/70">
              {target.fullPath}
            </p>
          </div>
        )}

        {/* Browser sandbox note */}
        {hasSystemOpenApp && (
          <p className="text-[11px] leading-relaxed text-muted">
            Tip: Browsers block silent desktop launches for security. Clicking Open above triggers a
            1-click download — choose <span className="font-medium text-ink">Open file</span> (or
            enable &ldquo;Always open files of this type&rdquo; in Chrome/Edge) to launch directly
            into your installed app.
          </p>
        )}
      </div>
    </Modal>
  );
}
