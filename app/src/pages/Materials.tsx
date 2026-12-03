import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  Check,
  Cloud,
  Edit2,
  ExternalLink,
  Eye,
  File,
  FileText,
  Folder,
  FolderOpen,
  Grid,
  Image as ImageIcon,
  LayoutList,
  Link as LinkIcon,
  Loader2,
  LogOut,
  Music,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  Video,
} from 'lucide-react';
import type { MaterialType, StudyMaterial } from '@/types';
import { addMaterial, deleteMaterial, recordMaterialOpened, updateMaterial } from '@/store/actions';
import { useDataStore } from '@/store/useDataStore';
import { useData } from '@/hooks/useMetrics';
import { useFeedbackStore } from '@/store/useFeedbackStore';
import { Card, PageHeader, StatCard } from '@/components/ui/Primitives';
import { DriveSyncOverlay } from '@/components/ui/DriveSyncOverlay';
import { GoogleMark } from '@/components/ui/GoogleMark';
import { Modal } from '@/components/ui/Modal';
import { FolderExplorer } from '@/components/materials/FolderExplorer';
import { MaterialViewer } from '@/components/materials/MaterialViewer';
import { OpenWithModal, type OpenWithTarget } from '@/components/materials/OpenWithModal';
import type { MaterialViewerTarget } from '@/components/materials/viewerTypes';
import { confirmAction } from '@/utils/confirm';
import { formatDateShort } from '@/utils/date';
import { cn } from '@/utils/misc';
import { deleteCachedDriveFile } from '@/services/driveFileCache';
import {
  deleteMaterialHandle,
  getMaterialHandle,
  isDirectoryPickerSupported,
  pickMaterialDirectory,
  pickMaterialFile,
  saveMaterialDirectoryHandle,
  saveMaterialHandle,
  type FSDirectoryHandle,
  type FSFileHandle,
} from '@/services/fileStorage';
import {
  buildMaterialViewHash,
  classifyFileExtension,
  extractGoogleDriveUrlInfo,
  formatFileSize,
  joinLocalPath,
  parseMaterialViewHash,
  resolveViewerMode,
  stripFileExtension,
} from '@/services/materialUtils';
import {
  connectGoogleDrive,
  disconnectGoogleDrive,
  getDriveServerSnapshot,
  getDriveStateSnapshot,
  isGoogleDriveConfigured,
  markDriveLocalDirty,
  reconnectGoogleDrive,
  scheduleDriveWorkspaceSync,
  subscribeDriveState,
  syncWorkspaceWithDrive,
  trashDriveFile,
  uploadFileToDrive,
  uploadFolderToDrive,
  type DriveFolderEntry,
} from '@/services/googleDrive';

function triggerImmediateDriveSync(): void {
  if (!getDriveStateSnapshot().session) return;
  markDriveLocalDirty();
  scheduleDriveWorkspaceSync(
    () => useDataStore.getState().data,
    (remote) => useDataStore.getState().applyDriveWorkspace(remote),
    { delayMs: 1500 },
  );
}

const TYPE_CONFIG: Record<MaterialType, { label: string; icon: typeof FileText; color: string }> = {
  pdf: { label: 'PDF Document', icon: FileText, color: '#ef4444' },
  video: { label: 'Video Lecture', icon: Video, color: '#6366f1' },
  audio: { label: 'Audio / Podcast', icon: Music, color: '#a855f7' },
  image: { label: 'Diagram / Image', icon: ImageIcon, color: '#0ea5e9' },
  link: { label: 'Web Link', icon: LinkIcon, color: '#10b981' },
  folder: { label: 'Folder', icon: Folder, color: '#f59e0b' },
  other: { label: 'Other File', icon: File, color: '#64748b' },
};

function getMaterialBadgeLabel(m: StudyMaterial): string {
  if (m.type === 'folder') {
    if (m.cloudProvider === 'gdrive' || m.driveFileId) return 'Cloud Folder';
    return m.fileHandleKey ? 'Linked Folder' : 'Folder Path';
  }
  return (TYPE_CONFIG[m.type] || TYPE_CONFIG.other).label;
}

