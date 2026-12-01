import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowUp,
  ChevronRight,
  Copy,
  ExternalLink,
  Folder,
  FolderOpen,
  Grid,
  LayoutList,
  MoreHorizontal,
  Pin,
  RefreshCw,
  Search,
  ShieldCheck,
} from 'lucide-react';
import type { StudyMaterial } from '@/types';
import {
  getMaterialDirectoryHandle,
  isDirectoryPickerSupported,
  listDirectoryEntries,
  openFileHandleInBrowser,
  type FolderEntry,
  type FSDirectoryHandle,
  type FSFileHandle,
} from '@/services/fileStorage';
import {
  classifyFileExtension,
  formatFileSize,
  joinLocalPath,
  sortFolderEntries,
  type FolderSortKey,
} from '@/services/materialUtils';
import { getCategoryIcon } from '@/components/materials/categoryIcons';
import type { OpenWithTarget } from '@/components/materials/OpenWithModal';
import { Card } from '@/components/ui/Primitives';
import { useFeedbackStore } from '@/store/useFeedbackStore';
import { formatDateShort } from '@/utils/date';
import { cn } from '@/utils/misc';

interface BreadcrumbSegment {
  name: string;
  handle: FSDirectoryHandle;
}

type ExplorerStatus = 'loading' | 'ready' | 'unlinked' | 'permission-required' | 'error';

