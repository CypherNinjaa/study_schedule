import { useCallback, useEffect, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Clock,
  Cloud,
  ExternalLink,
  FileJson,
  FolderOpen,
  GraduationCap,
  HardDrive,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Target,
  User,
} from 'lucide-react';
import { GoogleMark } from '@/components/ui/GoogleMark';
import { useDataStore } from '@/store/useDataStore';
import { useSyncStore } from '@/store/useSyncStore';
import { useFeedbackStore } from '@/store/useFeedbackStore';
import { isFileSystemAccessSupported } from '@/services/fileStorage';
import {
  connectGoogleDrive,
  getDriveSession,
  isGoogleDriveConfigured,
  loadWorkspaceFromDrive,
  type DriveSession,
} from '@/services/googleDrive';
import { buildSeedSubjects } from '@/data/subjects';
import { buildSeedSemester } from '@/data/timetable';
import { cn } from '@/utils/misc';
import { formatMinutes } from '@/utils/date';

const STEPS = ['Welcome', 'Storage', 'You', 'Routine', 'Targets', 'Subjects', 'Timetable', 'Habits'] as const;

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

  const [step, setStep] = useState(0);
  const [driveSession, setDriveSession] = useState<DriveSession | null>(() => getDriveSession());
  const [driveBusy, setDriveBusy] = useState(false);
  const [driveError, setDriveError] = useState<string | null>(null);
  const [showGistBox, setShowGistBox] = useState(false);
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
  // Defaults already contain the seeded habits; onboarding just narrows them.
  const seededHabits = data?.habits ?? [];
  const [pickedHabits, setPickedHabits] = useState<string[]>(seededHabits.map((h) => h.id));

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
          message: `Restored workspace & materials from ${session.email || 'Google Drive'}.`,
        });
        return true;
      }

      if (!opts?.silentIfMissing) {
        toast({
          kind: 'success',
          title: `Signed in as ${session.displayName || session.email || 'Google user'}`,
          message: 'Your study data and uploaded materials will auto-save to "StudyOS Materials".',
        });
      }
      return false;
    },
    [applyDriveWorkspace, toast],
  );

  // Auto-check Google Drive when an existing session is already active (e.g. mobile refresh after laptop backup).
  useEffect(() => {
    if (!driveSession || !data) return;
    let active = true;
    void (async () => {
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
    // Only re-run if the connected token itself changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [driveSession?.accessToken]);

  if (!data) return null;

  const visibleSteps: readonly number[] = driveSession
    ? [0, 3, 4, 5, 6, 7]
    : [0, 1, 2, 3, 4, 5, 6, 7];
  const currentVisibleIndex = Math.max(0, visibleSteps.indexOf(step));

  const next = () => {
    const idx = visibleSteps.indexOf(step);
    if (idx >= 0 && idx < visibleSteps.length - 1) {
      setStep(visibleSteps[idx + 1]);
    } else {
      setStep((s) => Math.min(STEPS.length - 1, s + 1));
    }
  };
  const back = () => {
    const idx = visibleSteps.indexOf(step);
    if (idx > 0) {
      setStep(visibleSteps[idx - 1]);
    } else {
      setStep((s) => Math.max(0, s - 1));
    }
  };

  const handleCheckDriveRestore = async () => {
    if (!driveSession) return;
    setDriveBusy(true);
    setDriveError(null);
    try {
      const restored = await restoreFromSession(driveSession);
      if (!restored) {
        toast({
          kind: 'info',
          title: 'No existing backup found in Drive',
          message: 'Click "Backup JSON now" in Settings on your other device first, then tap Restore.',
        });
      }
    } finally {
      setDriveBusy(false);
    }
  };

  const handleConnectGoogleDrive = async () => {
    setDriveBusy(true);
    setDriveError(null);
    try {
      const session = await connectGoogleDrive({ prompt: 'select_account' });
      setDriveSession(session);
      if (!name.trim() && session.displayName) {
        setName(session.displayName);
      }

      const restored = await restoreFromSession(session);
      if (restored) return;

      if (!storageMode) {
        await continueLocalOnly();
      }
      if (step <= 2) {
        setStep(3);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Google sign-in failed.';
      setDriveError(msg);
      toast({ kind: 'error', title: 'Google Drive sign-in failed', message: msg });
    } finally {
      setDriveBusy(false);
    }
  };

  const finish = async () => {
    mutate(
      (d) => {
        d.profile.name = name.trim() || driveSession?.displayName || 'Vikash';
        if (driveSession?.photoUrl && !d.profile.avatar) {
          d.profile.avatar = driveSession.photoUrl;
        }
        d.profile.onboarded = true;
        d.settings.wakeTime = wake;
        d.settings.sleepTime = sleep;
        d.settings.targets.study = study;
        d.settings.targets.coding = coding;
        d.settings.targets.exercise = exercise;

        // The defaults ship pre-seeded, so opting out means clearing them —
        // and opting back in restores them rather than duplicating.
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
      <div className="card w-full max-w-xl overflow-hidden">
        <div className="flex items-center gap-1.5 border-b border-line px-5 py-3">
          {visibleSteps.map((stepIdx, pos) => (
            <div
              key={STEPS[stepIdx]}
              className={cn(
                'h-1 flex-1 rounded-full transition-colors',
                pos < currentVisibleIndex
                  ? 'bg-accent'
                  : pos === currentVisibleIndex
                    ? 'bg-accent/60'
                    : 'bg-line',
              )}
              title={STEPS[stepIdx]}
            />
          ))}
        </div>

        <div className="px-6 py-7">
          {step === 0 && (
            <Step
              icon={<Sparkles size={22} />}
              title="Welcome to StudyOS"
              blurb="Your fast, private study OS. Sign in with Google once to sync your schedule, JSON workspace, and study materials across every device."
            >
              {isGoogleDriveConfigured() && (
                <div className="mt-5 rounded-card border border-line bg-elevated/60 p-4 space-y-3">
                  {driveSession ? (
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        {driveSession.photoUrl ? (
                          <img
                            src={driveSession.photoUrl}
                            alt={driveSession.displayName || 'Google avatar'}
                            referrerPolicy="no-referrer"
                            className="h-10 w-10 rounded-full object-cover border border-line shrink-0"
                          />
                        ) : (
                          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-accent text-sm font-semibold text-white">
                            {(driveSession.displayName || driveSession.email || 'G')[0].toUpperCase()}
                          </div>
                        )}
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="truncate text-sm font-semibold text-ink">
                              {driveSession.displayName || 'Google Account'}
                            </span>
                            <span className="rounded-full bg-ok/15 px-2 py-0.5 text-[10px] font-semibold text-ok">
                              Connected
                            </span>
                          </div>
                          {driveSession.email && (
                            <p className="truncate text-xs text-muted">{driveSession.email}</p>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          disabled={driveBusy}
                          onClick={() => void handleCheckDriveRestore()}
                          className="btn-outline btn-xs gap-1 text-accent border-accent/40"
                          title="Check Google Drive for an existing backup"
                        >
                          <RefreshCw size={11} className={driveBusy ? 'animate-spin' : ''} />
                          Restore
                        </button>
                        <button
                          type="button"
                          disabled={driveBusy}
                          onClick={() => void handleConnectGoogleDrive()}
                          className="btn-outline btn-xs"
                        >
                          Switch
                        </button>
                      </div>
                    </div>
                  ) : (
                    <button
                      type="button"
                      disabled={driveBusy}
                      onClick={() => void handleConnectGoogleDrive()}
                      className="flex w-full items-center justify-center gap-2.5 rounded-ctl border border-line bg-surface px-4 py-2.5 text-sm font-semibold text-ink shadow-sm transition-colors hover:border-accent/50 hover:bg-bg disabled:opacity-60"
                    >
                      {driveBusy ? (
                        <Loader2 size={17} className="animate-spin text-accent" />
                      ) : (
                        <GoogleMark size={18} />
                      )}
                      <span>{driveBusy ? 'Connecting Google Drive...' : 'Continue with Google'}</span>
                    </button>
                  )}

                  <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1.5 text-[11px] text-muted">
                    <span className="inline-flex items-center gap-1">
                      <Check size={12} className="text-ok" /> Auto-fills name &amp; photo
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <Check size={12} className="text-ok" /> Syncs JSON + Materials
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <ShieldCheck size={12} className="text-sky-500" /> App folder only
                    </span>
                  </div>

                  {driveError && <p className="text-center text-xs text-danger">{driveError}</p>}

                  <p className="text-center text-[10px] text-muted pt-0.5">
                    By signing in, you agree to our{' '}
                    <a
                      href="/privacy/"
                      target="_blank"
                      rel="noreferrer"
                      className="underline hover:text-ink"
                    >
                      Privacy Policy
                    </a>{' '}
                    &amp;{' '}
                    <a
                      href="/terms/"
                      target="_blank"
                      rel="noreferrer"
                      className="underline hover:text-ink"
                    >
                      Terms of Service
                    </a>
                    .
                  </p>
                </div>
              )}

              <ul className="mt-4 space-y-1.5 text-xs text-muted">
                {[
                  'Plan your semester around your real class timetable',
                  'Track study, coding, habits, exams & 24h allocation',
                  'Open PDFs, slides & study folders across devices',
                ].map((t) => (
                  <li key={t} className="flex items-start gap-2">
                    <Check size={14} className="mt-0.5 shrink-0 text-ok" />
                    {t}
                  </li>
                ))}
              </ul>

              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3.5 text-xs">
                <button
                  type="button"
                  className="inline-flex items-center gap-1.5 text-muted hover:text-ink transition-colors"
                  onClick={() => setStep(1)}
                >
                  <HardDrive size={13} /> Continue offline (local JSON file)
                </button>
                <button
                  type="button"
                  className="inline-flex items-center gap-1.5 font-medium text-accent hover:underline"
                  onClick={() => {
                    setShowGistBox(true);
                    setStep(1);
                  }}
                >
                  <Cloud size={13} /> Restore from GitHub Gist <ArrowRight size={11} />
                </button>
              </div>
            </Step>
          )}

          {step === 1 && (
            <Step
              icon={<HardDrive size={22} />}
              title="Where should your data live?"
              blurb="Rely completely on GitHub Gist cloud sync, use a local JSON file on your computer, or use both — skip whichever you don't need."
            >
              <div className="mt-4 space-y-2">
                {isGoogleDriveConfigured() && (
                  <button
                    type="button"
                    disabled={driveBusy}
                    className={cn(
                      'btn-outline w-full justify-start gap-3 py-3',
                      driveSession && 'border-ok/60 bg-ok/10',
                    )}
                    onClick={() => void handleConnectGoogleDrive()}
                  >
                    {driveBusy ? (
                      <Loader2 size={18} className="animate-spin text-accent shrink-0" />
                    ) : (
                      <GoogleMark size={18} />
                    )}
                    <span className="text-left flex-1">
                      <span className="block text-sm font-medium text-ink">
                        {driveSession
                          ? `Google Drive connected (${driveSession.email || 'Active'})`
                          : 'Sign in with Google Drive (Recommended)'}
                      </span>
                      <span className="block text-xs text-muted">
                        Auto-backs up your JSON workspace &amp; stores uploaded Materials in &ldquo;StudyOS Materials&rdquo;
                      </span>
                    </span>
                    {driveSession && <Check size={16} className="text-ok shrink-0" />}
                  </button>
                )}

                <button
                  type="button"
                  className={cn(
                    'btn-outline w-full justify-start gap-3 py-3',
                    (showGistBox || syncConfig) && 'border-accent bg-accent-soft/40',
                  )}
                  onClick={() => setShowGistBox((v) => !v)}
                >
                  <Cloud size={18} className="text-accent" />
                  <span className="text-left">
                    <span className="block text-sm font-medium text-ink">
                      Rely on GitHub Gist (skip local file)
                    </span>
                    <span className="block text-xs text-muted">
                      Auto-sync in the cloud or restore an existing backup with your token
                    </span>
                  </span>
                </button>

                {showGistBox && (
                  <form
                    className="space-y-2.5 rounded-ctl border border-line bg-elevated/70 p-3.5"
                    onSubmit={async (e) => {
                      e.preventDefault();
                      const res = await connectGist(gistToken, gistId);
                      if (res.ok && !storageMode) {
                        await continueLocalOnly();
                      }
                    }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-ink">GitHub Gist Cloud Sync</span>
                      <a
                        href="https://github.com/settings/tokens/new?scopes=gist&description=Study%20Schedule%20Sync"
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-[11px] font-medium text-accent hover:underline"
                      >
                        Get token <ExternalLink size={10} />
                      </a>
                    </div>
                    <input
                      type="password"
                      className="input text-xs"
                      placeholder="Paste GitHub Personal Access Token (ghp_...)"
                      value={gistToken}
                      onChange={(e) => setGistToken(e.target.value)}
                      autoComplete="off"
                    />
                    <input
                      type="text"
                      className="input text-xs"
                      placeholder="Gist ID (optional — leave blank to auto-detect)"
                      value={gistId}
                      onChange={(e) => setGistId(e.target.value)}
                    />
                    {syncError && <p className="text-xs text-danger">{syncError}</p>}
                    <button
                      type="submit"
                      className="btn-primary btn-sm w-full gap-1.5"
                      disabled={!gistToken.trim() || syncStatus === 'syncing'}
                    >
                      {syncStatus === 'syncing' ? (
                        <Loader2 size={14} className="animate-spin" />
                      ) : (
                        <Cloud size={14} />
                      )}
                      Connect &amp; Sync with Gist
                    </button>
                  </form>
                )}

                <button
                  type="button"
                  className="btn-outline w-full justify-start gap-3 py-3"
                  onClick={() => void connectNewFile()}
                  disabled={!isFileSystemAccessSupported()}
                >
                  <FileJson size={18} className="text-accent" />
                  <span className="text-left">
                    <span className="block text-sm font-medium text-ink">Create a local data file (skip Gist)</span>
                    <span className="block text-xs text-muted">e.g. Documents/Study Productivity/productivity-data.json</span>
                  </span>
                </button>
                <button
                  type="button"
                  className="btn-outline w-full justify-start gap-3 py-3"
                  onClick={() => void openExistingFile()}
                  disabled={!isFileSystemAccessSupported()}
                >
                  <FolderOpen size={18} className="text-accent" />
                  <span className="text-left">
                    <span className="block text-sm font-medium text-ink">Open an existing local data file</span>
                    <span className="block text-xs text-muted">Continue from a previous local file</span>
                  </span>
                </button>
                <button type="button" className="btn-ghost w-full justify-start gap-3 py-3" onClick={() => void continueLocalOnly()}>
                  <HardDrive size={18} />
                  <span className="text-left">
                    <span className="block text-sm font-medium text-ink">Just use this browser for now</span>
                    <span className="block text-xs text-muted">Skip both — you can connect Gist or a file later in Settings</span>
                  </span>
                </button>
              </div>

              {syncConfig && (
                <p className="mt-3 flex items-center gap-1.5 text-xs text-ok">
                  <Check size={14} /> Connected to GitHub Gist ({syncConfig.gistId.slice(0, 8)}…). Local file skipped — click Next to continue.
                </p>
              )}
              {!isFileSystemAccessSupported() && !syncConfig && (
                <p className="mt-3 rounded-ctl bg-warn/10 px-3 py-2 text-xs text-warn">
                  This browser can't write local files directly, so you can rely on GitHub Gist or in-browser storage instead.
                </p>
              )}
              {storageMode && !syncConfig && (
                <p className="mt-3 flex items-center gap-1.5 text-xs text-ok">
                  <Check size={14} /> {storageMode === 'file' ? 'Local file connected.' : 'Using in-browser storage.'}
                </p>
              )}
            </Step>
          )}

          {step === 2 && (
            <Step icon={<User size={22} />} title="What should I call you?" blurb="Used for greetings only. It never leaves your device.">
              <input
                className="input mt-4"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Vikash"
                autoFocus
              />
            </Step>
          )}

          {step === 3 && (
            <Step
              icon={<Clock size={22} />}
              title="Your daily rhythm"
              blurb="Defaults you can change any time. These are your own targets, not medical advice."
            >
              <div className="mt-4 grid grid-cols-2 gap-3">
                <label className="block">
                  <span className="label">Wake up</span>
                  <input type="time" className="input" value={wake} onChange={(e) => setWake(e.target.value)} />
                </label>
                <label className="block">
                  <span className="label">Sleep</span>
                  <input type="time" className="input" value={sleep} onChange={(e) => setSleep(e.target.value)} />
                </label>
              </div>
              <p className="mt-3 text-xs text-muted">
                Sleeping at {sleep} and waking at {wake} gives you about {formatMinutes(sleepSpan(sleep, wake))} of
                sleep.
              </p>
            </Step>
          )}

          {step === 4 && (
            <Step icon={<Target size={22} />} title="Daily targets" blurb="What a good day looks like for you. Adjust these whenever your semester load changes.">
              <div className="mt-4 space-y-4">
                <Slider label="Study" value={study} onChange={setStudy} min={30} max={480} step={15} />
                <Slider label="Coding" value={coding} onChange={setCoding} min={0} max={360} step={15} />
                <Slider label="Exercise" value={exercise} onChange={setExercise} min={0} max={120} step={5} />
              </div>
            </Step>
          )}

          {step === 5 && (
            <Step
              icon={<GraduationCap size={22} />}
              title="Your subjects"
              blurb="I can pre-fill this semester's subjects with their syllabus modules. Everything stays editable."
            >
              <Toggle
                checked={seedSubjects}
                onChange={setSeedSubjects}
                title="Load BCA-V subjects"
                subtitle="Statistics, Java, Python, Quantitative Aptitude, Campus to Corporate, Communicative French"
              />
            </Step>
          )}

          {step === 6 && (
            <Step
              icon={<GraduationCap size={22} />}
              title="Your class timetable"
              blurb="Your Monday–Friday BCA-V (A) schedule at Amity, Room 201. Every class can be edited, moved or removed later."
            >
              <Toggle
                checked={seedTimetable}
                onChange={setSeedTimetable}
                title="Load my timetable"
                subtitle="Includes teachers, rooms and lab sessions"
              />
            </Step>
          )}

          {step === 7 && (
            <Step icon={<Check size={22} />} title="Pick your starting habits" blurb="Keep it small. You can add more later — five is plenty to begin with.">
              <div className="mt-4 grid gap-1.5 sm:grid-cols-2">
                {seededHabits.map((h) => {
                  const on = pickedHabits.includes(h.id);
                  return (
                    <button
                      key={h.id}
                      type="button"
                      onClick={() => setPickedHabits((p) => (on ? p.filter((n) => n !== h.id) : [...p, h.id]))}
                      className={cn(
                        'flex items-center gap-2 rounded-ctl border px-3 py-2 text-left text-sm transition-colors',
                        on ? 'border-accent bg-accent-soft text-accent' : 'border-line text-muted hover:bg-elevated',
                      )}
                    >
                      <span
                        className={cn(
                          'flex h-4 w-4 shrink-0 items-center justify-center rounded border',
                          on ? 'border-accent bg-accent text-white' : 'border-line',
                        )}
                      >
                        {on && <Check size={11} />}
                      </span>
                      <span className="truncate">{h.name}</span>
                    </button>
                  );
                })}
              </div>
            </Step>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-line bg-elevated/50 px-5 py-3">
          <button
            type="button"
            className="btn-ghost btn-sm gap-1.5"
            onClick={back}
            disabled={currentVisibleIndex === 0}
          >
            <ArrowLeft size={15} /> Back
          </button>
          <span className="text-xs text-muted">
            Step {currentVisibleIndex + 1} of {visibleSteps.length}
          </span>
          {currentVisibleIndex < visibleSteps.length - 1 ? (
            <button type="button" className="btn-primary btn-sm gap-1.5" onClick={next}>
              Next <ArrowRight size={15} />
            </button>
          ) : (
            <button type="button" className="btn-primary btn-sm gap-1.5" onClick={() => void finish()}>
              Start <Check size={15} />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function Step({
  icon,
  title,
  blurb,
  children,
}: {
  icon: React.ReactNode;
  title: string;
  blurb: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="animate-fade-in">
      <span className="flex h-11 w-11 items-center justify-center rounded-full bg-accent-soft text-accent">{icon}</span>
      <h2 className="mt-4 text-xl font-semibold text-ink">{title}</h2>
      <p className="mt-1.5 text-sm leading-relaxed text-muted">{blurb}</p>
      {children}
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
      <span className="mb-1.5 flex items-baseline justify-between">
        <span className="text-sm font-medium text-ink">{label}</span>
        <span className="tabular text-sm text-muted">{formatMinutes(value)}</span>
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
        'mt-4 flex w-full items-start gap-3 rounded-ctl border px-4 py-3 text-left transition-colors',
        checked ? 'border-accent bg-accent-soft' : 'border-line hover:bg-elevated',
      )}
    >
      <span
        className={cn(
          'mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded border',
          checked ? 'border-accent bg-accent text-white' : 'border-line',
        )}
      >
        {checked && <Check size={13} />}
      </span>
      <span>
        <span className="block text-sm font-medium text-ink">{title}</span>
        <span className="block text-xs leading-relaxed text-muted">{subtitle}</span>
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