export function Materials() {
  const data = useData();
  const toast = useFeedbackStore((s) => s.toast);
  const materials = useMemo(() => data.studyMaterials ?? [], [data.studyMaterials]);

  const [search, setSearch] = useState('');
  const [selectedSubject, setSelectedSubject] = useState('');
  const [selectedType, setSelectedType] = useState<string>('all');
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<StudyMaterial | null>(null);
  const [activeFolderId, setActiveFolderId] = useState<string | null>(null);
  const [selectedMaterialId, setSelectedMaterialId] = useState<string | null>(null);
  const [openWithTarget, setOpenWithTarget] = useState<OpenWithTarget | null>(null);
  const [viewerTarget, setViewerTarget] = useState<MaterialViewerTarget | null>(null);
  const [driveConnecting, setDriveConnecting] = useState(false);
  const [manualSyncing, setManualSyncing] = useState(false);

  const subjectsById = useMemo(
    () => new Map(data.subjects.map((s) => [s.id, s])),
    [data.subjects],
  );

  const openInMaterialViewer = useCallback(
    (target: MaterialViewerTarget, opts?: { pushHistory?: boolean }) => {
      setViewerTarget(target);
      if (opts?.pushHistory !== false && (target.materialId || target.driveFileId)) {
        const nextHash = buildMaterialViewHash({
          materialId: target.materialId,
          driveFileId: target.driveFileId || undefined,
          fileName: target.fileName,
          mimeType: target.mimeType,
          driveLinkKind: target.driveLinkKind,
        });
        if (window.location.hash !== nextHash) {
          window.history.pushState({ materialViewer: true }, '', nextHash);
        }
      }
    },
    [],
  );

  const closeMaterialViewer = useCallback(() => {
    setViewerTarget(null);
    if (parseMaterialViewHash(window.location.hash)) {
      window.history.replaceState(null, '', '#/materials');
    }
  }, []);

  const syncViewerFromHash = useCallback(() => {
    const parsed = parseMaterialViewHash(window.location.hash);
    if (!parsed) {
      setViewerTarget(null);
      return;
    }

    if (parsed.materialId) {
      const found = materials.find((item) => item.id === parsed.materialId);
      if (!found) return;
      const subj = found.subjectId ? subjectsById.get(found.subjectId) : undefined;
      const driveLinkInfo = found.url ? extractGoogleDriveUrlInfo(found.url) : null;
      if (found.driveFileId || driveLinkInfo) {
        setViewerTarget({
          materialId: found.id,
          title: found.title,
          fileName: found.fileName || found.title,
          fileSize: found.fileSize,
          mimeType: found.mimeType,
          subjectCode: subj?.code,
          subjectColor: subj?.color,
          driveFileId: found.driveFileId || driveLinkInfo?.fileId,
          driveWebViewLink: found.driveWebViewLink || found.url,
          driveLinkKind: driveLinkInfo?.kind,
          fullPath: found.filePath || null,
        });
      } else if (found.fileHandleKey) {
        void getMaterialHandle(found.fileHandleKey).then((handle) => {
          if (!handle) return;
          setViewerTarget({
            materialId: found.id,
            title: found.title,
            fileName: found.fileName || handle.name,
            fileSize: found.fileSize,
            mimeType: found.mimeType,
            subjectCode: subj?.code,
            subjectColor: subj?.color,
            localHandle: handle,
            fullPath: found.filePath || null,
          });
        });
      }
      return;
    }

    if (parsed.driveFileId) {
      setViewerTarget({
        title: stripFileExtension(parsed.fileName || 'Drive File') || parsed.fileName || 'Drive File',
        fileName: parsed.fileName || 'Drive File',
        mimeType: parsed.mimeType,
        driveFileId: parsed.driveFileId,
        driveLinkKind: parsed.driveLinkKind,
      });
    }
  }, [materials, subjectsById]);

  useEffect(() => {
    syncViewerFromHash();
  }, [syncViewerFromHash]);

  useEffect(() => {
    const onNav = () => syncViewerFromHash();
    window.addEventListener('popstate', onNav);
    window.addEventListener('hashchange', onNav);
    return () => {
      window.removeEventListener('popstate', onNav);
      window.removeEventListener('hashchange', onNav);
    };
  }, [syncViewerFromHash]);

  const driveState = useSyncExternalStore(
    subscribeDriveState,
    getDriveStateSnapshot,
    getDriveServerSnapshot,
  );
  const driveSession = driveState.session;
  const driveAccount = driveState.account;
  const driveSyncing = driveState.syncStatus === 'syncing';

  const syncMaterialsWithDrive = useCallback(
    async (opts?: { silent?: boolean; forceReconcile?: boolean }) => {
      if (!opts?.silent) setManualSyncing(true);
      try {
        const res = await syncWorkspaceWithDrive({
          getData: () => useDataStore.getState().data,
          applyRemote: (remote) => useDataStore.getState().applyDriveWorkspace(remote),
          mode: 'auto',
          silent: opts?.silent,
          forceReconcileMaterials: opts?.forceReconcile ?? true,
        });
        if (!opts?.silent) {
          if (!res.ok) {
            toast({
              kind: 'error',
              title: 'Google Drive sync failed',
              message: res.error || 'Could not sync materials.',
            });
          } else {
            const totalCount =
              res.totalMaterials ?? useDataStore.getState().data?.studyMaterials.length ?? 0;
            toast({
              kind: 'success',
              title: 'Google Drive synced',
              message:
                (res.addedMaterials ?? 0) > 0
                  ? `Found ${res.addedMaterials} Drive material(s). Total ${totalCount} items.`
                  : `${totalCount} study material(s) up to date across devices.`,
            });
          }
        }
        return res;
      } finally {
        if (!opts?.silent) setManualSyncing(false);
      }
    },
    [toast],
  );

  useEffect(() => {
    if (!driveSession?.accessToken) return;
    void syncMaterialsWithDrive({ silent: true, forceReconcile: true });
  }, [driveSession?.accessToken, syncMaterialsWithDrive]);

  const handleToggleDrive = async () => {
    if (driveSession) {
      disconnectGoogleDrive();
      toast({ kind: 'info', title: 'Google Drive disconnected' });
      return;
    }
    setDriveConnecting(true);
    try {
      const wasPaused = Boolean(driveAccount);
      const session = wasPaused
        ? await reconnectGoogleDrive()
        : await connectGoogleDrive({ prompt: 'select_account' });
      const syncRes = await syncMaterialsWithDrive({ silent: true, forceReconcile: true });
      const totalCount =
        syncRes.totalMaterials ?? useDataStore.getState().data?.studyMaterials.length ?? 0;
      toast({
        kind: 'success',
        title: wasPaused ? 'Google Drive resumed' : 'Google Drive connected',
        message:
          syncRes.ok && totalCount > 0
            ? `${session.email || 'Google Account'} · ${totalCount} material(s) synced.`
            : session.email || 'Ready to upload & access materials across devices.',
      });
    } catch (err) {
      toast({
        kind: 'error',
        title: 'Google Drive sign-in failed',
        message: err instanceof Error ? err.message : 'Unable to connect.',
      });
    } finally {
      setDriveConnecting(false);
    }
  };

  const activeFolder = useMemo(
    () => materials.find((m) => m.id === activeFolderId) ?? null,
    [materials, activeFolderId],
  );

  const filtered = useMemo(() => {
    return materials.filter((m) => {
      if (selectedSubject && m.subjectId !== selectedSubject) return false;
      if (selectedType !== 'all' && m.type !== selectedType) return false;
      if (search.trim()) {
        const q = search.toLowerCase();
        const inTitle = m.title.toLowerCase().includes(q);
        const inDesc = m.description.toLowerCase().includes(q);
        const inTags = m.tags.some((t) => t.toLowerCase().includes(q));
        const inFileName = (m.fileName || '').toLowerCase().includes(q);
        if (!inTitle && !inDesc && !inTags && !inFileName) return false;
      }
      return true;
    });
  }, [materials, selectedSubject, selectedType, search]);

  const handleOpenMaterial = async (m: StudyMaterial) => {
    recordMaterialOpened(m.id);

    if (m.type === 'folder') {
      setActiveFolderId(m.id);
      return;
    }

    const subj = m.subjectId ? subjectsById.get(m.subjectId) : undefined;

    if (m.type === 'link' && m.url) {
      const driveInfo = extractGoogleDriveUrlInfo(m.url);
      if (driveInfo) {
        openInMaterialViewer({
          materialId: m.id,
          title: m.title,
          fileName: m.fileName || m.title,
          fileSize: m.fileSize,
          mimeType: m.mimeType,
          subjectCode: subj?.code,
          subjectColor: subj?.color,
          driveFileId: driveInfo.fileId,
          driveWebViewLink: m.url,
          driveLinkKind: driveInfo.kind,
        });
        return;
      }
      window.open(m.url, '_blank', 'noopener,noreferrer');
      return;
    }

    if (m.driveFileId) {
      openInMaterialViewer({
        materialId: m.id,
        title: m.title,
        fileName: m.fileName || m.title,
        fileSize: m.fileSize,
        mimeType: m.mimeType,
        subjectCode: subj?.code,
        subjectColor: subj?.color,
        driveFileId: m.driveFileId,
        driveWebViewLink: m.driveWebViewLink || null,
        fullPath: m.filePath || null,
      });
      return;
    }

    if (m.fileHandleKey) {
      const handle = await getMaterialHandle(m.fileHandleKey);
      if (handle) {
        const fileName = m.fileName || handle.name;
        const viewerMode = resolveViewerMode(fileName, m.mimeType);
        if (
          viewerMode === 'pdf' ||
          viewerMode === 'image' ||
          viewerMode === 'video' ||
          viewerMode === 'audio' ||
          viewerMode === 'epub' ||
          viewerMode === 'text'
        ) {
          openInMaterialViewer({
            materialId: m.id,
            title: m.title,
            fileName,
            fileSize: m.fileSize,
            mimeType: m.mimeType,
            subjectCode: subj?.code,
            subjectColor: subj?.color,
            localHandle: handle,
            fullPath: m.filePath || null,
          });
          return;
        }
        setOpenWithTarget({
          materialId: m.id,
          title: m.title,
          fileName,
          fileSize: m.fileSize,
          mimeType: m.mimeType,
          handle,
          fullPath: m.filePath || null,
        });
        return;
      }
    }

    if (m.filePath) {
      const targetName = m.fileName || m.filePath.split(/[\\/]/).pop() || m.title;
      const cls = classifyFileExtension(targetName);
      if (cls.defaultAction === 'ask-app') {
        setOpenWithTarget({
          fileName: targetName,
          fileSize: m.fileSize,
          handle: null,
          fullPath: m.filePath,
        });
        return;
      }
      try {
        await navigator.clipboard.writeText(m.filePath);
        toast({
          kind: 'info',
          title: 'Path copied to clipboard',
          message: m.filePath,
        });
      } catch {
        toast({
          kind: 'info',
          title: 'File location',
          message: m.filePath,
        });
      }
      return;
    }

    toast({
      kind: 'warning',
      title: 'Cannot open file directly',
      message: 'Re-attach the file using the File System picker to enable direct opening.',
    });
  };

  const handleLinkFolderForMaterial = useCallback(
    async (folderMat: StudyMaterial): Promise<FSDirectoryHandle | null> => {
      const dir = await pickMaterialDirectory();
      if (!dir) return null;

      const key = `dir-${Date.now()}`;
      await saveMaterialDirectoryHandle(key, dir);
      if (folderMat.fileHandleKey && folderMat.fileHandleKey !== key) {
        await deleteMaterialHandle(folderMat.fileHandleKey);
      }
      updateMaterial(folderMat.id, {
        fileHandleKey: key,
        fileName: dir.name,
      });
      toast({
        kind: 'success',
        title: 'Folder linked',
        message: `Connected "${dir.name}" for in-app browsing.`,
      });
      return dir;
    },
    [toast],
  );

  const handlePinNestedFile = useCallback(
    async (
      folderMat: StudyMaterial,
      fileHandle: FSFileHandle,
      fileMeta: { name: string; size?: number },
      relativeSegments: string[],
    ) => {
      const key = `mat-${Date.now()}`;
      await saveMaterialHandle(key, fileHandle);
      const cls = classifyFileExtension(fileMeta.name);
      const joinedPath = joinLocalPath(folderMat.filePath, [...relativeSegments, fileMeta.name]);

      addMaterial({
        title: stripFileExtension(fileMeta.name) || fileMeta.name,
        description: `Pinned from ${folderMat.title}`,
        type: cls.materialType,
        subjectId: folderMat.subjectId,
        topicId: null,
        tags: [...folderMat.tags],
        fileHandleKey: key,
        fileName: fileMeta.name,
        fileSize: fileMeta.size,
        filePath: joinedPath ?? undefined,
      });
      toast({
        kind: 'success',
        title: 'Pinned to Materials',
        message: fileMeta.name,
      });
    },
    [toast],
  );

  const handlePinCloudFile = useCallback(
    (folderMat: StudyMaterial, entry: DriveFolderEntry) => {
      const cls = classifyFileExtension(entry.name);
      addMaterial({
        title: stripFileExtension(entry.name) || entry.name,
        description: `Pinned from ${folderMat.title}`,
        type: cls.materialType,
        subjectId: folderMat.subjectId,
        topicId: null,
        tags: [...folderMat.tags],
        cloudProvider: 'gdrive',
        driveFileId: entry.id,
        driveWebViewLink: entry.webViewLink,
        fileName: entry.name,
        fileSize: entry.size,
        mimeType: entry.mimeType,
      });
      triggerImmediateDriveSync();
      toast({
        kind: 'success',
        title: 'Pinned to Materials',
        message: entry.name,
      });
    },
    [toast],
  );

  const handleDelete = (m: StudyMaterial) => {
    confirmAction({
      title: 'Remove material?',
      message: `"${m.title}" will be removed from your study library and synced across devices.${m.driveFileId ? ' Its copy in Google Drive will also be moved to Trash.' : ''}`,
      confirmLabel: 'Remove',
      danger: true,
      onConfirm: async () => {
        if (m.fileHandleKey) {
          await deleteMaterialHandle(m.fileHandleKey);
        }
        if (m.driveFileId) {
          void trashDriveFile(m.driveFileId);
          void deleteCachedDriveFile(m.driveFileId);
        }
        if (activeFolderId === m.id) {
          setActiveFolderId(null);
        }
        deleteMaterial(m.id);
        triggerImmediateDriveSync();
      },
    });
  };

  return (
    <div className="animate-fade-in space-y-4">
      <PageHeader
        title="Study Materials"
        subtitle={
          activeFolder
            ? `Browsing folder "${activeFolder.title}"`
            : `${materials.length} resources across your subjects`
        }
        action={
          <div className="flex flex-wrap items-center gap-2">
            {isGoogleDriveConfigured() && (
              <>
                {driveSession && (
                  <button
                    type="button"
                    disabled={driveSyncing}
                    onClick={() => void syncMaterialsWithDrive({ silent: false, forceReconcile: true })}
                    className="btn-outline btn-sm gap-1.5"
                    title="Sync & check Google Drive folder for files uploaded from other devices"
                  >
                    <RefreshCw size={13} className={cn(driveSyncing && 'animate-spin')} />
                    <span className="hidden sm:inline">{driveSyncing ? 'Syncing…' : 'Sync Drive'}</span>
                  </button>
                )}
                <button
                  type="button"
                  disabled={driveConnecting}
                  onClick={() => void handleToggleDrive()}
                  className={cn(
                    'btn-outline btn-sm gap-1.5',
                    driveSession && 'border-sky-500/40 bg-sky-500/10 text-sky-400',
                    !driveSession &&
                      driveAccount &&
                      'border-amber-500/40 bg-amber-500/10 text-amber-500',
                  )}
                  title={
                    driveSession
                      ? `Signed in as ${driveSession.email || 'Google Drive'} — click to disconnect`
                      : driveAccount
                        ? `Resume Google Drive sync for ${driveAccount.email || driveAccount.displayName || 'your account'}`
                        : 'Connect Google Drive to sync materials across devices'
                  }
                >
                  {driveConnecting ? (
                    <Loader2 size={14} className="animate-spin" />
                  ) : driveSession ? (
                    <LogOut size={13} />
                  ) : (
                    <GoogleMark size={14} />
                  )}
                  {driveSession
                    ? `Drive: ${driveSession.email?.split('@')[0] || 'Connected'}`
                    : driveAccount
                      ? 'Resume Drive'
                      : 'Connect Google Drive'}
                </button>
              </>
            )}
            <button
              type="button"
              className="btn-primary btn-sm gap-1.5"
              onClick={() => setCreating(true)}
            >
              <Plus size={15} /> Add material
            </button>
          </div>
        }
      />

      {activeFolder ? (
        <FolderExplorer
          material={activeFolder}
          onBack={() => setActiveFolderId(null)}
          onOpenWith={(target) => setOpenWithTarget(target)}
          onOpenInViewer={(target) => openInMaterialViewer(target)}
          onPinFile={(fileHandle, fileMeta, rel) =>
            handlePinNestedFile(activeFolder, fileHandle, fileMeta, rel)
          }
          onPinCloudFile={(entry) => handlePinCloudFile(activeFolder, entry)}
          onLinkFolder={handleLinkFolderForMaterial}
        />
      ) : (
        <>
          <div className="grid grid-cols-3 gap-2 sm:gap-3">
            <StatCard
              icon={<FolderOpen size={18} />}
              label="Total"
              value={materials.length}
              hint="Notes, PDFs, folders, links"
            />
            <StatCard
              icon={<FileText size={18} />}
              label="PDFs & docs"
              value={materials.filter((m) => m.type === 'pdf' || m.type === 'other').length}
              hint="Readings & slides"
              tone="var(--c-study)"
            />
            <StatCard
              icon={<Video size={18} />}
              label="Media & links"
              value={materials.filter((m) => m.type === 'video' || m.type === 'link').length}
              hint="Lectures & bookmarks"
              tone="var(--c-code)"
            />
          </div>

          {/* Filter and search bar */}
          <Card className="p-2.5 sm:p-3">
            <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 md:flex md:gap-3">
              <div className="relative min-w-0 flex-1 md:max-w-xs">
                <Search
                  size={14}
                  className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted"
                />
                <input
                  type="text"
                  placeholder="Search materials, tags..."
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="input input-sm pl-8 text-xs"
                />
              </div>

              <div className="flex items-center gap-1 shrink-0 md:order-3 md:ml-auto">
                <button
                  type="button"
                  className={cn(
                    'btn-icon h-8 w-8',
                    viewMode === 'grid' ? 'bg-accent-soft text-accent' : 'text-muted',
                  )}
                  onClick={() => setViewMode('grid')}
                  title="Grid view"
                >
                  <Grid size={15} />
                </button>
                <button
                  type="button"
                  className={cn(
                    'btn-icon h-8 w-8',
                    viewMode === 'list' ? 'bg-accent-soft text-accent' : 'text-muted',
                  )}
                  onClick={() => setViewMode('list')}
                  title="List view"
                >
                  <LayoutList size={15} />
                </button>
              </div>

              <div className="col-span-2 grid grid-cols-2 gap-2 md:order-2 md:flex md:items-center">
                <select
                  className="input input-sm min-w-0 w-full text-xs md:w-auto"
                  value={selectedSubject}
                  onChange={(e) => setSelectedSubject(e.target.value)}
                >
                  <option value="">All Subjects</option>
                  {data.subjects
                    .filter((s) => !s.archived)
                    .map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.code} · {s.name}
                      </option>
                    ))}
                </select>

                <select
                  className="input input-sm min-w-0 w-full text-xs md:w-auto"
                  value={selectedType}
                  onChange={(e) => setSelectedType(e.target.value)}
                >
                  <option value="all">All Types</option>
                  <option value="pdf">PDFs</option>
                  <option value="video">Videos</option>
                  <option value="audio">Audio</option>
                  <option value="image">Images</option>
                  <option value="link">Web Links</option>
                  <option value="folder">Folders</option>
                  <option value="other">Other</option>
                </select>
              </div>
            </div>
          </Card>

          {/* Materials display */}
          {filtered.length === 0 ? (
            <Card>
              <div className="flex flex-col items-center justify-center p-8 text-center">
                <div className="flex h-12 w-12 items-center justify-center rounded-full bg-accent-soft text-accent">
                  <FolderOpen size={24} />
                </div>
                <p className="mt-3 text-base font-semibold text-ink">
                  {materials.length === 0 ? 'No study materials yet' : 'No matching materials found'}
                </p>
                <p className="mt-1 max-w-sm text-xs text-muted">
                  {materials.length === 0
                    ? 'Link study folders, lecture PDFs, slides, videos, and bookmarks to browse and open them right from StudyOS.'
                    : 'Try adjusting your search query or subject filters.'}
                </p>
                {materials.length === 0 && (
                  <button
                    type="button"
                    className="btn-primary btn-sm mt-4 gap-1.5"
                    onClick={() => setCreating(true)}
                  >
                    <Plus size={15} /> Add first material
                  </button>
                )}
              </div>
            </Card>
          ) : viewMode === 'grid' ? (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {filtered.map((mat) => (
                <MaterialGridCard
                  key={mat.id}
                  material={mat}
                  selected={selectedMaterialId === mat.id}
                  onSelect={() => setSelectedMaterialId(mat.id)}
                  onOpen={() => void handleOpenMaterial(mat)}
                  onEdit={() => setEditing(mat)}
                  onDelete={() => handleDelete(mat)}
                />
              ))}
            </div>
          ) : (
            <Card className="divide-y divide-line overflow-hidden">
              {filtered.map((mat) => (
                <MaterialListRow
                  key={mat.id}
                  material={mat}
                  selected={selectedMaterialId === mat.id}
                  onSelect={() => setSelectedMaterialId(mat.id)}
                  onOpen={() => void handleOpenMaterial(mat)}
                  onEdit={() => setEditing(mat)}
                  onDelete={() => handleDelete(mat)}
                />
              ))}
            </Card>
          )}
        </>
      )}

      {(creating || editing) && (
        <MaterialDialog
          material={editing}
          onClose={() => {
            setCreating(false);
            setEditing(null);
          }}
        />
      )}

      <OpenWithModal
        target={openWithTarget}
        onClose={() => setOpenWithTarget(null)}
        onOpenInViewer={(target) => openInMaterialViewer(target)}
      />

      <MaterialViewer
        target={viewerTarget}
        onClose={closeMaterialViewer}
        onOpenWith={(target) => setOpenWithTarget(target)}
      />

      <DriveSyncOverlay
        open={driveConnecting || manualSyncing}
        title={driveConnecting ? 'Connecting Google Drive…' : 'Syncing with Google Drive…'}
        subtitle="Please wait while Google Drive sync completes."
      />
    </div>
  );
}

