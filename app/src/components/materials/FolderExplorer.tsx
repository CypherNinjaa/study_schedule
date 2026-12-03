import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import {
  ArrowLeft,
  ArrowUp,
  ChevronRight,
  Cloud,
  Copy,
  Eye,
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
  type FSDirectoryHandle,
  type FSFileHandle,
} from '@/services/fileStorage';
import {
  getDriveServerSnapshot,
  getDriveStateSnapshot,
  listDriveFolderEntries,
  reconnectGoogleDrive,
  subscribeDriveState,
  type DriveFolderEntry,
} from '@/services/googleDrive';
import {
  classifyFileExtension,
  formatFileSize,
  joinLocalPath,
  resolveViewerMode,
  sortFolderEntries,
  stripFileExtension,
  type FolderSortKey,
} from '@/services/materialUtils';
import { getCategoryIcon } from '@/components/materials/categoryIcons';
import type { OpenWithTarget } from '@/components/materials/OpenWithModal';
import type { MaterialViewerTarget } from '@/components/materials/viewerTypes';
import { GoogleMark } from '@/components/ui/GoogleMark';
import { Card } from '@/components/ui/Primitives';
import { useFeedbackStore } from '@/store/useFeedbackStore';
import { formatDateShort } from '@/utils/date';
import { cn } from '@/utils/misc';

interface LocalBreadcrumb {
  name: string;
  handle: FSDirectoryHandle;
}

interface CloudBreadcrumb {
  name: string;
  folderId: string;
}

interface ExplorerItem {
  id: string;
  name: string;
  kind: 'file' | 'directory';
  size?: number;
  lastModified?: number;
  localHandle?: FSFileHandle | FSDirectoryHandle;
  driveEntry?: DriveFolderEntry;
}

type ExplorerStatus =
  | 'loading'
  | 'ready'
  | 'unlinked'
  | 'permission-required'
  | 'auth-required'
  | 'error';

