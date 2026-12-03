import { useState, useSyncExternalStore } from 'react';
import { DriveSyncOverlay } from '@/components/ui/DriveSyncOverlay';
import {
  AlertCircle,
  Check,
  Cloud,
  CloudOff,
  FilePlus,
  FolderOpen,
  Loader2,
  Menu,
  Moon,
  Plus,
  Search,
  Sun,
} from 'lucide-react';
import { useDataStore } from '@/store/useDataStore';
import { useSyncStore } from '@/store/useSyncStore';
import { useUiStore } from '@/store/useUiStore';
import { useFeedbackStore } from '@/store/useFeedbackStore';
import {
  getDriveServerSnapshot,
  getDriveStateSnapshot,
  reconnectGoogleDrive,
  subscribeDriveState,
  syncWorkspaceWithDrive,
} from '@/services/googleDrive';
import { toggleThemeWithTransition } from '@/utils/themeTransition';
import { NAV } from './nav';
import { cn } from '@/utils/misc';

function SaveIndicator() {
  const data = useDataStore((s) => s.data);
  const saveState = useDataStore((s) => s.saveState);
  const fileName = useDataStore((s) => s.fileName);
  const storageMode = useDataStore((s) => s.storageMode);
  const saveNow = useDataStore((s) => s.saveNow);
  const reconnect = useDataStore((s) => s.reconnectFile);
  const connect = useDataStore((s) => s.connectNewFile);
  const openExisting = useDataStore((s) => s.openExistingFile);

  const syncConfig = useSyncStore((s) => s.config);
  const syncStatus = useSyncStore((s) => s.status);
  const syncError = useSyncStore((s) => s.error);
  const hasPendingPush = useSyncStore((s) => s.hasPendingPush);
  const syncNow = useSyncStore((s) => s.syncNow);
  const toast = useFeedbackStore((s) => s.toast);

  const driveState = useSyncExternalStore(
    subscribeDriveState,
    getDriveStateSnapshot,
    getDriveServerSnapshot,
  );

  const hasFile = storageMode === 'file';
  const hasGist = Boolean(syncConfig);
  const driveAccount = driveState.account;
  const hasDrive = Boolean(driveState.session);
  const hasDriveAccount = Boolean(driveState.session || driveAccount);
  const [manualSyncing, setManualSyncing] = useState(false);

  const handleResumeDrive = async () => {
    if (manualSyncing) return;
    setManualSyncing(true);
    try {
      const session = await reconnectGoogleDrive();
      const res = await syncWorkspaceWithDrive({
        getData: () => useDataStore.getState().data,
        applyRemote: (remote) => useDataStore.getState().applyDriveWorkspace(remote),
        mode: 'auto',
        forceReconcileMaterials: true,
      });
      if (res.ok) {
        toast({
          kind: 'success',
          title: 'Google Drive resumed',
          message:
            res.action === 'pulled'
              ? 'Loaded latest changes from Google Drive.'
              : `${session.email || 'Google Drive'} synced.`,
        });
      } else {
        toast({ kind: 'error', title: 'Google Drive sync failed', message: res.error });
      }
    } catch (err) {
      toast({
        kind: 'error',
        title: 'Google Drive resume failed',
        message: err instanceof Error ? err.message : 'Unable to resume Google Drive.',
      });
    } finally {
      setManualSyncing(false);
    }
  };

  const triggerManualSync = async () => {
    if (manualSyncing) return;
    if (hasDrive) setManualSyncing(true);
    try {
      await saveNow();
      if (hasGist) {
        await syncNow('auto');
      }
      if (hasDrive && data) {
        const res = await syncWorkspaceWithDrive({
          getData: () => useDataStore.getState().data,
          applyRemote: (remote) => useDataStore.getState().applyDriveWorkspace(remote),
          mode: 'auto',
          forceReconcileMaterials: true,
        });
        if (res.ok) {
          if (res.throttled) {
            toast({
              kind: 'info',
              title: 'Already up to date',
              message: 'Google Drive synced just a moment ago.',
            });
          } else {
            toast({
              kind: 'success',
              title:
                res.action === 'pulled'
                  ? 'Updated from Google Drive'
                  : res.action === 'merged'
                    ? 'Merged local & Google Drive'
                    : 'Synced to Google Drive',
              message:
                res.action === 'pulled'
                  ? 'Loaded latest changes from your other device.'
                  : 'Google Drive productivity-data.json is up to date.',
            });
          }
        } else {
          toast({ kind: 'error', title: 'Google Drive sync failed', message: res.error });
        }
      }
    } finally {
      setManualSyncing(false);
    }
  };

  if (saveState === 'disconnected') {
    return (
      <button type="button" onClick={() => void reconnect()} className="btn-outline btn-sm gap-1.5 text-warn">
        <CloudOff size={14} />
        <span className="hidden sm:inline">Local file disconnected</span>
        <span className="font-semibold underline">Reconnect</span>
      </button>
    );
  }

  if (saveState === 'error') {
    return (
      <span className="chip gap-1.5 border-danger/40 text-danger" title="Your data is still kept in this browser.">
        <AlertCircle size={13} /> Local save failed
      </span>
    );
  }

  if (!hasFile && !hasGist && !hasDriveAccount) {
    return (
      <div className="flex items-center gap-1.5">
        <span className="chip gap-1.5 text-xs text-muted" title="Data is currently kept in browser storage only">
          <Cloud size={13} className="text-muted" />
          <span className="hidden md:inline">Browser only</span>
        </span>
        <button
          type="button"
          onClick={() => void connect()}
          className="btn-ghost btn-xs sm:btn-sm gap-1 text-xs font-semibold text-accent hover:bg-accent-soft"
          title="Create a new JSON data file on your computer"
        >
          <FilePlus size={14} />
          <span className="hidden sm:inline">Create file</span>
        </button>
        <button
          type="button"
          onClick={() => void openExisting()}
          className="btn-ghost btn-xs sm:btn-sm gap-1 text-xs font-medium text-ink hover:bg-elevated"
          title="Open and load an existing JSON data file"
        >
          <FolderOpen size={14} className="text-muted" />
          <span className="hidden sm:inline">Load file</span>
        </button>
      </div>
    );
  }

  if (!hasDrive && driveAccount) {
    return (
      <>
        <button
          type="button"
          onClick={() => void handleResumeDrive()}
          disabled={manualSyncing}
          className="chip gap-1.5 border-amber-500/40 bg-amber-500/10 text-amber-500 hover:bg-amber-500/20 transition-colors cursor-pointer"
          title={`Google Drive session paused for ${driveAccount.email || driveAccount.displayName || 'your account'} — click to resume sync`}
        >
          <CloudOff size={13} />
          <span className="hidden sm:inline">Drive paused · Resume</span>
        </button>
        <DriveSyncOverlay
          open={manualSyncing}
          title="Resuming Google Drive…"
          subtitle="Syncing your workspace & study materials."
        />
      </>
    );
  }

  if (hasDrive && driveState.syncStatus === 'error' && !hasGist) {
    return (
      <button
        type="button"
        onClick={() => void triggerManualSync()}
        className="chip gap-1.5 border-danger/40 text-danger hover:bg-elevated transition-colors cursor-pointer"
        title={driveState.error ?? 'Click to retry Google Drive sync'}
      >
        <AlertCircle size={13} />
        <span className="hidden sm:inline">Drive sync failed · Retry</span>
      </button>
    );
  }

  if (hasGist && syncStatus === 'offline') {
    return (
      <span
        className="chip gap-1.5 border-warn/40 text-warn"
        title="Offline — changes are saved locally and will auto-sync when you reconnect"
      >
        <CloudOff size={13} />
        <span className="hidden sm:inline">
          {hasPendingPush ? 'Offline · Queued for Gist' : 'Offline · Saved locally'}
        </span>
      </span>
    );
  }

  if (hasGist && syncStatus === 'error') {
    return (
      <button
        type="button"
        onClick={() => void triggerManualSync()}
        className="chip gap-1.5 border-danger/40 text-danger hover:bg-elevated transition-colors"
        title={syncError ?? 'Click to retry GitHub Gist sync'}
      >
        <AlertCircle size={13} />
        <span className="hidden sm:inline">Gist sync failed · Retry</span>
      </button>
    );
  }

  let icon = <Check size={13} className="text-ok" />;
  let label = 'Saved';
  let title = fileName ? `Autosaving to ${fileName}` : 'Saved';

  if (saveState === 'saving') {
    icon = <Loader2 size={13} className="animate-spin text-accent" />;
    label = hasFile ? 'Saving to local file…' : 'Saving locally…';
  } else if (hasDrive && driveState.syncStatus === 'syncing') {
    icon = <Loader2 size={13} className="animate-spin text-accent" />;
    label = 'Syncing to Drive…';
    title = 'Updating productivity-data.json in Google Drive';
  } else if (hasGist && syncStatus === 'syncing') {
    icon = <Loader2 size={13} className="animate-spin text-accent" />;
    label = 'Saving to Gist…';
    title = 'Syncing with your secret GitHub Gist';
  } else if (saveState === 'dirty') {
    icon = <Cloud size={13} className="text-warn" />;
    label = hasFile ? 'Unsaved changes…' : 'Updating…';
  } else if (hasDrive && driveState.syncStatus === 'queued') {
    icon = <Cloud size={13} className="text-accent" />;
    label = 'Queued for Drive…';
    title = 'Waiting for edits to pause before syncing to Google Drive — click to sync now';
  } else if (hasGist && hasPendingPush) {
    icon = <Loader2 size={13} className="animate-spin text-muted" />;
    label = hasFile ? 'Saved locally · Queued for Gist' : 'Queued for Gist…';
  } else if (hasDrive && hasFile) {
    icon = <Cloud size={13} className="text-ok" />;
    label = 'Local & Drive synced';
    title = `Google Drive (${driveState.session?.email || 'connected'}) — click to sync now`;
  } else if (hasDrive && hasGist) {
    icon = <Cloud size={13} className="text-ok" />;
    label = 'Drive & Gist synced';
    title = `Click to sync Google Drive & GitHub Gist now`;
  } else if (hasDrive) {
    icon = <Cloud size={13} className="text-ok" />;
    label = 'Synced to Drive';
    title = `Google Drive (${driveState.session?.email || 'connected'}${driveState.lastSyncedAt ? ` · ${new Date(driveState.lastSyncedAt).toLocaleTimeString()}` : ''}) — click to sync now`;
  } else if (hasFile && hasGist) {
    icon = <Check size={13} className="text-ok" />;
    label = 'Saved · Local & Gist';
    title = `Local: ${fileName ?? 'file'} · Cloud: GitHub Gist (${syncConfig?.lastSyncedAt ? new Date(syncConfig.lastSyncedAt).toLocaleTimeString() : 'connected'}) — click to sync now`;
  } else if (hasGist) {
    icon = <Cloud size={13} className="text-ok" />;
    label = 'Synced to Gist';
    title = `GitHub Gist (${syncConfig?.lastSyncedAt ? new Date(syncConfig.lastSyncedAt).toLocaleTimeString() : 'connected'}) — click to sync now`;
  } else if (hasFile) {
    icon = <Check size={13} className="text-ok" />;
    label = 'Saved to local';
    title = fileName ? `Autosaving to ${fileName} — click to save now` : 'Click to save now';
  }

  return (
    <>
      <button
        type="button"
        onClick={() => void triggerManualSync()}
        disabled={manualSyncing}
        className="chip gap-1.5 transition-colors hover:bg-elevated hover:text-ink cursor-pointer"
        title={title}
      >
        {icon}
        <span className="hidden sm:inline">{label}</span>
      </button>
      <DriveSyncOverlay
        open={manualSyncing}
        title="Syncing with Google Drive…"
        subtitle="Updating your workspace & study materials."
      />
    </>
  );
}