/* ------------------------------------------------------------------
   Grid Card
------------------------------------------------------------------ */

function MaterialGridCard({
  material: m,
  selected,
  onSelect,
  onOpen,
  onEdit,
  onDelete,
}: {
  material: StudyMaterial;
  selected: boolean;
  onSelect: () => void;
  onOpen: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const data = useData();
  const subject = data.subjects.find((s) => s.id === m.subjectId);
  const cfg = TYPE_CONFIG[m.type] || TYPE_CONFIG.other;
  const Icon = cfg.icon;
  const isFolder = m.type === 'folder';

  return (
    <Card
      onClick={onSelect}
      onDoubleClick={(e) => {
        if ((e.target as HTMLElement).closest('button')) return;
        onOpen();
      }}
      title={isFolder ? 'Double-click to open folder contents' : 'Double-click to open'}
      className={cn(
        'flex flex-col justify-between p-4 transition-all cursor-pointer select-none',
        selected
          ? 'border-accent/60 ring-1 ring-accent/40 bg-accent-soft/15'
          : 'hover:border-accent/40',
      )}
    >
      <div className="space-y-2.5">
        <div className="flex items-start justify-between gap-2">
          <div
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg"
            style={{ background: `${cfg.color}18`, color: cfg.color }}
          >
            <Icon size={20} />
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              className="btn-ghost btn-xs h-7 w-7 p-0 text-muted hover:text-ink"
              onClick={onEdit}
              title="Edit material"
            >
              <Edit2 size={13} />
            </button>
            <button
              type="button"
              className="btn-ghost btn-xs h-7 w-7 p-0 text-muted hover:text-danger"
              onClick={onDelete}
              title="Remove"
            >
              <Trash2 size={13} />
            </button>
          </div>
        </div>

        <div>
          <h4 className="text-sm font-semibold text-ink line-clamp-1" title={m.title}>
            {m.title}
          </h4>
          {m.description && (
            <p className="mt-0.5 text-xs text-muted line-clamp-2">{m.description}</p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5 pt-1">
          {subject && (
            <span
              className="chip text-[10px] font-medium"
              style={{
                borderColor: `${subject.color}40`,
                background: `${subject.color}15`,
                color: subject.color,
              }}
            >
              {subject.code}
            </span>
          )}
          <span className="chip text-[10px]">{getMaterialBadgeLabel(m)}</span>
          {(m.cloudProvider === 'gdrive' || m.driveFileId) && (
            <span className="chip text-[10px] border-sky-500/30 bg-sky-500/10 text-sky-400 gap-1">
              <Cloud size={10} /> Google Drive
            </span>
          )}
          {m.fileSize && m.fileSize > 0 && (
            <span className="chip text-[10px] tabular">{formatFileSize(m.fileSize)}</span>
          )}
        </div>

        {m.tags && m.tags.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {m.tags.map((tag) => (
              <span key={tag} className="text-[10px] text-muted bg-elevated px-1.5 py-0.5 rounded">
                #{tag}
              </span>
            ))}
          </div>
        )}
      </div>

      <div className="mt-4 pt-3 border-t border-line/60 flex items-center justify-between gap-2">
        <span className="text-[10px] text-faint truncate">
          {m.lastOpenedAt
            ? `Opened ${formatDateShort(m.lastOpenedAt.slice(0, 10))}`
            : isFolder
              ? 'Double-click to browse'
              : 'Not opened yet'}
        </span>
        <button
          type="button"
          className="btn-outline btn-xs gap-1 font-medium text-accent border-accent/40 hover:bg-accent-soft shrink-0"
          onClick={onOpen}
        >
          {isFolder ? (
            <FolderOpen size={12} />
          ) : m.type === 'link' && !extractGoogleDriveUrlInfo(m.url || '') ? (
            <ExternalLink size={12} />
          ) : (
            <Eye size={12} />
          )}
          {isFolder ? 'Browse' : 'Open'}
        </button>
      </div>
    </Card>
  );
}

/* ------------------------------------------------------------------
   List Row
------------------------------------------------------------------ */

function MaterialListRow({
  material: m,
  selected,
  onSelect,
  onOpen,
  onEdit,
  onDelete,
}: {
  material: StudyMaterial;
  selected: boolean;
  onSelect: () => void;
  onOpen: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const data = useData();
  const subject = data.subjects.find((s) => s.id === m.subjectId);
  const cfg = TYPE_CONFIG[m.type] || TYPE_CONFIG.other;
  const Icon = cfg.icon;
  const isFolder = m.type === 'folder';

  return (
    <div
      onClick={onSelect}
      onDoubleClick={(e) => {
        if ((e.target as HTMLElement).closest('button')) return;
        onOpen();
      }}
      title={isFolder ? 'Double-click to open folder contents' : 'Double-click to open'}
      className={cn(
        'flex items-center justify-between gap-3 p-3 transition-colors cursor-pointer select-none',
        selected ? 'bg-accent-soft/40 ring-1 ring-inset ring-accent/40' : 'hover:bg-elevated/40',
      )}
    >
      <div className="flex items-center gap-3 min-w-0 flex-1">
        <div
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg"
          style={{ background: `${cfg.color}18`, color: cfg.color }}
        >
          <Icon size={18} />
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <p className="text-sm font-semibold text-ink truncate">{m.title}</p>
            {subject && (
              <span
                className="chip text-[10px] shrink-0"
                style={{
                  borderColor: `${subject.color}40`,
                  background: `${subject.color}15`,
                  color: subject.color,
                }}
              >
                {subject.code}
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-x-3 text-[11px] text-muted">
            <span>{getMaterialBadgeLabel(m)}</span>
            {(m.cloudProvider === 'gdrive' || m.driveFileId) && (
              <span className="inline-flex items-center gap-1 text-sky-400">
                <Cloud size={11} /> Google Drive
              </span>
            )}
            {m.fileSize && <span>{formatFileSize(m.fileSize)}</span>}
            {m.tags && m.tags.length > 0 && (
              <span>{m.tags.map((t) => `#${t}`).join(' ')}</span>
            )}
          </div>
        </div>
      </div>

      <div className="flex items-center gap-1 shrink-0">
        <button
          type="button"
          className="btn-outline btn-xs gap-1 text-accent border-accent/40"
          onClick={onOpen}
        >
          {isFolder ? (
            <FolderOpen size={12} />
          ) : m.type === 'link' && !extractGoogleDriveUrlInfo(m.url || '') ? (
            <ExternalLink size={12} />
          ) : (
            <Eye size={12} />
          )}
          {isFolder ? 'Browse' : 'Open'}
        </button>
        <button
          type="button"
          className="btn-ghost btn-xs h-7 w-7 p-0 text-muted"
          onClick={onEdit}
          title="Edit"
        >
          <Edit2 size={13} />
        </button>
        <button
          type="button"
          className="btn-ghost btn-xs h-7 w-7 p-0 text-muted hover:text-danger"
          onClick={onDelete}
          title="Delete"
        >
          <Trash2 size={13} />
        </button>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------
   Add / Edit Material Modal
------------------------------------------------------------------ */

type ResourceInputMode = 'gdrive' | 'folder' | 'file' | 'link' | 'path';

function inferInitialMode(material: StudyMaterial | null): ResourceInputMode {
  if (!material) return isGoogleDriveConfigured() ? 'gdrive' : 'folder';
  if (material.cloudProvider === 'gdrive' || material.driveFileId) return 'gdrive';
  if (material.url) return 'link';
  if (material.type === 'folder') {
    return material.fileHandleKey ? 'folder' : 'path';
  }
  if (material.fileHandleKey) return 'file';
  if (material.filePath) return 'path';
  return 'file';
}

function MaterialDialog({
  material,
  onClose,
}: {
  material: StudyMaterial | null;
  onClose: () => void;
}) {
  const data = useData();
  const toast = useFeedbackStore((s) => s.toast);
  const driveFileInputRef = useRef<HTMLInputElement>(null);
  const driveFolderInputRef = useRef<HTMLInputElement>(null);

  const [inputMode, setInputMode] = useState<ResourceInputMode>(() => inferInitialMode(material));

  const [title, setTitle] = useState(material?.title ?? '');
  const [description, setDescription] = useState(material?.description ?? '');
  const [type, setType] = useState<MaterialType>(material?.type ?? 'pdf');
  const [subjectId, setSubjectId] = useState(material?.subjectId ?? '');
  const [tagsStr, setTagsStr] = useState((material?.tags ?? []).join(', '));
  const [url, setUrl] = useState(material?.url ?? '');
  const [filePath, setFilePath] = useState(material?.filePath ?? '');
  const [fileName, setFileName] = useState(material?.fileName ?? '');
  const [fileSize, setFileSize] = useState<number | undefined>(material?.fileSize);
  const [fileHandleKey, setFileHandleKey] = useState<string | undefined>(
    material?.fileHandleKey,
  );
  const [driveFileId, setDriveFileId] = useState<string | undefined>(material?.driveFileId);
  const [driveWebViewLink, setDriveWebViewLink] = useState<string | undefined>(
    material?.driveWebViewLink,
  );
  const [mimeType, setMimeType] = useState<string | undefined>(material?.mimeType);
  const [driveUploading, setDriveUploading] = useState(false);
  const [driveProgress, setDriveProgress] = useState(0);
  const [driveUploadLabel, setDriveUploadLabel] = useState('');

  const handleUploadToDrive = async (file: File | undefined) => {
    if (!file) return;
    setDriveUploading(true);
    setDriveProgress(5);
    setDriveUploadLabel(`Uploading ${file.name} to "StudyOS Materials"...`);
    try {
      const uploaded = await uploadFileToDrive(file, {
        onProgress: (pct) => setDriveProgress(pct),
      });
      const cls = classifyFileExtension(uploaded.name);
      setDriveFileId(uploaded.id);
      setDriveWebViewLink(uploaded.webViewLink);
      setMimeType(uploaded.mimeType);
      setFileName(uploaded.name);
      setFileSize(uploaded.size ?? file.size);
      setType(cls.materialType);
      if (!title) setTitle(stripFileExtension(uploaded.name) || uploaded.name);
      toast({
        kind: 'success',
        title: 'Uploaded to Google Drive',
        message: `Saved in "StudyOS Materials" (${formatFileSize(uploaded.size ?? file.size)})`,
      });
    } catch (err) {
      toast({
        kind: 'error',
        title: 'Google Drive upload failed',
        message: err instanceof Error ? err.message : 'Unable to upload file.',
      });
    } finally {
      setDriveUploading(false);
      setDriveUploadLabel('');
    }
  };

  const handleUploadFolderToDrive = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setDriveUploading(true);
    setDriveProgress(4);
    setDriveUploadLabel(`Preparing folder (${fileList.length} files)...`);
    try {
      const uploaded = await uploadFolderToDrive(Array.from(fileList), {
        onProgress: ({ current, total, pct, fileName: currentFile }) => {
          setDriveProgress(pct);
          setDriveUploadLabel(`Uploading ${current}/${total}: ${currentFile}`);
        },
      });
      setDriveFileId(uploaded.id);
      setDriveWebViewLink(uploaded.webViewLink);
      setMimeType('application/vnd.google-apps.folder');
      setFileName(uploaded.name);
      setFileSize(uploaded.totalSize);
      setType('folder');
      if (!title) setTitle(uploaded.name);
      toast({
        kind: 'success',
        title: `Folder "${uploaded.name}" uploaded`,
        message: `${uploaded.fileCount} files synced to Google Drive ("StudyOS Materials").`,
      });
    } catch (err) {
      toast({
        kind: 'error',
        title: 'Google Drive folder upload failed',
        message: err instanceof Error ? err.message : 'Unable to upload folder.',
      });
    } finally {
      setDriveUploading(false);
      setDriveUploadLabel('');
    }
  };

  const handlePickLocalFolder = async () => {
    const dir = await pickMaterialDirectory();
    if (!dir) {
      if (!isDirectoryPickerSupported()) {
        toast({
          kind: 'warning',
          title: 'Folder picker unsupported',
          message: 'Use Chrome or Edge desktop to link local folders directly.',
        });
      }
      return;
    }

    const key = `dir-${Date.now()}`;
    await saveMaterialDirectoryHandle(key, dir);
    setFileHandleKey(key);
    setFileName(dir.name);
    setFileSize(undefined);
    setType('folder');
    if (!title) setTitle(dir.name);

    toast({
      kind: 'success',
      title: 'Folder linked',
      message: `Double-click "${dir.name}" to browse all contents inside StudyOS.`,
    });
  };

  const handlePickLocalFile = async () => {
    const res = await pickMaterialFile();
    if (!res) return;
    const { handle, file } = res;
    const key = `mat-${Date.now()}`;
    await saveMaterialHandle(key, handle);

    const cls = classifyFileExtension(file.name);
    setFileHandleKey(key);
    setFileName(file.name);
    setFileSize(file.size);
    setType(cls.materialType);
    if (!title) setTitle(stripFileExtension(file.name) || file.name);

    toast({
      kind: 'success',
      title: 'File attached',
      message: `${file.name} (${formatFileSize(file.size)})`,
    });
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;

    const tags = tagsStr
      .split(',')
      .map((t) => t.trim().replace(/^#/, ''))
      .filter(Boolean);

    const payload = {
      title: title.trim(),
      description: description.trim(),
      type: inputMode === 'folder' ? 'folder' : type,
      subjectId: subjectId || null,
      topicId: null,
      tags,
      url: inputMode === 'link' ? url.trim() : undefined,
      filePath:
        inputMode === 'path' || inputMode === 'folder'
          ? filePath.trim() || undefined
          : undefined,
      fileHandleKey:
        inputMode === 'file' || inputMode === 'folder' ? fileHandleKey : undefined,
      fileName: fileName || undefined,
      fileSize:
        inputMode === 'file' || inputMode === 'gdrive' ? fileSize || undefined : undefined,
      cloudProvider:
        inputMode === 'gdrive' && driveFileId ? ('gdrive' as const) : undefined,
      driveFileId: inputMode === 'gdrive' ? driveFileId : undefined,
      driveWebViewLink: inputMode === 'gdrive' ? driveWebViewLink : undefined,
      mimeType: inputMode === 'gdrive' ? mimeType : undefined,
    };

    if (material) {
      updateMaterial(material.id, payload);
      toast({ kind: 'success', title: 'Material updated' });
    } else {
      addMaterial(payload);
      toast({ kind: 'success', title: 'Material added to library' });
    }
    triggerImmediateDriveSync();
    onClose();
  };

  return (
    <Modal open onClose={onClose} title={material ? 'Edit Material' : 'Add Study Material'}>
      <form onSubmit={submit} className="space-y-4">
        {/* Source tab selector */}
        <div>
          <span className="label">Resource Type</span>
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-1.5 rounded-ctl border border-line bg-surface p-1 text-xs">
            <button
              type="button"
              className={cn(
                'rounded py-1.5 text-center font-medium transition-colors',
                inputMode === 'gdrive'
                  ? 'bg-accent text-white shadow-sm'
                  : 'text-muted hover:text-ink',
              )}
              onClick={() => {
                setInputMode('gdrive');
                if (type === 'folder' || type === 'link') setType('pdf');
              }}
            >
              Google Drive
            </button>
            <button
              type="button"
              className={cn(
                'rounded py-1.5 text-center font-medium transition-colors',
                inputMode === 'folder'
                  ? 'bg-accent text-white shadow-sm'
                  : 'text-muted hover:text-ink',
              )}
              onClick={() => {
                setInputMode('folder');
                setType('folder');
              }}
            >
              Local Folder
            </button>
            <button
              type="button"
              className={cn(
                'rounded py-1.5 text-center font-medium transition-colors',
                inputMode === 'file'
                  ? 'bg-accent text-white shadow-sm'
                  : 'text-muted hover:text-ink',
              )}
              onClick={() => {
                setInputMode('file');
                if (type === 'folder' || type === 'link') setType('pdf');
              }}
            >
              Local File
            </button>
            <button
              type="button"
              className={cn(
                'rounded py-1.5 text-center font-medium transition-colors',
                inputMode === 'link'
                  ? 'bg-accent text-white shadow-sm'
                  : 'text-muted hover:text-ink',
              )}
              onClick={() => {
                setInputMode('link');
                setType('link');
              }}
            >
              Web Link
            </button>
            <button
              type="button"
              className={cn(
                'rounded py-1.5 text-center font-medium transition-colors',
                inputMode === 'path'
                  ? 'bg-accent text-white shadow-sm'
                  : 'text-muted hover:text-ink',
              )}
              onClick={() => {
                setInputMode('path');
                setType('folder');
              }}
            >
              Path String
            </button>
          </div>
        </div>

        {/* Dynamic Source Input */}
        {inputMode === 'gdrive' && (
          <div className="space-y-2.5 rounded-lg border border-sky-500/30 bg-sky-500/5 p-3">
            <input
              ref={driveFileInputRef}
              type="file"
              className="hidden"
              onChange={(e) => {
                const picked = e.target.files?.[0];
                void handleUploadToDrive(picked);
                e.target.value = '';
              }}
            />
            <input
              ref={driveFolderInputRef}
              type="file"
              multiple
              {...({ webkitdirectory: '', directory: '' } as React.InputHTMLAttributes<HTMLInputElement>)}
              className="hidden"
              onChange={(e) => {
                void handleUploadFolderToDrive(e.target.files);
                e.target.value = '';
              }}
            />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-ink">
                <Cloud size={14} className="text-sky-400" /> Upload to Google Drive
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={driveUploading || !isGoogleDriveConfigured()}
                  className="btn-outline btn-xs gap-1.5 text-sky-400 border-sky-500/40"
                  onClick={() => driveFileInputRef.current?.click()}
                >
                  {driveUploading ? (
                    <Loader2 size={13} className="animate-spin" />
                  ) : (
                    <Upload size={13} />
                  )}
                  Upload file
                </button>
                <button
                  type="button"
                  disabled={driveUploading || !isGoogleDriveConfigured()}
                  className="btn-outline btn-xs gap-1.5 text-amber-400 border-amber-500/40"
                  onClick={() => driveFolderInputRef.current?.click()}
                >
                  <Folder size={13} />
                  Upload folder
                </button>
              </div>
            </div>

            {driveUploading && (
              <div className="space-y-1">
                <div className="flex items-center justify-between text-[11px] text-muted">
                  <span className="truncate">{driveUploadLabel || 'Uploading to "StudyOS Materials"...'}</span>
                  <span className="tabular shrink-0">{driveProgress}%</span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-elevated">
                  <div
                    className="h-full bg-sky-500 transition-all"
                    style={{ width: `${driveProgress}%` }}
                  />
                </div>
              </div>
            )}

            {driveFileId && !driveUploading ? (
              <div className="flex items-center justify-between gap-2 rounded border border-ok/30 bg-ok/10 px-2.5 py-1.5 text-xs">
                <div className="flex items-center gap-2 min-w-0">
                  <Check size={14} className="text-ok shrink-0" />
                  <span className="truncate font-mono text-ink">
                    {fileName} · Click &ldquo;{material ? 'Save changes' : 'Add material'}&rdquo; below
                  </span>
                </div>
                {fileSize && (
                  <span className="shrink-0 text-[11px] text-muted tabular">
                    {formatFileSize(fileSize)}
                  </span>
                )}
              </div>
            ) : !driveUploading ? (
              <p className="text-[11px] text-muted">
                {isGoogleDriveConfigured()
                  ? 'Uploads PDFs, PowerPoint decks, Word docs, images, or videos to your "StudyOS Materials" Drive folder so any device can access them.'
                  : 'Add VITE_GOOGLE_CLIENT_ID in .env.local or GitHub Secrets to enable Google Drive uploads.'}
              </p>
            ) : null}
          </div>
        )}

        {inputMode === 'folder' && (
          <div className="space-y-3 rounded-lg border border-line bg-surface/50 p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-ink">Folder on Computer</span>
              <button
                type="button"
                className="btn-outline btn-xs gap-1.5 text-accent"
                onClick={() => void handlePickLocalFolder()}
              >
                <FolderOpen size={13} />
                {fileHandleKey && fileName ? 'Change folder' : 'Choose folder'}
              </button>
            </div>
            {fileHandleKey && fileName ? (
              <div className="flex items-center gap-2 rounded border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-xs text-ink">
                <Folder size={14} className="text-amber-500 shrink-0" />
                <span className="truncate font-mono">{fileName}</span>
              </div>
            ) : (
              <p className="text-[11px] text-muted">
                {isDirectoryPickerSupported()
                  ? 'Link a local folder so double-clicking opens it like a file manager inside StudyOS.'
                  : 'Folder browsing requires Chrome or Edge desktop. You can still use Path String.'}
              </p>
            )}
            <div>
              <label className="block label">
                Local path (optional — enables Copy Full Path for PPT / Word files)
              </label>
              <input
                type="text"
                className="input text-xs font-mono"
                placeholder="e.g. D:\Study\Data Science Notes"
                value={filePath}
                onChange={(e) => setFilePath(e.target.value)}
              />
            </div>
          </div>
        )}

        {inputMode === 'file' && (
          <div className="rounded-lg border border-line bg-surface/50 p-3 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-ink">File on Computer</span>
              <button
                type="button"
                className="btn-outline btn-xs gap-1.5 text-accent"
                onClick={() => void handlePickLocalFile()}
              >
                <Upload size={13} />
                {fileName ? 'Change file' : 'Choose file'}
              </button>
            </div>
            {fileName ? (
              <div className="flex items-center gap-2 text-xs text-muted truncate">
                <FileText size={14} className="text-accent shrink-0" />
                <span className="truncate font-mono">{fileName}</span>
                {fileSize && <span className="tabular">({formatFileSize(fileSize)})</span>}
              </div>
            ) : (
              <p className="text-[11px] text-muted">
                Select a PDF, PowerPoint deck, document, video, audio or image from your computer.
              </p>
            )}
          </div>
        )}

        {inputMode === 'link' && (
          <div>
            <label className="block label">URL Link *</label>
            <input
              type="url"
              className="input text-xs"
              placeholder="https://drive.google.com/... or https://youtube.com/..."
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              required={inputMode === 'link'}
            />
          </div>
        )}

        {inputMode === 'path' && (
          <div>
            <label className="block label">File / Folder Path *</label>
            <input
              type="text"
              className="input text-xs font-mono"
              placeholder="C:\Users\...\Documents\Notes\Unit1.pdf"
              value={filePath}
              onChange={(e) => setFilePath(e.target.value)}
              required={inputMode === 'path'}
            />
          </div>
        )}

        <div>
          <label className="block label">Title *</label>
          <input
            className="input"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="e.g. Data Science Notes"
            required
            data-autofocus
          />
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className="block label">Subject</label>
            <select
              className="input"
              value={subjectId}
              onChange={(e) => setSubjectId(e.target.value)}
            >
              <option value="">No subject linked</option>
              {data.subjects
                .filter((s) => !s.archived)
                .map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.code} · {s.name}
                  </option>
                ))}
            </select>
          </div>

          <div>
            <label className="block label">Category</label>
            <select
              className="input"
              value={type}
              onChange={(e) => setType(e.target.value as MaterialType)}
            >
              <option value="folder">Folder</option>
              <option value="pdf">PDF Document</option>
              <option value="video">Video Lecture</option>
              <option value="audio">Audio / Podcast</option>
              <option value="image">Diagram / Image</option>
              <option value="link">Web Link</option>
              <option value="other">Other</option>
            </select>
          </div>
        </div>

        <div>
          <label className="block label">Tags (comma-separated)</label>
          <input
            className="input text-xs"
            placeholder="unit3, exam_prep, important, pyq"
            value={tagsStr}
            onChange={(e) => setTagsStr(e.target.value)}
          />
        </div>

        <div>
          <label className="block label">Notes / Summary</label>
          <textarea
            className="input resize-none"
            rows={2}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Key concepts covered or preparation notes..."
          />
        </div>

        <div className="flex justify-end gap-2 pt-2 border-t border-line">
          <button type="button" className="btn-outline" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn-primary">
            {material ? 'Save changes' : 'Add material'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