export function FolderExplorer({
  material,
  onBack,
  onOpenWith,
  onPinFile,
  onLinkFolder,
}: {
  material: StudyMaterial;
  onBack: () => void;
  onOpenWith: (target: OpenWithTarget) => void;
  onPinFile: (
    fileHandle: FSFileHandle,
    fileMeta: { name: string; size?: number },
    relativeSegments: string[],
  ) => Promise<void>;
  onLinkFolder: (material: StudyMaterial) => Promise<FSDirectoryHandle | null>;
}) {
  const toast = useFeedbackStore((s) => s.toast);

  const [rootHandle, setRootHandle] = useState<FSDirectoryHandle | null>(null);
  const [stack, setStack] = useState<BreadcrumbSegment[]>([]);
  const [entries, setEntries] = useState<FolderEntry[]>([]);
  const [status, setStatus] = useState<ExplorerStatus>('loading');
  const [errorMessage, setErrorMessage] = useState('');
  const [selectedName, setSelectedName] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [sortBy, setSortBy] = useState<FolderSortKey>('name');
  const [viewMode, setViewMode] = useState<'list' | 'grid'>('list');

  const currentHandle = stack.length > 0 ? stack[stack.length - 1].handle : rootHandle;
  const relativeSegments = useMemo(() => stack.map((s) => s.name), [stack]);

  const loadDirectory = useCallback(
    async (dir: FSDirectoryHandle, requestPermission: boolean) => {
      setStatus('loading');
      setErrorMessage('');
      const res = await listDirectoryEntries(dir, { requestPermission });
      if (res.status === 'ok') {
        setEntries(res.entries);
        setStatus('ready');
      } else if (res.status === 'permission-required') {
        setEntries([]);
        setStatus('permission-required');
      } else {
        setEntries([]);
        setStatus('error');
        setErrorMessage(res.error || 'Could not read folder contents.');
      }
    },
    [],
  );

  useEffect(() => {
    let cancelled = false;
    async function init() {
      setStack([]);
      setSelectedName(null);
      setSearch('');

      if (!material.fileHandleKey) {
        setRootHandle(null);
        setEntries([]);
        setStatus('unlinked');
        return;
      }

      setStatus('loading');
      const handle = await getMaterialDirectoryHandle(material.fileHandleKey);
      if (cancelled) return;

      if (!handle) {
        setRootHandle(null);
        setEntries([]);
        setStatus('unlinked');
        return;
      }

      setRootHandle(handle);
      await loadDirectory(handle, false);
    }
    void init();
    return () => {
      cancelled = true;
    };
  }, [material.fileHandleKey, loadDirectory]);

  const visibleEntries = useMemo(() => {
    const q = search.trim().toLowerCase();
    const filtered = q
      ? entries.filter((e) => e.name.toLowerCase().includes(q))
      : entries;
    return sortFolderEntries(filtered, sortBy);
  }, [entries, search, sortBy]);

  const folderCount = useMemo(
    () => visibleEntries.filter((e) => e.kind === 'directory').length,
    [visibleEntries],
  );
  const fileCount = visibleEntries.length - folderCount;

  const navigateIntoDirectory = useCallback(
    async (dirHandle: FSDirectoryHandle, name: string) => {
      setStack((prev) => [...prev, { name, handle: dirHandle }]);
      setSelectedName(null);
      setSearch('');
      await loadDirectory(dirHandle, false);
    },
    [loadDirectory],
  );

  const navigateUp = useCallback(async () => {
    if (stack.length === 0) return;
    const nextStack = stack.slice(0, -1);
    const target = nextStack.length > 0 ? nextStack[nextStack.length - 1].handle : rootHandle;
    setStack(nextStack);
    setSelectedName(null);
    setSearch('');
    if (target) await loadDirectory(target, false);
  }, [stack, rootHandle, loadDirectory]);

  const navigateToLevel = useCallback(
    async (index: number) => {
      if (index < 0) {
        setStack([]);
        setSelectedName(null);
        setSearch('');
        if (rootHandle) await loadDirectory(rootHandle, false);
        return;
      }
      const nextStack = stack.slice(0, index + 1);
      const target = nextStack[nextStack.length - 1]?.handle;
      setStack(nextStack);
      setSelectedName(null);
      setSearch('');
      if (target) await loadDirectory(target, false);
    },
    [stack, rootHandle, loadDirectory],
  );

  const openFileEntry = useCallback(
    async (entry: FolderEntry, forceAskApp = false) => {
      if (entry.kind !== 'file') return;
      const fileHandle = entry.handle as FSFileHandle;
      const cls = classifyFileExtension(entry.name);
      const fullPath = joinLocalPath(material.filePath, [...relativeSegments, entry.name]);

      if (!forceAskApp && cls.defaultAction === 'browser') {
        const ok = await openFileHandleInBrowser(fileHandle);
        if (ok) {
          toast({
            kind: 'success',
            title: `Opened ${entry.name}`,
            message: cls.suggestedApps[0]?.name || 'Opened in browser',
          });
          return;
        }
      }

      onOpenWith({
        fileName: entry.name,
        fileSize: entry.size,
        handle: fileHandle,
        fullPath,
      });
    },
    [material.filePath, relativeSegments, onOpenWith, toast],
  );

  const handleOpenEntry = useCallback(
    async (entry: FolderEntry) => {
      if (entry.kind === 'directory') {
        await navigateIntoDirectory(entry.handle as FSDirectoryHandle, entry.name);
      } else {
        await openFileEntry(entry, false);
      }
    },
    [navigateIntoDirectory, openFileEntry],
  );

  const handleConnectFolder = async () => {
    const dir = await onLinkFolder(material);
    if (!dir) return;
    setRootHandle(dir);
    setStack([]);
    setSelectedName(null);
    await loadDirectory(dir, true);
  };

  const handleCopyStoredPath = async () => {
    const pathToCopy = joinLocalPath(material.filePath, relativeSegments) || material.filePath;
    if (!pathToCopy) return;
    try {
      await navigator.clipboard.writeText(pathToCopy);
      toast({ kind: 'info', title: 'Path copied', message: pathToCopy });
    } catch {
      toast({ kind: 'error', title: 'Clipboard blocked', message: pathToCopy });
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const targetTag = (e.target as HTMLElement).tagName;
    if (targetTag === 'INPUT' || targetTag === 'TEXTAREA' || targetTag === 'SELECT') return;

    if (e.key === 'Backspace' && stack.length > 0) {
      e.preventDefault();
      void navigateUp();
      return;
    }
    if (e.key === 'Escape' && selectedName) {
      e.preventDefault();
      setSelectedName(null);
      return;
    }
    if (e.key === 'Enter' && selectedName) {
      const match = visibleEntries.find((item) => item.name === selectedName);
      if (match) {
        e.preventDefault();
        void handleOpenEntry(match);
      }
    }
  };

  const displayCurrentPath =
    joinLocalPath(material.filePath, relativeSegments) ||
    [material.fileName || material.title, ...relativeSegments].join(' / ');

  return (
    <div
      className="space-y-4 outline-none"
      tabIndex={0}
      onKeyDown={handleKeyDown}
      aria-label={`Folder explorer for ${material.title}`}
    >
      {/* Top Breadcrumb & Toolbar */}
      <Card className="p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <button
              type="button"
              className="btn-outline btn-xs gap-1 shrink-0"
              onClick={onBack}
            >
              <ArrowLeft size={13} /> Materials
            </button>

            <button
              type="button"
              className="btn-icon h-7 w-7 shrink-0"
              onClick={navigateUp}
              disabled={stack.length === 0}
              title="Up one level (Backspace)"
              aria-label="Up one level"
            >
              <ArrowUp size={14} />
            </button>

            {/* Breadcrumb path */}
            <nav
              aria-label="Folder breadcrumb"
              className="flex items-center gap-1 overflow-x-auto rounded-ctl border border-line bg-elevated/60 px-2.5 py-1 text-xs min-w-0"
            >
              <button
                type="button"
                onClick={() => void navigateToLevel(-1)}
                className={cn(
                  'flex items-center gap-1.5 whitespace-nowrap font-medium transition-colors',
                  stack.length === 0 ? 'text-accent' : 'text-muted hover:text-ink',
                )}
              >
                <FolderOpen size={13} className="text-amber-500 shrink-0" />
                <span>{material.title}</span>
              </button>

              {stack.map((seg, idx) => {
                const isLast = idx === stack.length - 1;
                return (
                  <div key={`${seg.name}-${idx}`} className="flex items-center gap-1 shrink-0">
                    <ChevronRight size={12} className="text-faint" />
                    <button
                      type="button"
                      onClick={() => void navigateToLevel(idx)}
                      className={cn(
                        'whitespace-nowrap rounded px-1 py-0.5 transition-colors',
                        isLast
                          ? 'font-semibold text-accent'
                          : 'text-muted hover:text-ink',
                      )}
                    >
                      {seg.name}
                    </button>
                  </div>
                );
              })}
            </nav>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {currentHandle && (
              <button
                type="button"
                className="btn-icon h-8 w-8"
                onClick={() => void loadDirectory(currentHandle, false)}
                title="Refresh folder contents"
                aria-label="Refresh folder"
              >
                <RefreshCw size={14} />
              </button>
            )}
            <button
              type="button"
              className="btn-outline btn-xs gap-1"
              onClick={() => void handleConnectFolder()}
              title="Link or change local folder"
            >
              <Folder size={13} />
              {rootHandle ? 'Change folder' : 'Link folder'}
            </button>
          </div>
        </div>

        {/* Search + Sort + View controls */}
        {status === 'ready' && (
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-line/60">
            <div className="relative flex-1 min-w-[200px] max-w-sm">
              <Search
                size={14}
                className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted"
              />
              <input
                type="search"
                className="input h-8 pl-8 text-xs"
                placeholder="Filter files & subfolders..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>

            <div className="flex items-center gap-2">
              <select
                className="input h-8 text-xs w-auto"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as FolderSortKey)}
                aria-label="Sort files by"
              >
                <option value="name">Sort: Name</option>
                <option value="type">Sort: Type</option>
                <option value="modified">Sort: Modified</option>
                <option value="size">Sort: Size</option>
              </select>

              <div className="flex items-center rounded-ctl border border-line p-0.5">
                <button
                  type="button"
                  className={cn(
                    'btn-icon h-7 w-7',
                    viewMode === 'list' ? 'bg-accent-soft text-accent' : 'text-muted',
                  )}
                  onClick={() => setViewMode('list')}
                  title="List view"
                  aria-label="List view"
                >
                  <LayoutList size={14} />
                </button>
                <button
                  type="button"
                  className={cn(
                    'btn-icon h-7 w-7',
                    viewMode === 'grid' ? 'bg-accent-soft text-accent' : 'text-muted',
                  )}
                  onClick={() => setViewMode('grid')}
                  title="Grid view"
                  aria-label="Grid view"
                >
                  <Grid size={14} />
                </button>
              </div>
            </div>
          </div>
        )}
      </Card>

      {/* Main File Explorer Pane */}
      {status === 'loading' && (
        <Card className="p-10 text-center">
          <p className="text-sm font-medium text-ink">Reading folder contents...</p>
          <p className="mt-1 text-xs text-muted">{displayCurrentPath}</p>
        </Card>
      )}

      {status === 'unlinked' && (
        <Card className="p-8">
          <div className="mx-auto max-w-md text-center space-y-3">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-amber-500/15 text-amber-500">
              <FolderOpen size={24} />
            </div>
            <h3 className="text-base font-semibold text-ink">
              Connect this folder to browse its files
            </h3>
            <p className="text-xs leading-relaxed text-muted">
              {isDirectoryPickerSupported()
                ? 'Select the folder on your computer once to browse all nested PDFs, presentations, notes, and subfolders right inside StudyOS.'
                : 'Your current browser does not support direct local folder browsing. You can still copy the saved folder path below.'}
            </p>
            {material.filePath && (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-line bg-elevated/60 px-3 py-2 text-left">
                <span className="truncate font-mono text-[11px] text-muted">
                  {material.filePath}
                </span>
                <button
                  type="button"
                  className="btn-ghost btn-xs shrink-0 gap-1 text-accent"
                  onClick={() => void handleCopyStoredPath()}
                >
                  <Copy size={12} /> Copy
                </button>
              </div>
            )}
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              {isDirectoryPickerSupported() && (
                <button
                  type="button"
                  className="btn-primary btn-sm gap-1.5"
                  onClick={() => void handleConnectFolder()}
                >
                  <FolderOpen size={14} /> Connect Local Folder
                </button>
              )}
              <button type="button" className="btn-outline btn-sm" onClick={onBack}>
                Back to Materials
              </button>
            </div>
          </div>
        </Card>
      )}

      {status === 'permission-required' && (
        <Card className="p-8">
          <div className="mx-auto max-w-md text-center space-y-3">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-accent-soft text-accent">
              <ShieldCheck size={24} />
            </div>
            <h3 className="text-base font-semibold text-ink">
              Grant read permission for &ldquo;{currentHandle?.name || material.title}&rdquo;
            </h3>
            <p className="text-xs leading-relaxed text-muted">
              Browsers ask once per session before letting StudyOS list files inside a linked
              local folder.
            </p>
            <div className="flex items-center justify-center gap-2 pt-1">
              <button
                type="button"
                className="btn-primary btn-sm gap-1.5"
                onClick={() => currentHandle && void loadDirectory(currentHandle, true)}
              >
                <ShieldCheck size={14} /> Grant Folder Access
              </button>
              <button type="button" className="btn-outline btn-sm" onClick={onBack}>
                Cancel
              </button>
            </div>
          </div>
        </Card>
      )}

      {status === 'error' && (
        <Card className="p-8 text-center space-y-3">
          <p className="text-sm font-semibold text-danger">Unable to open folder</p>
          <p className="text-xs text-muted">{errorMessage}</p>
          <div className="flex justify-center gap-2">
            <button
              type="button"
              className="btn-primary btn-sm"
              onClick={() => void handleConnectFolder()}
            >
              Re-link Folder
            </button>
            <button type="button" className="btn-outline btn-sm" onClick={onBack}>
              Back
            </button>
          </div>
        </Card>
      )}

      {status === 'ready' && (
        <Card className="overflow-hidden">
          {visibleEntries.length === 0 ? (
            <div className="p-10 text-center space-y-2">
              <FolderOpen size={24} className="mx-auto text-muted" />
              <p className="text-sm font-medium text-ink">
                {search.trim() ? 'No matching files or folders' : 'This folder is empty'}
              </p>
              <p className="text-xs text-muted">
                {search.trim()
                  ? 'Try clearing your filter or checking another subfolder.'
                  : 'Add study PDFs, slides, or subfolders inside this directory on your computer.'}
              </p>
            </div>
          ) : viewMode === 'list' ? (
            <div className="divide-y divide-line">
              {/* Table header */}
              <div className="hidden sm:grid sm:grid-cols-[minmax(0,1fr)_140px_110px_84px_138px] items-center gap-3 bg-elevated/50 px-4 py-2 text-[11px] font-medium uppercase tracking-wider text-faint">
                <span>Name</span>
                <span>Type</span>
                <span>Modified</span>
                <span className="text-right">Size</span>
                <span className="text-right">Actions</span>
              </div>

              {visibleEntries.map((entry) => {
                const isDir = entry.kind === 'directory';
                const cls = isDir ? null : classifyFileExtension(entry.name);
                const EntryIcon = isDir ? Folder : getCategoryIcon(cls!.category);
                const iconColor = isDir ? '#f59e0b' : cls!.color;
                const isSelected = selectedName === entry.name;
                const modifiedLabel = entry.lastModified
                  ? formatDateShort(new Date(entry.lastModified).toISOString().slice(0, 10))
                  : '—';

                return (
                  <div
                    key={`${entry.kind}-${entry.name}`}
                    onClick={() => setSelectedName(entry.name)}
                    onDoubleClick={(e) => {
                      if ((e.target as HTMLElement).closest('button')) return;
                      void handleOpenEntry(entry);
                    }}
                    className={cn(
                      'grid grid-cols-[minmax(0,1fr)_auto] sm:grid-cols-[minmax(0,1fr)_140px_110px_84px_138px] items-center gap-3 px-4 py-2.5 cursor-pointer select-none transition-colors',
                      isSelected
                        ? 'bg-accent-soft/45 ring-1 ring-inset ring-accent/40'
                        : 'hover:bg-elevated/50',
                    )}
                    title={
                      isDir
                        ? 'Double-click to open folder'
                        : cls?.defaultAction === 'browser'
                          ? 'Double-click to open in browser'
                          : 'Double-click to choose app to open with'
                    }
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div
                        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md"
                        style={{ background: `${iconColor}1c`, color: iconColor }}
                      >
                        <EntryIcon size={16} />
                      </div>
                      <span className="truncate text-sm font-medium text-ink">{entry.name}</span>
                    </div>

                    <span className="hidden sm:inline-block truncate text-xs text-muted">
                      {isDir ? 'Folder' : cls!.label}
                    </span>

                    <span className="hidden sm:inline-block truncate text-xs text-faint">
                      {modifiedLabel}
                    </span>

                    <span className="hidden sm:inline-block text-right text-xs text-muted tabular">
                      {isDir ? '—' : formatFileSize(entry.size) || '0 B'}
                    </span>

                    <div className="flex items-center justify-end gap-1 shrink-0">
                      <button
                        type="button"
                        className="btn-outline btn-xs gap-1 text-accent border-accent/40"
                        onClick={() => void handleOpenEntry(entry)}
                      >
                        <ExternalLink size={11} />
                        Open
                      </button>

                      {!isDir && (
                        <>
                          <button
                            type="button"
                            className="btn-ghost btn-xs h-7 w-7 p-0 text-muted hover:text-ink"
                            onClick={() => void openFileEntry(entry, true)}
                            title="Open with..."
                            aria-label={`Open ${entry.name} with...`}
                          >
                            <MoreHorizontal size={14} />
                          </button>
                          <button
                            type="button"
                            className="btn-ghost btn-xs h-7 w-7 p-0 text-muted hover:text-accent"
                            onClick={() =>
                              void onPinFile(
                                entry.handle as FSFileHandle,
                                { name: entry.name, size: entry.size },
                                relativeSegments,
                              )
                            }
                            title="Pin to Materials"
                            aria-label={`Pin ${entry.name} to Materials`}
                          >
                            <Pin size={13} />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="grid gap-3 p-4 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4">
              {visibleEntries.map((entry) => {
                const isDir = entry.kind === 'directory';
                const cls = isDir ? null : classifyFileExtension(entry.name);
                const EntryIcon = isDir ? Folder : getCategoryIcon(cls!.category);
                const iconColor = isDir ? '#f59e0b' : cls!.color;
                const isSelected = selectedName === entry.name;

                return (
                  <div
                    key={`${entry.kind}-${entry.name}`}
                    onClick={() => setSelectedName(entry.name)}
                    onDoubleClick={(e) => {
                      if ((e.target as HTMLElement).closest('button')) return;
                      void handleOpenEntry(entry);
                    }}
                    className={cn(
                      'flex flex-col justify-between rounded-lg border p-3 cursor-pointer select-none transition-all',
                      isSelected
                        ? 'border-accent/60 bg-accent-soft/40 ring-1 ring-accent/40'
                        : 'border-line bg-surface hover:border-accent/35 hover:bg-elevated/40',
                    )}
                  >
                    <div className="space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div
                          className="flex h-10 w-10 items-center justify-center rounded-lg"
                          style={{ background: `${iconColor}1c`, color: iconColor }}
                        >
                          <EntryIcon size={20} />
                        </div>
                        {!isDir && (
                          <div className="flex items-center gap-0.5">
                            <button
                              type="button"
                              className="btn-ghost btn-xs h-7 w-7 p-0 text-muted hover:text-ink"
                              onClick={() => void openFileEntry(entry, true)}
                              title="Open with..."
                              aria-label={`Open ${entry.name} with...`}
                            >
                              <MoreHorizontal size={13} />
                            </button>
                            <button
                              type="button"
                              className="btn-ghost btn-xs h-7 w-7 p-0 text-muted hover:text-accent"
                              onClick={() =>
                                void onPinFile(
                                  entry.handle as FSFileHandle,
                                  { name: entry.name, size: entry.size },
                                  relativeSegments,
                                )
                              }
                              title="Pin to Materials"
                              aria-label={`Pin ${entry.name} to Materials`}
                            >
                              <Pin size={13} />
                            </button>
                          </div>
                        )}
                      </div>
                      <p className="truncate text-sm font-medium text-ink" title={entry.name}>
                        {entry.name}
                      </p>
                    </div>

                    <div className="mt-3 flex items-center justify-between border-t border-line/60 pt-2 text-[11px] text-muted">
                      <span>{isDir ? 'Folder' : formatFileSize(entry.size) || cls!.label}</span>
                      <button
                        type="button"
                        className="font-medium text-accent hover:underline"
                        onClick={() => void handleOpenEntry(entry)}
                      >
                        Open
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Explorer status footer */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line bg-elevated/40 px-4 py-2 text-[11px] text-muted">
            <span>
              {folderCount} {folderCount === 1 ? 'folder' : 'folders'} · {fileCount}{' '}
              {fileCount === 1 ? 'file' : 'files'}
            </span>
            <span>
              Double-click a folder to open · Double-click PDF/media for browser · Office files
              prompt app choice
            </span>
          </div>
        </Card>
      )}
    </div>
  );
}
