import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  Clock,
  Cloud,
  ExternalLink,
  FileJson,
  FolderOpen,
  HardDrive,
  Loader2,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import { GoogleMark } from '@/components/ui/GoogleMark';
import { DriveSyncOverlay } from '@/components/ui/DriveSyncOverlay';
import { useDataStore } from '@/store/useDataStore';
import { useSyncStore } from '@/store/useSyncStore';
import { useFeedbackStore } from '@/store/useFeedbackStore';
import { isFileSystemAccessSupported } from '@/services/fileStorage';
import {
  connectGoogleDrive,
  getDriveSession,
  isGoogleDriveConfigured,
  loadWorkspaceFromDrive,
  reconnectGoogleDrive,
  type DriveSession,
} from '@/services/googleDrive';
import { buildSeedSubjects } from '@/data/subjects';
import { buildSeedSemester } from '@/data/timetable';
import { cn } from '@/utils/misc';
import { formatMinutes } from '@/utils/date';

type WizardStep = 0 | 1 | 2;

export function Welcome() {
  const data = useDataStore((s) => s.data);
  const mutate = useDataStore((s) => s.mutate);
  const storageMode = useDataStore((s) => s.storageMode);
  const connectNewFile = useDataStore((s) => s.connectNewFile);
  const openExistingFile = useDataStore((s) => s.openExistingFile);
  const continueLocalOnly = useDataStore((s) => s.continueLocalOnly);
  const applyDriveWorkspace = useDataStore((s) => s.applyDriveWorkspace);
  const completeOnboarding = useDataStore((s) => s.completeOnboarding);

  const syncConfig = useSyncStore((s) => s.config);
  const syncStatus = useSyncStore((s) => s.status);
  const syncError = useSyncStore((s) => s.error);
  const connectGist = useSyncStore((s) => s.connect);
  const toast = useFeedbackStore((s) => s.toast);

  const [step, setStep] = useState<WizardStep>(0);
  const [driveSession, setDriveSession] = useState<DriveSession | null>(() => getDriveSession());
  const [driveBusy, setDriveBusy] = useState(false);
  const [driveBusyLabel, setDriveBusyLabel] = useState('Syncing with Google Drive…');
  const [driveError, setDriveError] = useState<string | null>(null);
  const [showMoreOptions, setShowMoreOptions] = useState(false);
  const [showGistForm, setShowGistForm] = useState(false);
  const [gistToken, setGistToken] = useState('');
  const [gistId, setGistId] = useState('');

  const [name, setName] = useState(data?.profile.name ?? '');
  const [wake, setWake] = useState(data?.settings.wakeTime ?? '05:00');
  const [sleep, setSleep] = useState(data?.settings.sleepTime ?? '00:00');
  const [study, setStudy] = useState(data?.settings.targets.study ?? 180);
  const [coding, setCoding] = useState(data?.settings.targets.coding ?? 90);
  const [exercise, setExercise] = useState(data?.settings.targets.exercise ?? 30);
  const [seedSubjects, setSeedSubjects] = useState(true);
  const [seedTimetable, setSeedTimetable] = useState(true);

  const seededHabits = data?.habits ?? [];
  const [pickedHabits, setPickedHabits] = useState<string[]>(seededHabits.map((h) => h.id));
  const restoringTokenRef = useRef<string | null>(null);

  const restoreFromSession = useCallback(
    async (session: DriveSession, opts?: { silentIfMissing?: boolean }): Promise<boolean> => {
      const loaded = await loadWorkspaceFromDrive(session);
      if (!loaded.ok) {
        if (!opts?.silentIfMissing) {
          setDriveError(loaded.error);
          toast({ kind: 'error', title: 'Google Drive check failed', message: loaded.error });
        }
        return false;
      }

      const remote = loaded.data;
      const isReturning = Boolean(
        remote &&
          (remote.profile.onboarded ||
            remote.tasks.length > 0 ||
            remote.studySessions.length > 0 ||
            remote.studyMaterials.length > 0 ||
            remote.exams.length > 0 ||
            remote.xp.total > 0),
      );

      if (remote && isReturning) {
        const restored = {
          ...remote,
          profile: {
            ...remote.profile,
            onboarded: true,
            name: remote.profile.name || session.displayName || 'Student',
            avatar: remote.profile.avatar || session.photoUrl || undefined,
          },
        };
        await applyDriveWorkspace(restored);
        toast({
          kind: 'success',
          title: `Welcome back, ${restored.profile.name}`,
          message: `Synced from ${session.email || 'Google Drive'}.`,
        });
        return true;
      }

      if (!opts?.silentIfMissing) {
        toast({
          kind: 'success',
          title: `Signed in as ${session.displayName || session.email || 'Google user'}`,
          message: 'Cloud sync enabled.',
        });
      }
      return false;
    },
    [applyDriveWorkspace, toast],
  );

  useEffect(() => {
    if (!driveSession || !data) return;
    if (restoringTokenRef.current === driveSession.accessToken) return;
    restoringTokenRef.current = driveSession.accessToken;

    let active = true;
    void (async () => {
      setDriveBusyLabel('Syncing from Google Drive…');
      setDriveBusy(true);
      try {
        if (active) {
          await restoreFromSession(driveSession, { silentIfMissing: true });
        }
      } finally {
        if (active) setDriveBusy(false);
      }
    })();
    return () => {
      active = false;
    };
    // Only run when the connected token itself changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [driveSession?.accessToken]);

  if (!data) return null;

  const driveConfigured = isGoogleDriveConfigured();
  const fsSupported = isFileSystemAccessSupported();

  const handleConnectGoogleDrive = async (forceSwitch = false) => {
    setDriveBusyLabel('Connecting Google Drive…');
    setDriveBusy(true);
    setDriveError(null);
    try {
      const session = forceSwitch
        ? await connectGoogleDrive({ prompt: 'select_account' })
        : await reconnectGoogleDrive();
      restoringTokenRef.current = session.accessToken;
      setDriveSession(session);
      if (!name.trim() && session.displayName) {
        setName(session.displayName);
      }

      setDriveBusyLabel('Syncing from Google Drive…');
      const restored = await restoreFromSession(session);
      if (restored) return;

      if (!storageMode) {
        await continueLocalOnly();
      }
      setStep(1);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Google sign-in failed.';
      setDriveError(msg);
      toast({ kind: 'error', title: 'Google sign-in failed', message: msg });
    } finally {
      setDriveBusy(false);
    }
  };

  const handleCheckDriveRestore = async () => {
    if (!driveSession) return;
    setDriveBusyLabel('Restoring from Google Drive…');
    setDriveBusy(true);
    setDriveError(null);
    try {
      const restored = await restoreFromSession(driveSession);
      if (!restored) {
        toast({ kind: 'info', title: 'No Drive backup found yet' });
      }
    } finally {
      setDriveBusy(false);
    }
  };

  const handleContinueOffline = async () => {
    if (!storageMode) {
      await continueLocalOnly();
    }
    setStep(1);
  };

  const finish = async () => {
    mutate(
      (d) => {
        d.profile.name = name.trim() || driveSession?.displayName || 'Student';
        if (driveSession?.photoUrl && !d.profile.avatar) {
          d.profile.avatar = driveSession.photoUrl;
        }
        d.profile.onboarded = true;
        d.settings.wakeTime = wake;
        d.settings.sleepTime = sleep;
        d.settings.targets.study = study;
        d.settings.targets.coding = coding;
        d.settings.targets.exercise = exercise;

        if (seedSubjects) {
          if (d.subjects.length === 0) d.subjects = buildSeedSubjects();
        } else {
          d.subjects = [];
        }

        if (seedTimetable) {
          if (!d.schedule.semesters.some((s) => s.slots.length > 0)) {
            const semester = buildSeedSemester();
            d.schedule.semesters = [semester];
            d.schedule.activeSemesterId = semester.id;
          }
        } else {
          for (const sem of d.schedule.semesters) sem.slots = [];
        }

        d.habits = d.habits.filter((h) => pickedHabits.includes(h.id));
      },
      { silent: true },
    );
    await completeOnboarding();
  };

  return (
    <div className="flex min-h-full items-center justify-center bg-bg p-4">
      <div className="card w-full max-w-md overflow-hidden">
        {step > 0 && (
          <div className="flex items-center gap-1.5 border-b border-line px-5 py-3">
            {[1, 2].map((idx) => (
              <div
                key={idx}
                className={cn(
                  'h-1 flex-1 rounded-full transition-colors',
                  idx <= step ? 'bg-accent' : 'bg-line',
                )}
              />
            ))}
          </div>
        )}

        <div className="px-5 py-6 sm:px-6">
          {step === 0 && (
            <div className="animate-fade-in space-y-5">
              <div className="text-center">
                <span className="mx-auto flex h-11 w-11 items-center justify-center rounded-full bg-accent-soft text-accent">
                  <Sparkles size={20} />
                </span>
                <h1 className="mt-3 font-serif text-2xl font-medium tracking-tight text-ink">
                  StudyOS
                </h1>
                <p className="mt-1 text-xs text-muted">Your study schedule &amp; files.</p>
              </div>

              <div className="space-y-2.5">
                {driveConfigured && (
                  <>
                    {driveSession ? (
                      <div className="space-y-2.5 rounded-ctl border border-line bg-elevated/60 p-3">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-2.5">
                            {driveSession.photoUrl ? (
                              <img
                                src={driveSession.photoUrl}
                                alt={driveSession.displayName || 'Google account'}
                                referrerPolicy="no-referrer"
                                className="h-8 w-8 shrink-0 rounded-full border border-line object-cover"
                              />
                            ) : (
                              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent text-xs font-semibold text-white">
                                {(driveSession.displayName || driveSession.email || 'G')[0].toUpperCase()}
                              </div>
                            )}
                            <div className="min-w-0">
                              <p className="truncate text-xs font-semibold text-ink">
                                {driveSession.displayName || 'Google Account'}
                              </p>
                              {driveSession.email && (
                                <p className="truncate text-[11px] text-muted">{driveSession.email}</p>
                              )}
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            <button
                              type="button"
                              disabled={driveBusy}
                              onClick={() => void handleCheckDriveRestore()}
                              className="btn-outline btn-xs gap-1"
                              title="Restore from Google Drive"
                            >
                              <RefreshCw size={11} className={driveBusy ? 'animate-spin' : ''} />
                              Restore
                            </button>
                            <button
                              type="button"
                              disabled={driveBusy}
                              onClick={() => void handleConnectGoogleDrive(true)}
                              className="btn-ghost btn-xs"
                            >
                              Switch
                            </button>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => setStep(1)}
                          className="btn-primary w-full gap-1.5 text-sm"
                        >
                          Continue <ArrowRight size={15} />
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        disabled={driveBusy}
                        onClick={() => void handleConnectGoogleDrive(false)}
                        className="flex w-full items-center justify-center gap-2.5 rounded-ctl border border-line bg-surface px-4 py-2.5 text-sm font-semibold text-ink shadow-sm transition-colors hover:border-accent/50 hover:bg-elevated disabled:opacity-60"
                      >
                        {driveBusy ? (
                          <Loader2 size={17} className="animate-spin text-accent" />
                        ) : (
                          <GoogleMark size={17} />
                        )}
                        <span>{driveBusy ? 'Signing in...' : 'Continue with Google'}</span>
                      </button>
                    )}

                    {driveError && (
                      <p className="text-center text-xs text-danger">{driveError}</p>
                    )}

                    <div className="flex items-center gap-2 py-0.5 text-[11px] text-faint">
                      <span className="h-px flex-1 bg-line" />
                      <span>or</span>
                      <span className="h-px flex-1 bg-line" />
                    </div>
                  </>
                )}

                <button
                  type="button"
                  onClick={() => void handleContinueOffline()}
                  className={cn(
                    'w-full gap-2 text-sm',
                    driveConfigured ? 'btn-outline' : 'btn-primary',
                  )}
                >
                  <HardDrive size={15} />
                  Continue offline
                </button>
              </div>

              {/* Optional local file / GitHub Gist options hidden behind disclosure */}
              <div className="pt-1">
                <button
                  type="button"
                  onClick={() => setShowMoreOptions((v) => !v)}
                  className="mx-auto flex items-center gap-1 text-xs text-muted hover:text-ink transition-colors"
                  aria-expanded={showMoreOptions}
                >
                  <span>Other backup options</span>
                  <ChevronDown
                    size={13}
                    className={cn('transition-transform', showMoreOptions && 'rotate-180')}
                  />
                </button>

                {showMoreOptions && (
                  <div className="mt-3 space-y-2 rounded-ctl border border-line bg-elevated/40 p-3 animate-fade-in">
                    <div className="flex flex-wrap gap-2">
                      {fsSupported && (
                        <>
                          <button
                            type="button"
                            className="btn-outline btn-xs flex-1 gap-1.5"
                            onClick={() => void openExistingFile()}
                          >
                            <FolderOpen size={13} /> Open JSON
                          </button>
                          <button
                            type="button"
                            className="btn-outline btn-xs flex-1 gap-1.5"
                            onClick={async () => {
                              await connectNewFile();
                            }}
                          >
                            <FileJson size={13} /> Create JSON
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        className={cn(
                          'btn-outline btn-xs flex-1 gap-1.5',
                          (showGistForm || syncConfig) && 'border-accent text-accent',
                        )}
                        onClick={() => setShowGistForm((v) => !v)}
                      >
                        <Cloud size={13} /> GitHub Gist
                      </button>
                    </div>

                    {showGistForm && (
                      <form
                        className="space-y-2 border-t border-line/60 pt-2.5"
                        onSubmit={async (e) => {
                          e.preventDefault();
                          const res = await connectGist(gistToken, gistId);
                          if (res.ok && !storageMode) {
                            await continueLocalOnly();
                          }
                        }}
                      >
                        <div className="flex items-center justify-between text-[11px] text-muted">
                          <span>Secret GitHub Gist</span>
                          <a
                            href="https://github.com/settings/tokens/new?scopes=gist&description=Study%20Schedule%20Sync"
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-accent hover:underline"
                          >
                            Get token <ExternalLink size={10} />
                          </a>
                        </div>
                        <input
                          type="password"
                          className="input h-8 text-xs"
                          placeholder="GitHub token (ghp_...)"
                          value={gistToken}
                          onChange={(e) => setGistToken(e.target.value)}
                          autoComplete="off"
                        />
                        <input
                          type="text"
                          className="input h-8 text-xs"
                          placeholder="Gist ID (optional)"
                          value={gistId}
                          onChange={(e) => setGistId(e.target.value)}
                        />
                        {syncError && <p className="text-[11px] text-danger">{syncError}</p>}
                        <button
                          type="submit"
                          className="btn-primary btn-xs w-full gap-1.5"
                          disabled={!gistToken.trim() || syncStatus === 'syncing'}
                        >
                          {syncStatus === 'syncing' ? (
                            <Loader2 size={12} className="animate-spin" />
                          ) : (
                            <Cloud size={12} />
                          )}
                          Connect
                        </button>
                      </form>
                    )}

                    {(syncConfig || storageMode === 'file') && (
                      <div className="flex items-center justify-between pt-1 text-xs text-ok">
                        <span className="inline-flex items-center gap-1">
                          <Check size={13} />
                          {syncConfig ? 'Gist connected' : 'Local file connected'}
                        </span>
                        <button
                          type="button"
                          onClick={() => setStep(1)}
                          className="font-medium text-accent hover:underline"
                        >
                          Continue →
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="flex items-center justify-center gap-3 border-t border-line/60 pt-3 text-[11px] text-muted">
                <a href="/privacy/" target="_blank" rel="noreferrer" className="hover:text-ink underline">
                  Privacy
                </a>
                <span>·</span>
                <a href="/terms/" target="_blank" rel="noreferrer" className="hover:text-ink underline">
                  Terms
                </a>
              </div>
            </div>
          )}

          {step === 1 && (
            <div className="animate-fade-in space-y-4">
              <div>
                <h2 className="text-lg font-semibold text-ink">Quick setup</h2>
                <p className="text-xs text-muted">Edit anytime in Settings.</p>
              </div>

              <label className="block">
                <span className="label">Your name</span>
                <input
                  className="input h-9 text-sm"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Enter your name"
                  autoFocus
                />
              </label>

              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <span className="label mb-0 inline-flex items-center gap-1">
                    <Clock size={12} /> Sleep schedule
                  </span>
                  <span className="text-[11px] text-muted tabular">
                    {formatMinutes(sleepSpan(sleep, wake), { short: true })} sleep
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-2.5">
                  <label className="block">
                    <span className="mb-1 block text-[11px] text-muted">Wake</span>
                    <input
                      type="time"
                      className="input h-9 text-sm tabular"
                      value={wake}
                      onChange={(e) => setWake(e.target.value)}
                    />
                  </label>
                  <label className="block">
                    <span className="mb-1 block text-[11px] text-muted">Sleep</span>
                    <input
                      type="time"
                      className="input h-9 text-sm tabular"
                      value={sleep}
                      onChange={(e) => setSleep(e.target.value)}
                    />
                  </label>
                </div>
              </div>

              <div className="space-y-3 border-t border-line/60 pt-3">
                <span className="label mb-0">Daily targets</span>
                <Slider label="Study" value={study} onChange={setStudy} min={30} max={480} step={15} />
                <Slider label="Coding" value={coding} onChange={setCoding} min={0} max={360} step={15} />
                <Slider label="Exercise" value={exercise} onChange={setExercise} min={0} max={120} step={5} />
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="animate-fade-in space-y-4">
              <div>
                <h2 className="text-lg font-semibold text-ink">Starter pack</h2>
                <p className="text-xs text-muted">Toggle what to include.</p>
              </div>

              <div className="space-y-2">
                <Toggle
                  checked={seedSubjects}
                  onChange={setSeedSubjects}
                  title="Semester subjects"
                  subtitle="BCA-V syllabus modules"
                />
                <Toggle
                  checked={seedTimetable}
                  onChange={setSeedTimetable}
                  title="Class timetable"
                  subtitle="Mon–Fri class slots"
                />
              </div>

              <div>
                <span className="label">Habits</span>
                <div className="flex flex-wrap gap-1.5">
                  {seededHabits.map((h) => {
                    const on = pickedHabits.includes(h.id);
                    return (
                      <button
                        key={h.id}
                        type="button"
                        onClick={() =>
                          setPickedHabits((p) => (on ? p.filter((n) => n !== h.id) : [...p, h.id]))
                        }
                        className={cn(
                          'inline-flex items-center gap-1.5 rounded-ctl border px-2.5 py-1.5 text-xs transition-colors',
                          on
                            ? 'border-accent bg-accent-soft text-accent font-medium'
                            : 'border-line text-muted hover:bg-elevated',
                        )}
                      >
                        <Check size={12} className={on ? 'opacity-100' : 'opacity-25'} />
                        <span>{h.name}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}
        </div>

        {step > 0 && (
          <div className="flex items-center justify-between border-t border-line bg-elevated/50 px-5 py-3">
            <button
              type="button"
              className="btn-ghost btn-sm gap-1.5"
              onClick={() => setStep((s) => (s === 2 ? 1 : 0))}
            >
              <ArrowLeft size={15} /> Back
            </button>
            <span className="text-xs text-muted tabular">{step} / 2</span>
            {step === 1 ? (
              <button type="button" className="btn-primary btn-sm gap-1.5" onClick={() => setStep(2)}>
                Next <ArrowRight size={15} />
              </button>
            ) : (
              <button type="button" className="btn-primary btn-sm gap-1.5" onClick={() => void finish()}>
                Start <Check size={15} />
              </button>
            )}
          </div>
        )}
      </div>

      <DriveSyncOverlay
        open={driveBusy}
        title={driveBusyLabel}
        subtitle="Please wait — don’t close or tap anything."
      />
    </div>
  );
}

function Slider({
  label,
  value,
  onChange,
  min,
  max,
  step,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  min: number;
  max: number;
  step: number;
}) {
  return (
    <label className="block">
      <span className="mb-1 flex items-baseline justify-between">
        <span className="text-xs font-medium text-ink">{label}</span>
        <span className="tabular text-xs text-muted">{formatMinutes(value)}</span>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full accent-[rgb(var(--accent))]"
      />
    </label>
  );
}

function Toggle({
  checked,
  onChange,
  title,
  subtitle,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  title: string;
  subtitle: string;
}) {
  return (
    <button
      type="button"
      onClick={() => onChange(!checked)}
      className={cn(
        'flex w-full items-center gap-3 rounded-ctl border px-3.5 py-2.5 text-left transition-colors',
        checked ? 'border-accent bg-accent-soft/70' : 'border-line hover:bg-elevated',
      )}
    >
      <span
        className={cn(
          'flex h-4 w-4 shrink-0 items-center justify-center rounded border',
          checked ? 'border-accent bg-accent text-white' : 'border-line',
        )}
      >
        {checked && <Check size={11} />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium text-ink">{title}</span>
        <span className="block text-xs text-muted">{subtitle}</span>
      </span>
    </button>
  );
}

/** Minutes between a sleep time and a wake time, crossing midnight. */
function sleepSpan(sleepAt: string, wakeAt: string): number {
  const [sh, sm] = sleepAt.split(':').map(Number);
  const [wh, wm] = wakeAt.split(':').map(Number);
  const start = sh * 60 + sm;
  const end = wh * 60 + wm;
  return end > start ? end - start : 1440 - start + end;
}