export function TopBar() {
  const route = useUiStore((s) => s.route);
  const setMobileNav = useUiStore((s) => s.setMobileNavOpen);
  const openPalette = useUiStore((s) => s.togglePalette);
  const openQuickAdd = useUiStore((s) => s.openQuickAdd);
  const theme = useDataStore((s) => s.data?.settings.theme ?? 'system');
  const resolved = useUiStore((s) => s.resolvedTheme);

  const title = NAV.find((n) => n.id === route)?.label ?? 'Dashboard';

  return (
    <header className="sticky top-0 z-30 flex h-14 shrink-0 items-center gap-2 border-b border-line bg-surface/85 px-3 backdrop-blur md:px-5">
      <button type="button" className="btn-icon md:hidden" onClick={() => setMobileNav(true)} aria-label="Open menu">
        <Menu size={18} />
      </button>

      <h1 className="truncate text-base font-semibold text-ink">{title}</h1>

      <div className="ml-auto flex items-center gap-1.5 sm:gap-2">
        <SaveIndicator />

        <button
          type="button"
          onClick={openPalette}
          className={cn(
            'hidden items-center gap-2 rounded-ctl border border-line bg-surface px-2.5 py-1.5',
            'text-xs text-muted transition-colors hover:bg-elevated hover:text-ink sm:flex',
          )}
          aria-label="Open command palette"
        >
          <Search size={14} />
          <span>Search</span>
          <kbd className="rounded border border-line px-1 py-0.5 font-mono text-[10px]">Ctrl K</kbd>
        </button>

        <button
          type="button"
          className="btn-icon transition-transform duration-300 hover:rotate-45"
          aria-label={resolved === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
          onClick={(e) => toggleThemeWithTransition(resolved === 'dark' ? 'light' : 'dark', e)}
          title={theme === 'system' ? 'Following your system theme' : undefined}
        >
          {resolved === 'dark' ? <Sun size={18} /> : <Moon size={18} />}
        </button>

        <button type="button" className="btn-primary btn-sm gap-1.5" onClick={() => openQuickAdd()}>
          <Plus size={15} />
          <span className="hidden sm:inline">New task</span>
        </button>
      </div>
    </header>
  );
}