export function FolderExplorer({
  material,
  onBack,
  onOpenWith,
  onOpenInViewer,
  onPinFile,
  onPinCloudFile,
  onLinkFolder,
}: {
  material: StudyMaterial;
  onBack: () => void;
  onOpenWith: (target: OpenWithTarget) => void;
  onOpenInViewer: (target: MaterialViewerTarget) => void;
  onPinFile: (
    fileHandle: FSFileHandle,
    fileMeta: { name: string; size?: number },
    relativeSegments: string[],
  ) => Promise<void>;
  onPinCloudFile?: (entry: DriveFolderEntry) => void;
  onLinkFolder: (material: StudyMaterial) => Promise<FSDirectoryHandle | null>;
}) {
  const toast = useFeedbackStore((s) => s.toast);
  const driveState = useSyncExternalStore(
    subscribeDriveState,
    getDriveStateSnapshot,
    getDriveServerSnapshot,
  );
  const isCloudFolder = Boolean(
    material.driveFileId && (material.cloudProvider === 'gdrive' || !material.fileHandleKey),
  );

  const [rootHandle, setRootHandle] = useState<FSDirectoryHandle | null>(null);
  const [localStack, setLocalStack] = useState<LocalBreadcrumb[]>([]);
  const [driveStack, setDriveStack] = useState<CloudBreadcrumb[]>([]);
  const [items, setItems] = useState<ExplorerItem[]>([]);
  const [status, setStatus] = useState<ExplorerStatus>('loading');
  const [errorMessage, setErrorMessage] = useState('');
  const [selectedName, setSelectedName] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [sortBy, setSortBy] = useState<FolderSortKey>('name');
  const [viewMode, setViewMode] = useState<'list' | 'grid'>('list');

  const currentLocalHandle =
    localStack.length > 0 ? localStack[localStack.length - 1].handle : rootHandle;
  const currentDriveFolderId =
    driveStack.length > 0 ? driveStack[driveStack.length - 1].folderId : (material.driveFileId ?? null);

  const relativeSegments = useMemo(
    () => (isCloudFolder ? driveStack.map((s) => s.name) : localStack.map((s) => s.name)),
    [isCloudFolder, driveStack, localStack],
  );
  const depth = isCloudFolder ? driveStack.length : localStack.length;

  const loadLocalDirectory = useCallback(
    async (dir: FSDirectoryHandle, requestPermission: boolean) => {
      setStatus('loading');
      setErrorMessage('');
      const res = await listDirectoryEntries(dir, { requestPermission });
      if (res.status === 'ok') {
        setItems(
          res.entries.map((e) => ({
            id: `${e.kind}:${e.name}`,
            name: e.name,
            kind: e.kind,
            size: e.size,
            lastModified: e.lastModified,
            localHandle: e.handle,
          })),
        );
        setStatus('ready');
      } else if (res.status === 'permission-required') {
        setItems([]);
        setStatus('permission-required');
      } else {
        setItems([]);
        setStatus('error');
        setErrorMessage(res.error || 'Could not read folder contents.');
      }
    },
    [],
  );

  const loadCloudDirectory = useCallback(async (folderId: string) => {
    setStatus('loading');
    setErrorMessage('');
    const res = await listDriveFolderEntries(folderId);
    if (res.status === 'ok') {
      setItems(
        res.entries.map((e) => ({
          id: e.id,
          name: e.name,
          kind: e.kind,
          size: e.size,
          lastModified: e.lastModified,
          driveEntry: e,
        })),
      );
      setStatus('ready');
    } else if (res.status === 'auth-required') {
      setItems([]);
      setStatus('auth-required');
    } else {
      setItems([]);
      setStatus('error');
      setErrorMessage(res.error || 'Could not read Google Drive folder contents.');
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function init() {
      setLocalStack([]);
      setDriveStack([]);
      setSelectedName(null);
      setSearch('');

      if (isCloudFolder && material.driveFileId) {
        await loadCloudDirectory(material.driveFileId);
        return;
      }

      if (!material.fileHandleKey) {
        setRootHandle(null);
        setItems([]);
        setStatus('unlinked');
        return;
      }

      setStatus('loading');
      const handle = await getMaterialDirectoryHandle(material.fileHandleKey);
      if (cancelled) return;

      if (!handle) {
        setRootHandle(null);
        setItems([]);
        setStatus('unlinked');
        return;
      }

      setRootHandle(handle);
      await loadLocalDirectory(handle, false);
    }
    void init();
    return () => {
      cancelled = true;
    };
  }, [
    isCloudFolder,
    material.driveFileId,
    material.fileHandleKey,
    loadLocalDirectory,
    loadCloudDirectory,
  ]);

  const visibleItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    const filtered = q ? items.filter((e) => e.name.toLowerCase().includes(q)) : items;
    return sortFolderEntries(filtered, sortBy);
  }, [items, search, sortBy]);

  const folderCount = useMemo(
    () => visibleItems.filter((e) => e.kind === 'directory').length,
    [visibleItems],
  );
  const fileCount = visibleItems.length - folderCount;

  const navigateUp = useCallback(async () => {
    if (isCloudFolder) {
      if (driveStack.length === 0) return;
      const nextStack = driveStack.slice(0, -1);
      const targetId =
        nextStack.length > 0
          ? nextStack[nextStack.length - 1].folderId
          : material.driveFileId;
      setDriveStack(nextStack);
      setSelectedName(null);
      setSearch('');
      if (targetId) await loadCloudDirectory(targetId);
      return;
    }

    if (localStack.length === 0) return;
    const nextStack = localStack.slice(0, -1);
    const target = nextStack.length > 0 ? nextStack[nextStack.length - 1].handle : rootHandle;
    setLocalStack(nextStack);
    setSelectedName(null);
    setSearch('');
    if (target) await loadLocalDirectory(target, false);
  }, [
    isCloudFolder,
    driveStack,
    material.driveFileId,
    loadCloudDirectory,
    localStack,
    rootHandle,
    loadLocalDirectory,
  ]);

  const navigateToLevel = useCallback(
    async (index: number) => {
      if (isCloudFolder) {
        if (index < 0) {
          setDriveStack([]);
          setSelectedName(null);
          setSearch('');
          if (material.driveFileId) await loadCloudDirectory(material.driveFileId);
          return;
        }
        const nextStack = driveStack.slice(0, index + 1);
        const targetId = nextStack[nextStack.length - 1]?.folderId;
        setDriveStack(nextStack);
        setSelectedName(null);
        setSearch('');
        if (targetId) await loadCloudDirectory(targetId);
        return;
      }

      if (index < 0) {
        setLocalStack([]);
        setSelectedName(null);
        setSearch('');
        if (rootHandle) await loadLocalDirectory(rootHandle, false);
        return;
      }
      const nextStack = localStack.slice(0, index + 1);
      const target = nextStack[nextStack.length - 1]?.handle;
      setLocalStack(nextStack);
      setSelectedName(null);
      setSearch('');
      if (target) await loadLocalDirectory(target, false);
    },
    [
      isCloudFolder,
      driveStack,
      material.driveFileId,
      loadCloudDirectory,
      localStack,
      rootHandle,
      loadLocalDirectory,
    ],
  );

  const openFileItem = useCallback(
    async (item: ExplorerItem, forceAskApp = false) => {
      if (item.kind !== 'file') return;

      if (item.driveEntry) {
        if (!forceAskApp) {
          onOpenInViewer({
            title: stripFileExtension(item.name) || item.name,
            fileName: item.name,
            fileSize: item.size,
            mimeType: item.driveEntry.mimeType,
            driveFileId: item.driveEntry.id,
            driveWebViewLink: item.driveEntry.webViewLink || null,
          });
          return;
        }

        onOpenWith({
          title: stripFileExtension(item.name) || item.name,
          fileName: item.name,
          fileSize: item.size,
          mimeType: item.driveEntry.mimeType,
          handle: null,
          fullPath: null,
          driveFileId: item.driveEntry.id,
          driveWebViewLink: item.driveEntry.webViewLink || null,
        });
        return;
      }

      if (!item.localHandle) return;
      const fileHandle = item.localHandle as FSFileHandle;
      const fullPath = joinLocalPath(material.filePath, [...relativeSegments, item.name]);
      const viewerMode = resolveViewerMode(item.name);

      if (
        !forceAskApp &&
        (viewerMode === 'pdf' ||
          viewerMode === 'image' ||
          viewerMode === 'video' ||
          viewerMode === 'audio' ||
          viewerMode === 'epub' ||
          viewerMode === 'text')
      ) {
        onOpenInViewer({
          title: stripFileExtension(item.name) || item.name,
          fileName: item.name,
          fileSize: item.size,
          localHandle: fileHandle,
          fullPath,
        });
        return;
      }

      onOpenWith({
        title: stripFileExtension(item.name) || item.name,
        fileName: item.name,
        fileSize: item.size,
        handle: fileHandle,
        fullPath,
      });
    },
    [material.filePath, relativeSegments, onOpenInViewer, onOpenWith],
  );

  const handleOpenEntry = useCallback(
    async (item: ExplorerItem) => {
      if (item.kind === 'directory') {
        if (item.driveEntry) {
          setDriveStack((prev) => [...prev, { name: item.name, folderId: item.driveEntry!.id }]);
          setSelectedName(null);
          setSearch('');
          await loadCloudDirectory(item.driveEntry.id);
          return;
        }
        if (item.localHandle) {
          const dir = item.localHandle as FSDirectoryHandle;
          setLocalStack((prev) => [...prev, { name: item.name, handle: dir }]);
          setSelectedName(null);
          setSearch('');
          await loadLocalDirectory(dir, false);
        }
        return;
      }
      await openFileItem(item, false);
    },
    [loadCloudDirectory, loadLocalDirectory, openFileItem],
  );

  const handleConnectFolder = async () => {
    const dir = await onLinkFolder(material);
    if (!dir) return;
    setRootHandle(dir);
    setLocalStack([]);
    setSelectedName(null);
    await loadLocalDirectory(dir, true);
  };

  const handleSignInDriveForFolder = async () => {
    try {
      await reconnectGoogleDrive();
      if (currentDriveFolderId) {
        await loadCloudDirectory(currentDriveFolderId);
      }
    } catch (err) {
      toast({
        kind: 'error',
        title: 'Google Drive sign-in failed',
        message: err instanceof Error ? err.message : 'Unable to connect Google Drive.',
      });
    }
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

    if (e.key === 'Backspace' && depth > 0) {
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
      const match = visibleItems.find((item) => item.name === selectedName);
      if (match) {
        e.preventDefault();
        void handleOpenEntry(match);
      }
    }
  };

  const displayCurrentPath =
    joinLocalPath(material.filePath, relativeSegments) ||
    [material.fileName || material.title, ...relativeSegments].join(' / ');

  const breadcrumbs: { name: string }[] = isCloudFolder ? driveStack : localStack;

  return (
    <div
      className="space-y-4 outline-none"
      tabIndex={0}
      onKeyDown={handleKeyDown}
      aria-label={`Folder explorer for ${material.title}`}
    >
      {/* Top Breadcrumb & Toolbar */}
      <Card className="p-3 sm:p-3.5 space-y-2.5 sm:space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="order-1 flex items-center gap-1.5 shrink-0">
            <button type="button" className="btn-outline btn-xs gap-1 shrink-0" onClick={onBack}>
              <ArrowLeft size={13} /> Materials
            </button>

            <button
              type="button"
              className="btn-icon h-7 w-7 shrink-0"
              onClick={() => void navigateUp()}
              disabled={depth === 0}
              title="Up one level (Backspace)"
              aria-label="Up one level"
            >
              <ArrowUp size={14} />
            </button>
          </div>

          {/* Breadcrumb path — full-width second row on mobile so folder names never clip */}
          <nav
            aria-label="Folder breadcrumb"
            className="order-3 sm:order-2 flex w-full sm:w-auto sm:flex-1 items-center gap-1 overflow-x-auto rounded-ctl border border-line bg-elevated/60 px-2.5 py-1.5 sm:py-1 text-xs min-w-0 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            <button
              type="button"
              onClick={() => void navigateToLevel(-1)}
              className={cn(
                'flex items-center gap-1.5 whitespace-nowrap font-medium transition-colors',
                depth === 0 ? 'text-accent' : 'text-muted hover:text-ink',
              )}
            >
              {isCloudFolder ? (
                <Cloud size={13} className="text-sky-400 shrink-0" />
              ) : (
                <FolderOpen size={13} className="text-amber-500 shrink-0" />
              )}
              <span>{material.title}</span>
            </button>

            {breadcrumbs.map((seg, idx) => {
              const isLast = idx === breadcrumbs.length - 1;
              return (
                <div key={`${seg.name}-${idx}`} className="flex items-center gap-1 shrink-0">
                  <ChevronRight size={12} className="text-faint" />
                  <button
                    type="button"
                    onClick={() => void navigateToLevel(idx)}
                    className={cn(
                      'whitespace-nowrap rounded px-1 py-0.5 transition-colors',
                      isLast ? 'font-semibold text-accent' : 'text-muted hover:text-ink',
                    )}
                  >
                    {seg.name}
                  </button>
                </div>
              );
            })}
          </nav>

          <div className="order-2 sm:order-3 flex items-center gap-1.5 shrink-0">
            {(isCloudFolder ? currentDriveFolderId : currentLocalHandle) && (
              <button
                type="button"
                className="btn-icon h-8 w-8"
                onClick={() =>
                  isCloudFolder
                    ? currentDriveFolderId && void loadCloudDirectory(currentDriveFolderId)
                    : currentLocalHandle && void loadLocalDirectory(currentLocalHandle, false)
                }
                title="Refresh folder contents"
                aria-label="Refresh folder"
              >
                <RefreshCw size={14} />
              </button>
            )}
            {!isCloudFolder && (
              <button
                type="button"
                className="btn-outline btn-xs gap-1"
                onClick={() => void handleConnectFolder()}
                title="Link or change local folder"
              >
                <Folder size={13} />
                {rootHandle ? 'Change folder' : 'Link folder'}
              </button>
            )}
          </div>
        </div>

        {/* Search + Sort + View controls */}
        {status === 'ready' && (
          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-line/60">
            <div className="relative min-w-0 w-full sm:flex-1 sm:max-w-sm">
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

            <div className="flex w-full items-center justify-between gap-2 sm:w-auto">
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

      {/* Status states */}
      {status === 'loading' && (
        <Card className="p-10 text-center">
          <p className="text-sm font-medium text-ink">Reading folder contents...</p>
          <p className="mt-1 text-xs text-muted">{displayCurrentPath}</p>
        </Card>
      )}

      {status === 'auth-required' && (
        <Card className="p-8">
          <div className="mx-auto max-w-md text-center space-y-3">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-sky-500/15 text-sky-400">
              <Cloud size={24} />
            </div>
            <h3 className="text-base font-semibold text-ink">
              {driveState.account
                ? `Resume Google Drive to browse “${material.title}”`
                : `Connect Google Drive to browse “${material.title}”`}
            </h3>
            <p className="text-xs leading-relaxed text-muted">
              {driveState.account
                ? `Click once to resume your ${driveState.account.email || 'Google'} session and browse files directly inside StudyOS.`
                : 'Sign in with Google once to list all subfolders and open files directly inside StudyOS.'}
            </p>
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              <button
                type="button"
                className="btn-primary btn-sm gap-2"
                onClick={() => void handleSignInDriveForFolder()}
              >
                <GoogleMark size={15} />{' '}
                {driveState.account ? 'Resume Google Drive' : 'Sign in with Google Drive'}
              </button>
              <button type="button" className="btn-outline btn-sm" onClick={onBack}>
                Back
              </button>
            </div>
          </div>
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
              Grant read permission for &ldquo;{currentLocalHandle?.name || material.title}&rdquo;
            </h3>
            <p className="text-xs leading-relaxed text-muted">
              Browsers ask once per session before letting StudyOS list files inside a linked local
              folder.
            </p>
            <div className="flex items-center justify-center gap-2 pt-1">
              <button
                type="button"
                className="btn-primary btn-sm gap-1.5"
                onClick={() =>
                  currentLocalHandle && void loadLocalDirectory(currentLocalHandle, true)
                }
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
            {!isCloudFolder && (
              <button
                type="button"
                className="btn-primary btn-sm"
                onClick={() => void handleConnectFolder()}
              >
                Re-link Folder
              </button>
            )}
            <button type="button" className="btn-outline btn-sm" onClick={onBack}>
              Back
            </button>
          </div>
        </Card>
      )}

      {status === 'ready' && (
        <Card className="overflow-hidden">
          {visibleItems.length === 0 ? (
            <div className="p-10 text-center space-y-2">
              <FolderOpen size={24} className="mx-auto text-muted" />
              <p className="text-sm font-medium text-ink">
                {search.trim() ? 'No matching files or folders' : 'This folder is empty'}
              </p>
              <p className="text-xs text-muted">
                {search.trim()
                  ? 'Try clearing your filter or checking another subfolder.'
                  : 'This folder currently has no files inside it.'}
              </p>
            </div>
          ) : viewMode === 'list' ? (
            <div className="divide-y divide-line">
              <div className="hidden sm:grid sm:grid-cols-[minmax(0,1fr)_140px_110px_84px_138px] items-center gap-3 bg-elevated/50 px-4 py-2 text-[11px] font-medium uppercase tracking-wider text-faint">
                <span>Name</span>
                <span>Type</span>
                <span>Modified</span>
                <span className="text-right">Size</span>
                <span className="text-right">Actions</span>
              </div>

              {visibleItems.map((item) => {
                const isDir = item.kind === 'directory';
                const cls = isDir ? null : classifyFileExtension(item.name);
                const EntryIcon = isDir ? Folder : getCategoryIcon(cls!.category);
                const iconColor = isDir ? (isCloudFolder ? '#38bdf8' : '#f59e0b') : cls!.color;
                const isSelected = selectedName === item.name;
                const modifiedLabel = item.lastModified
                  ? formatDateShort(new Date(item.lastModified).toISOString().slice(0, 10))
                  : '—';

                return (
                  <div
                    key={item.id}
                    onClick={() => setSelectedName(item.name)}
                    onDoubleClick={(e) => {
                      if ((e.target as HTMLElement).closest('button')) return;
                      void handleOpenEntry(item);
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
                        : item.driveEntry || cls?.defaultAction === 'browser'
                          ? 'Double-click to preview inside StudyOS'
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
                      <span className="truncate text-sm font-medium text-ink">{item.name}</span>
                    </div>

                    <span className="hidden sm:inline-block truncate text-xs text-muted">
                      {isDir ? 'Folder' : cls!.label}
                    </span>

                    <span className="hidden sm:inline-block truncate text-xs text-faint">
                      {modifiedLabel}
                    </span>

                    <span className="hidden sm:inline-block text-right text-xs text-muted tabular">
                      {isDir ? '—' : formatFileSize(item.size) || '0 B'}
                    </span>

                    <div className="flex items-center justify-end gap-1 shrink-0">
                      <button
                        type="button"
                        className="btn-outline btn-xs gap-1 text-accent border-accent/40"
                        onClick={() => void handleOpenEntry(item)}
                      >
                        {isDir ? <FolderOpen size={11} /> : <Eye size={11} />}
                        Open
                      </button>

                      {!isDir && (
                        <>
                          <button
                            type="button"
                            className="btn-ghost btn-xs h-7 w-7 p-0 text-muted hover:text-ink"
                            onClick={() => void openFileItem(item, true)}
                            title="Open with..."
                            aria-label={`Open ${item.name} with...`}
                          >
                            <MoreHorizontal size={14} />
                          </button>
                          {(item.localHandle || (item.driveEntry && onPinCloudFile)) && (
                            <button
                              type="button"
                              className="btn-ghost btn-xs h-7 w-7 p-0 text-muted hover:text-accent"
                              onClick={() => {
                                if (item.driveEntry && onPinCloudFile) {
                                  onPinCloudFile(item.driveEntry);
                                } else if (item.localHandle) {
                                  void onPinFile(
                                    item.localHandle as FSFileHandle,
                                    { name: item.name, size: item.size },
                                    relativeSegments,
                                  );
                                }
                              }}
                              title="Pin to Materials"
                              aria-label={`Pin ${item.name} to Materials`}
                            >
                              <Pin size={13} />
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="grid gap-3 p-4 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4">
              {visibleItems.map((item) => {
                const isDir = item.kind === 'directory';
                const cls = isDir ? null : classifyFileExtension(item.name);
                const EntryIcon = isDir ? Folder : getCategoryIcon(cls!.category);
                const iconColor = isDir ? (isCloudFolder ? '#38bdf8' : '#f59e0b') : cls!.color;
                const isSelected = selectedName === item.name;

                return (
                  <div
                    key={item.id}
                    onClick={() => setSelectedName(item.name)}
                    onDoubleClick={(e) => {
                      if ((e.target as HTMLElement).closest('button')) return;
                      void handleOpenEntry(item);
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
                              onClick={() => void openFileItem(item, true)}
                              title="Open with..."
                              aria-label={`Open ${item.name} with...`}
                            >
                              <MoreHorizontal size={13} />
                            </button>
                            {(item.localHandle || (item.driveEntry && onPinCloudFile)) && (
                              <button
                                type="button"
                                className="btn-ghost btn-xs h-7 w-7 p-0 text-muted hover:text-accent"
                                onClick={() => {
                                  if (item.driveEntry && onPinCloudFile) {
                                    onPinCloudFile(item.driveEntry);
                                  } else if (item.localHandle) {
                                    void onPinFile(
                                      item.localHandle as FSFileHandle,
                                      { name: item.name, size: item.size },
                                      relativeSegments,
                                    );
                                  }
                                }}
                                title="Pin to Materials"
                                aria-label={`Pin ${item.name} to Materials`}
                              >
                                <Pin size={13} />
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                      <p className="truncate text-sm font-medium text-ink" title={item.name}>
                        {item.name}
                      </p>
                    </div>

                    <div className="mt-3 flex items-center justify-between border-t border-line/60 pt-2 text-[11px] text-muted">
                      <span>{isDir ? 'Folder' : formatFileSize(item.size) || cls!.label}</span>
                      <button
                        type="button"
                        className="font-medium text-accent hover:underline"
                        onClick={() => void handleOpenEntry(item)}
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
              Double-click a folder to browse · Double-click files to open directly inside
              StudyOS
            </span>
          </div>
        </Card>
      )}
    </div>
  );
}
