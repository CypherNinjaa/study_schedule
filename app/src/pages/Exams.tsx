import { useMemo, useState } from 'react';
import {
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Edit2,
  FileCheck,
  GraduationCap,
  Layers,
  MapPin,
  Plus,
  Trash2,
} from 'lucide-react';
import type { Exam, ExamSubjectEntry, ISODate, Subject } from '@/types';
import {
  addExamSyllabusItem,
  deleteExam,
  removeExamSyllabusItem,
  setExamSyllabusItemsChecked,
  toggleExamSyllabusItem,
} from '@/store/actions';
import { useData } from '@/hooks/useMetrics';
import {
  getExamDateInfo,
  getExamEntries,
  getExamProgress,
  groupExamSyllabusByModule,
} from '@/services/examUtils';
import { ExamDialog } from '@/components/exams/ExamDialog';
import { Card, PageHeader, ProgressBar, StatCard } from '@/components/ui/Primitives';
import { confirmAction } from '@/utils/confirm';
import { formatDateShort, formatHHMM12, todayISO } from '@/utils/date';
import { daysUntil } from '@/utils/time';
import { cn, pct } from '@/utils/misc';

export function Exams() {
  const data = useData();
  const today = todayISO();
  const exams = useMemo(() => data.exams ?? [], [data.exams]);

  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<Exam | null>(null);
  const [addingSubjectToExam, setAddingSubjectToExam] = useState<Exam | null>(null);
  const [showPast, setShowPast] = useState(false);

  const { upcoming, past } = useMemo(() => {
    const up: { exam: Exam; sortDate: ISODate; sortTime: string; lastDate: ISODate }[] = [];
    const pa: { exam: Exam; sortDate: ISODate; sortTime: string; lastDate: ISODate }[] = [];

    for (const exam of exams) {
      const info = getExamDateInfo(exam, today);
      const item = { exam, sortDate: info.sortDate, sortTime: info.sortTime, lastDate: info.lastDate };
      if (info.isUpcoming) up.push(item);
      else pa.push(item);
    }

    up.sort((a, b) => a.sortDate.localeCompare(b.sortDate) || a.sortTime.localeCompare(b.sortTime));
    pa.sort((a, b) => b.lastDate.localeCompare(a.lastDate));

    return {
      upcoming: up.map((x) => x.exam),
      past: pa.map((x) => x.exam),
    };
  }, [exams, today]);

  const nextExam = upcoming[0] ?? null;
  const nextExamInfo = useMemo(
    () => (nextExam ? getExamDateInfo(nextExam, today) : null),
    [nextExam, today],
  );
  const daysToNext = nextExamInfo ? nextExamInfo.daysToNext : null;

  const upcomingSubjectsTotal = useMemo(
    () => upcoming.reduce((sum, e) => sum + getExamEntries(e).length, 0),
    [upcoming],
  );

  // Average syllabus prep across upcoming exams (including all grouped subjects)
  const avgPrep = useMemo(() => {
    if (upcoming.length === 0) return 0;
    let totalItems = 0;
    let totalChecked = 0;
    for (const e of upcoming) {
      const p = getExamProgress(e);
      totalItems += p.total;
      totalChecked += p.checked;
    }
    return totalItems === 0 ? 0 : Math.round((totalChecked / totalItems) * 100);
  }, [upcoming]);

  return (
    <div className="animate-fade-in space-y-4">
      <PageHeader
        title="Exams"
        subtitle={`${upcoming.length} upcoming · ${past.length} completed`}
        action={
          <button
            type="button"
            className="btn-primary btn-sm gap-1.5"
            onClick={() => setCreating(true)}
          >
            <Plus size={15} /> Add exam
          </button>
        }
      />

      <div className="grid grid-cols-3 gap-2 sm:gap-3">
        <StatCard
          icon={<FileCheck size={18} />}
          label="Upcoming"
          value={upcoming.length}
          hint={
            upcoming.length === 0
              ? 'No exams scheduled'
              : upcomingSubjectsTotal > upcoming.length
                ? `${upcomingSubjectsTotal} subjects scheduled`
                : 'Scheduled this semester'
          }
        />
        <StatCard
          icon={<Clock size={18} />}
          label="Next exam in"
          value={daysToNext !== null ? (daysToNext === 0 ? 'Today' : `${daysToNext}d`) : '—'}
          hint={
            nextExam && nextExamInfo
              ? `${nextExam.title} · ${formatDateShort(nextExamInfo.sortDate)}`
              : 'None pending'
          }
          tone={
            daysToNext !== null && daysToNext <= 3
              ? 'var(--c-danger)'
              : daysToNext !== null && daysToNext <= 7
                ? 'var(--c-warn)'
                : undefined
          }
        />
        <StatCard
          icon={<CheckCircle2 size={18} />}
          label="Syllabus prepared"
          value={`${avgPrep}%`}
          hint="Average across upcoming exams"
          tone="var(--c-ok)"
        />
      </div>

      {upcoming.length === 0 && past.length === 0 ? (
        <Card>
          <div className="flex flex-col items-center justify-center p-8 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-full bg-accent-soft text-accent">
              <GraduationCap size={24} />
            </div>
            <p className="mt-3 text-base font-semibold text-ink">No exams scheduled yet</p>
            <p className="mt-1 max-w-sm text-xs text-muted">
              Add your mid-term, end-term, or multi-subject practical exam schedules to track
              countdowns, venues, and syllabus checklists.
            </p>
            <button
              type="button"
              className="btn-primary btn-sm mt-4 gap-1.5"
              onClick={() => setCreating(true)}
            >
              <Plus size={15} /> Add first exam
            </button>
          </div>
        </Card>
      ) : (
        <div className="space-y-4">
          <div className="space-y-3">
            {upcoming.map((exam) => (
              <ExamCard
                key={exam.id}
                exam={exam}
                today={today}
                onEdit={() => setEditing(exam)}
                onAddSubject={() => setAddingSubjectToExam(exam)}
              />
            ))}
          </div>

          {past.length > 0 && (
            <div className="pt-2">
              <button
                type="button"
                className="btn-ghost btn-xs flex items-center gap-1.5 text-muted hover:text-ink"
                onClick={() => setShowPast(!showPast)}
              >
                {showPast ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                {past.length} past exam{past.length === 1 ? '' : 's'}
              </button>

              {showPast && (
                <div className="mt-2 space-y-2 opacity-75">
                  {past.map((exam) => (
                    <ExamCard
                      key={exam.id}
                      exam={exam}
                      today={today}
                      isPast
                      onEdit={() => setEditing(exam)}
                      onAddSubject={() => setAddingSubjectToExam(exam)}
                    />
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {(creating || editing || addingSubjectToExam) && (
        <ExamDialog
          exam={addingSubjectToExam ?? editing}
          startWithNewSubject={Boolean(addingSubjectToExam)}
          onClose={() => {
            setCreating(false);
            setEditing(null);
            setAddingSubjectToExam(null);
          }}
        />
      )}
    </div>
  );
}

/* ------------------------------------------------------------------
   Exam Card (supports both single-subject and grouped multi-subject)
------------------------------------------------------------------ */

function ExamCard({
  exam,
  today,
  isPast = false,
  onEdit,
  onAddSubject,
}: {
  exam: Exam;
  today: ISODate;
  isPast?: boolean;
  onEdit: () => void;
  onAddSubject: () => void;
}) {
  const data = useData();
  const dateInfo = useMemo(() => getExamDateInfo(exam, today), [exam, today]);
  const overall = useMemo(() => getExamProgress(exam), [exam]);

  const entries = dateInfo.entriesSorted;
  const isMulti = entries.length > 1;
  const singleEntry = entries[0];
  const singleSubject = singleEntry?.subjectId
    ? data.subjects.find((s) => s.id === singleEntry.subjectId) ?? null
    : null;

  const [singleExpanded, setSingleExpanded] = useState(false);
  const [expandedEntryIds, setExpandedEntryIds] = useState<Set<string>>(() => new Set());

  const toggleEntryExpanded = (entryId: string) => {
    setExpandedEntryIds((prev) => {
      const next = new Set(prev);
      if (next.has(entryId)) next.delete(entryId);
      else next.add(entryId);
      return next;
    });
  };

  const daysLeft = dateInfo.daysToNext;
  const urgencyColor =
    daysLeft <= 3
      ? 'text-danger border-danger/40 bg-danger/10'
      : daysLeft <= 7
        ? 'text-warn border-warn/40 bg-warn/10'
        : 'text-accent border-accent/40 bg-accent/10';

  const uniqueVenues = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const ent of entries) {
      const v = ent.venue.trim();
      if (!v) continue;
      const key = v.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        out.push(v);
      }
    }
    return out;
  }, [entries]);

  return (
    <Card className={cn(isPast && 'opacity-65')}>
      <div className="p-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-base font-semibold text-ink">{exam.title}</h3>
              {isMulti ? (
                <span className="chip gap-1 border-accent/35 bg-accent-soft/60 text-xs font-medium text-accent">
                  <Layers size={11} />
                  {entries.length} subjects
                </span>
              ) : (
                singleSubject && (
                  <span
                    className="chip gap-1 text-xs font-medium"
                    style={{
                      borderColor: `${singleSubject.color}40`,
                      background: `${singleSubject.color}15`,
                      color: singleSubject.color,
                    }}
                  >
                    <span
                      className="h-1.5 w-1.5 rounded-full"
                      style={{ background: singleSubject.color }}
                    />
                    {singleSubject.code} · {singleSubject.name}
                  </span>
                )
              )}
            </div>

            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
              <span className="flex items-center gap-1">
                <Calendar size={13} className="text-accent" />
                {dateInfo.firstDate === dateInfo.lastDate
                  ? formatDateShort(dateInfo.firstDate)
                  : `${formatDateShort(dateInfo.firstDate)} – ${formatDateShort(dateInfo.lastDate)}`}
              </span>
              {!isMulti && singleEntry?.time && (
                <span className="flex items-center gap-1 tabular">
                  <Clock size={13} />
                  {formatHHMM12(singleEntry.time)}
                  {singleEntry.durationMinutes > 0 && ` (${singleEntry.durationMinutes} min)`}
                </span>
              )}
              {uniqueVenues.length > 0 && (
                <span className="flex items-center gap-1">
                  <MapPin size={13} />
                  {uniqueVenues.length <= 2
                    ? uniqueVenues.join(' · ')
                    : `${uniqueVenues.length} venues`}
                </span>
              )}
            </div>

            {exam.notes && (
              <p className="line-clamp-2 pt-1 text-xs text-muted">{exam.notes}</p>
            )}
          </div>

          <div className="flex items-center gap-3 sm:flex-col sm:items-end">
            {!isPast && (
              <div className={cn('rounded-lg border px-3 py-1 text-center font-bold', urgencyColor)}>
                <div className="text-lg leading-none tabular">
                  {daysLeft === 0 ? 'Today' : `${daysLeft}d`}
                </div>
                <div className="text-[10px] uppercase tracking-wider opacity-80">
                  {daysLeft === 0 ? 'Exam day' : daysLeft === 1 ? 'day left' : 'days left'}
                </div>
              </div>
            )}

            <div className="flex items-center gap-1">
              <button
                type="button"
                className="btn-outline btn-xs h-7 gap-1 px-2 text-xs"
                onClick={onAddSubject}
                title="Add another subject to this exam"
              >
                <Plus size={12} />
                <span className="hidden sm:inline">Add subject</span>
              </button>
              <button
                type="button"
                className="btn-ghost btn-xs h-7 w-7 p-0"
                onClick={onEdit}
                title="Edit exam"
              >
                <Edit2 size={13} />
              </button>
              <button
                type="button"
                className="btn-ghost btn-xs h-7 w-7 p-0 text-muted hover:text-danger"
                onClick={() =>
                  confirmAction({
                    title: 'Delete this exam?',
                    message: `Are you sure you want to remove "${exam.title}"?`,
                    confirmLabel: 'Delete',
                    danger: true,
                    onConfirm: () => deleteExam(exam.id),
                  })
                }
                title="Delete exam"
              >
                <Trash2 size={13} />
              </button>
            </div>
          </div>
        </div>

        {/* Overall Syllabus preparation progress */}
        <div className="mt-3 border-t border-line/60 pt-3">
          <div className="flex items-center justify-between text-xs">
            <span className="flex items-center gap-1.5 font-medium text-ink">
              <CheckCircle2 size={13} className="text-accent" />
              Syllabus preparation
            </span>
            <span className="tabular text-muted">
              {overall.checked} / {overall.total} topics ({overall.percent}%)
            </span>
          </div>

          <div className="mt-1.5">
            <ProgressBar value={overall.percent / 100} tone="accent" />
          </div>

          {!isMulti && singleEntry ? (
            <>
              <div className="mt-2 flex items-center justify-between">
                <button
                  type="button"
                  className="flex items-center gap-1 text-xs text-accent hover:underline"
                  onClick={() => setSingleExpanded(!singleExpanded)}
                >
                  {singleExpanded
                    ? 'Hide checklist'
                    : `View checklist (${singleEntry.syllabus.length} items)`}
                  {singleExpanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                </button>
              </div>

              {singleExpanded && (
                <SubjectChecklistPanel
                  examId={exam.id}
                  entry={singleEntry}
                  subject={singleSubject}
                />
              )}
            </>
          ) : (
            <div className="mt-3 divide-y divide-line/60 overflow-hidden rounded-lg border border-line/80 bg-elevated/25">
              {entries.map((entry) => {
                const sub = entry.subjectId
                  ? data.subjects.find((s) => s.id === entry.subjectId) ?? null
                  : null;
                const entryTotal = entry.syllabus.length;
                const entryChecked = entry.syllabusChecked.length;
                const entryPct = pct(entryChecked, entryTotal);
                const entryDays = daysUntil(entry.date, today);
                const isExpanded = expandedEntryIds.has(entry.id);

                return (
                  <div key={entry.id} className="p-3">
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          {sub ? (
                            <span
                              className="chip gap-1.5 text-xs font-medium"
                              style={{
                                borderColor: `${sub.color}40`,
                                background: `${sub.color}15`,
                                color: sub.color,
                              }}
                            >
                              <span
                                className="h-1.5 w-1.5 rounded-full"
                                style={{ background: sub.color }}
                              />
                              {sub.code} · {sub.name}
                            </span>
                          ) : (
                            <span className="text-xs font-medium text-ink">Unlinked subject</span>
                          )}
                          <span
                            className={cn(
                              'rounded px-1.5 py-0.5 text-[10px] font-semibold tabular border',
                              entryDays < 0
                                ? 'border-line bg-elevated text-muted'
                                : entryDays === 0
                                  ? 'border-danger/35 bg-danger/10 text-danger'
                                  : entryDays <= 3
                                    ? 'border-danger/30 bg-danger/10 text-danger'
                                    : entryDays <= 7
                                      ? 'border-warn/30 bg-warn/10 text-warn'
                                      : 'border-accent/30 bg-accent/10 text-accent',
                            )}
                          >
                            {entryDays < 0 ? 'Done' : entryDays === 0 ? 'Today' : `${entryDays}d`}
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-x-3.5 gap-y-0.5 text-xs text-muted tabular">
                          <span className="inline-flex items-center gap-1">
                            <Calendar size={12} className="text-accent" />
                            {formatDateShort(entry.date)}
                          </span>
                          {entry.time && (
                            <span className="inline-flex items-center gap-1">
                              <Clock size={12} />
                              {formatHHMM12(entry.time)}
                              {entry.durationMinutes > 0 && ` (${entry.durationMinutes} min)`}
                            </span>
                          )}
                          {entry.venue && (
                            <span className="inline-flex items-center gap-1">
                              <MapPin size={12} />
                              {entry.venue}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-3">
                        <div className="flex items-center gap-2 text-xs tabular text-muted">
                          <div className="hidden h-1.5 w-16 overflow-hidden rounded-full bg-line sm:block">
                            <div
                              className="h-full rounded-full bg-accent transition-[width] duration-300"
                              style={{ width: `${entryPct}%` }}
                            />
                          </div>
                          <span>
                            {entryChecked}/{entryTotal}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => toggleEntryExpanded(entry.id)}
                          className="btn-ghost btn-xs gap-1 px-2 py-1 text-xs text-accent"
                        >
                          <span>{isExpanded ? 'Hide' : 'Checklist'}</span>
                          {isExpanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                        </button>
                      </div>
                    </div>

                    {isExpanded && (
                      <SubjectChecklistPanel
                        examId={exam.id}
                        entry={entry}
                        subject={sub}
                      />
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </Card>
  );
}

function IndeterminateCheckbox({
  checked,
  indeterminate,
  onChange,
  ariaLabel,
  className,
}: {
  checked: boolean;
  indeterminate: boolean;
  onChange: () => void;
  ariaLabel?: string;
  className?: string;
}) {
  return (
    <input
      type="checkbox"
      checked={checked}
      ref={(el) => {
        if (el) el.indeterminate = indeterminate;
      }}
      onChange={onChange}
      aria-label={ariaLabel}
      className={className}
    />
  );
}

function SubjectChecklistPanel({
  examId,
  entry,
  subject,
}: {
  examId: string;
  entry: ExamSubjectEntry;
  subject: Subject | null;
}) {
  const [newSyllabusText, setNewSyllabusText] = useState('');
  const [collapsedModules, setCollapsedModules] = useState<Set<string>>(() => new Set());

  const moduleGroups = useMemo(
    () => groupExamSyllabusByModule(entry.syllabus, entry.syllabusChecked, subject),
    [entry.syllabus, entry.syllabusChecked, subject],
  );
  const checkedSet = useMemo(() => new Set(entry.syllabusChecked), [entry.syllabusChecked]);

  const allCollapsed =
    moduleGroups.length > 0 && moduleGroups.every((group) => collapsedModules.has(group.name));

  const toggleCollapseModule = (moduleName: string) => {
    setCollapsedModules((prev) => {
      const next = new Set(prev);
      if (next.has(moduleName)) next.delete(moduleName);
      else next.add(moduleName);
      return next;
    });
  };

  const toggleAllCollapsed = () => {
    setCollapsedModules(
      allCollapsed ? new Set() : new Set(moduleGroups.map((group) => group.name)),
    );
  };

  const handleAddSyllabus = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newSyllabusText.trim()) return;
    addExamSyllabusItem(examId, newSyllabusText.trim(), undefined, entry.id);
    setNewSyllabusText('');
  };

  return (
    <div className="mt-3 space-y-2.5 rounded-lg border border-line bg-surface/60 p-3 text-xs animate-fade-in">
      {moduleGroups.length > 1 && (
        <div className="flex items-center justify-between gap-2 pb-0.5 text-[11px] text-muted">
          <span className="inline-flex items-center gap-1.5 font-medium">
            <Layers size={12} className="text-accent" />
            {moduleGroups.length} modules
          </span>
          <button
            type="button"
            className="btn-ghost btn-xs px-2 py-0.5 text-[11px] text-muted hover:text-ink"
            onClick={toggleAllCollapsed}
          >
            {allCollapsed ? 'Expand all' : 'Collapse all'}
          </button>
        </div>
      )}

      <div className="space-y-2">
        {entry.syllabus.length === 0 ? (
          <p className="text-[11px] italic text-muted">No syllabus topics added yet.</p>
        ) : (
          moduleGroups.map((group) => {
            const isCollapsed = collapsedModules.has(group.name);
            const moduleItemIds = group.items.map((item) => item.id);

            return (
              <div
                key={group.name}
                className={cn(
                  'overflow-hidden rounded-lg border transition-colors',
                  group.allChecked
                    ? 'border-ok/35 bg-ok/[0.04]'
                    : 'border-line/70 bg-elevated/20',
                )}
              >
                <div
                  className={cn(
                    'flex items-center justify-between gap-2 px-2.5 py-2',
                    !isCollapsed && 'border-b border-line/50',
                    group.allChecked ? 'bg-ok/10' : 'bg-elevated/60',
                  )}
                >
                  <label className="flex min-w-0 flex-1 cursor-pointer select-none items-center gap-2">
                    <IndeterminateCheckbox
                      checked={group.allChecked}
                      indeterminate={group.someChecked}
                      onChange={() =>
                        setExamSyllabusItemsChecked(examId, moduleItemIds, !group.allChecked, entry.id)
                      }
                      ariaLabel={`Toggle all topics in ${group.name}`}
                      className="h-3.5 w-3.5 shrink-0 cursor-pointer rounded border-line text-accent accent-[rgb(var(--accent))] focus:ring-accent"
                    />
                    <span className="break-words text-xs font-semibold leading-snug text-ink" title={group.name}>
                      {group.name}
                    </span>
                  </label>

                  <div className="flex shrink-0 items-center gap-2">
                    <div className="hidden h-1.5 w-12 overflow-hidden rounded-full bg-line sm:block">
                      <div
                        className={cn(
                          'h-full rounded-full transition-[width] duration-300',
                          group.allChecked ? 'bg-ok' : 'bg-accent',
                        )}
                        style={{ width: `${pct(group.checkedCount, group.totalCount)}%` }}
                      />
                    </div>
                    <span
                      className={cn(
                        'rounded border px-1.5 py-0.5 text-[10px] font-medium tabular',
                        group.allChecked
                          ? 'border-ok/35 bg-ok/10 text-ok'
                          : 'border-line/60 bg-surface text-muted',
                      )}
                    >
                      {group.checkedCount}/{group.totalCount}
                    </span>
                    <button
                      type="button"
                      className="btn-ghost btn-xs h-6 w-6 p-0 text-muted hover:text-ink"
                      onClick={() => toggleCollapseModule(group.name)}
                      aria-expanded={!isCollapsed}
                      aria-label={isCollapsed ? `Expand ${group.name}` : `Collapse ${group.name}`}
                      title={isCollapsed ? 'Expand module' : 'Collapse module'}
                    >
                      {isCollapsed ? <ChevronDown size={13} /> : <ChevronUp size={13} />}
                    </button>
                  </div>
                </div>

                {!isCollapsed && (
                  <div className="my-1.5 ml-4 space-y-0.5 border-l-2 border-line/60 pl-3 pr-2 animate-fade-in">
                    {group.items.map((item) => {
                      const isChecked = checkedSet.has(item.id);
                      return (
                        <div
                          key={item.id}
                          className="group flex items-center justify-between gap-2 rounded-md px-1.5 py-1 hover:bg-elevated/45"
                        >
                          <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-2">
                            <input
                              type="checkbox"
                              checked={isChecked}
                              onChange={() => toggleExamSyllabusItem(examId, item.id, entry.id)}
                              className="mt-0.5 h-3.5 w-3.5 shrink-0 cursor-pointer rounded border-line text-accent accent-[rgb(var(--accent))] focus:ring-accent"
                            />
                            <span
                              className={cn(
                                'break-words leading-snug text-ink',
                                isChecked && 'text-muted line-through',
                              )}
                            >
                              {item.text}
                            </span>
                          </label>
                          <button
                            type="button"
                            className="shrink-0 p-0.5 text-muted opacity-0 transition-opacity hover:text-danger focus:opacity-100 group-hover:opacity-100"
                            onClick={() => removeExamSyllabusItem(examId, item.id, entry.id)}
                            aria-label={`Remove ${item.text}`}
                            title="Remove item"
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      <form onSubmit={handleAddSyllabus} className="flex gap-1.5 border-t border-line/40 pt-2">
        <input
          type="text"
          placeholder="Add custom topic or note..."
          value={newSyllabusText}
          onChange={(e) => setNewSyllabusText(e.target.value)}
          className="input input-sm flex-1 py-1 text-xs"
        />
        <button type="submit" className="btn-outline btn-xs gap-1">
          <Plus size={12} /> Add
        </button>
      </form>
    </div>
  );
}
