import { useId, useMemo, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  Calendar,
  ChevronDown,
  ChevronUp,
  Clock,
  MapPin,
  Plus,
  Search,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type {
  Exam,
  ExamSubjectEntry,
  ExamSyllabusItem,
  HHMM,
  ISODate,
  Subject,
  Topic,
} from '@/types';
import { createExam, updateExam } from '@/store/actions';
import { useData } from '@/hooks/useMetrics';
import { useFeedbackStore } from '@/store/useFeedbackStore';
import {
  buildExamSuggestions,
  getExamEntries,
  normalizeExamPayload,
} from '@/services/examUtils';
import { Modal } from '@/components/ui/Modal';
import { addDaysISO, formatDateShort, formatHHMM12, todayISO } from '@/utils/date';
import { cn, uid } from '@/utils/misc';

interface ExamDialogProps {
  exam: Exam | null;
  startWithNewSubject?: boolean;
  onClose: () => void;
}

interface ModuleGroup {
  name: string;
  topics: Topic[];
}

interface DraftEntry {
  id: string;
  subjectId: string;
  date: ISODate;
  time: HHMM | '';
  durationMinutes: string;
  venue: string;
  selectedTopicIds: Set<string>;
  existingSyllabus: ExamSyllabusItem[];
  existingChecked: string[];
  topicSearch: string;
  collapsedModules: Set<string>;
}

function IndeterminateCheckbox({
  checked,
  indeterminate,
  onChange,
  className,
}: {
  checked: boolean;
  indeterminate: boolean;
  onChange: () => void;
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
      className={className}
    />
  );
}

function deriveSelectedTopicIds(entry: ExamSubjectEntry, subjects: Subject[]): Set<string> {
  const ids = new Set<string>();
  if (!entry.subjectId) return ids;
  const sub = subjects.find((s) => s.id === entry.subjectId);
  if (!sub) return ids;
  for (const item of entry.syllabus) {
    if (item.topicId) {
      ids.add(item.topicId);
    } else {
      const match = sub.topics.find((t) => t.title.toLowerCase() === item.text.toLowerCase());
      if (match) ids.add(match.id);
    }
  }
  return ids;
}

function entryToDraft(entry: ExamSubjectEntry, subjects: Subject[]): DraftEntry {
  return {
    id: entry.id || uid('ent'),
    subjectId: entry.subjectId ?? '',
    date: entry.date,
    time: entry.time ?? '',
    durationMinutes: entry.durationMinutes > 0 ? String(entry.durationMinutes) : '',
    venue: entry.venue ?? '',
    selectedTopicIds: deriveSelectedTopicIds(entry, subjects),
    existingSyllabus: entry.syllabus,
    existingChecked: entry.syllabusChecked,
    topicSearch: '',
    collapsedModules: new Set<string>(),
  };
}

function buildFinalEntry(draft: DraftEntry, subjects: Subject[]): ExamSubjectEntry {
  const selectedSubject = draft.subjectId
    ? subjects.find((s) => s.id === draft.subjectId)
    : undefined;

  let syllabusItems: ExamSyllabusItem[] = [];
  let updatedChecked: string[] = [];

  if (draft.subjectId && selectedSubject) {
    const selectedTopicsList = selectedSubject.topics.filter((t) =>
      draft.selectedTopicIds.has(t.id),
    );

    if (draft.existingSyllabus.length > 0) {
      const existingTopicMap = new Map<string, ExamSyllabusItem>();
      draft.existingSyllabus.forEach((item) => {
        if (item.topicId) existingTopicMap.set(item.topicId, item);
        else existingTopicMap.set(item.text.toLowerCase(), item);
      });

      syllabusItems = selectedTopicsList.map((t) => {
        const existing =
          existingTopicMap.get(t.id) || existingTopicMap.get(t.title.toLowerCase());
        if (existing) return existing;
        return {
          id: t.id,
          text: t.title,
          topicId: t.id,
        };
      });

      const subjectTopicIds = new Set(selectedSubject.topics.map((t) => t.id));
      const subjectTopicTitles = new Set(
        selectedSubject.topics.map((t) => t.title.toLowerCase()),
      );
      const customItems = draft.existingSyllabus.filter(
        (item) =>
          (!item.topicId && !subjectTopicTitles.has(item.text.toLowerCase())) ||
          (item.topicId && !subjectTopicIds.has(item.topicId)),
      );
      syllabusItems.push(...customItems);

      const validIds = new Set(syllabusItems.map((item) => item.id));
      updatedChecked = draft.existingChecked.filter((id) => validIds.has(id));
    } else {
      syllabusItems = selectedTopicsList.map((t) => ({
        id: t.id,
        text: t.title,
        topicId: t.id,
      }));
      updatedChecked = [];
    }
  } else {
    syllabusItems = draft.existingSyllabus;
    updatedChecked = draft.existingChecked;
  }

  return {
    id: draft.id,
    subjectId: draft.subjectId || null,
    date: draft.date,
    time: draft.time || null,
    durationMinutes: Math.max(0, Number(draft.durationMinutes) || 0),
    venue: draft.venue.trim(),
    syllabus: syllabusItems,
    syllabusChecked: updatedChecked,
  };
}

export function ExamDialog({ exam, startWithNewSubject = false, onClose }: ExamDialogProps) {
  const data = useData();
  const toast = useFeedbackStore((s) => s.toast);
  const venueDatalistId = useId();

  const [title, setTitle] = useState(exam?.title ?? '');
  const [notes, setNotes] = useState(exam?.notes ?? '');

  const [draftEntries, setDraftEntries] = useState<DraftEntry[]>(() => {
    if (exam) {
      const existing = getExamEntries(exam).map((ent) => entryToDraft(ent, data.subjects));
      if (startWithNewSubject) {
        const lastDate = existing[existing.length - 1]?.date ?? todayISO();
        existing.push({
          id: uid('ent'),
          subjectId: '',
          date: lastDate,
          time: '',
          durationMinutes: '',
          venue: '',
          selectedTopicIds: new Set<string>(),
          existingSyllabus: [],
          existingChecked: [],
          topicSearch: '',
          collapsedModules: new Set<string>(),
        });
      }
      return existing;
    }

    return [
      {
        id: uid('ent'),
        subjectId: '',
        date: todayISO(),
        time: '09:30',
        durationMinutes: '180',
        venue: '',
        selectedTopicIds: new Set<string>(),
        existingSyllabus: [],
        existingChecked: [],
        topicSearch: '',
        collapsedModules: new Set<string>(),
      },
    ];
  });

  const [activeEntryId, setActiveEntryId] = useState<string>(() => {
    if (startWithNewSubject && draftEntries.length > 0) {
      return draftEntries[draftEntries.length - 1].id;
    }
    return draftEntries[0]?.id ?? '';
  });

  const activeSubjects = useMemo(
    () => data.subjects.filter((s) => !s.archived),
    [data.subjects],
  );

  const subjectById = useMemo(() => {
    const map = new Map<string, Subject>();
    for (const s of data.subjects) map.set(s.id, s);
    return map;
  }, [data.subjects]);

  const subjectLabelMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of data.subjects) map.set(s.id, s.code || s.name);
    return map;
  }, [data.subjects]);

  const activeEntry =
    draftEntries.find((e) => e.id === activeEntryId) ?? draftEntries[0] ?? null;

  const suggestions = useMemo(() => {
    if (!activeEntry) {
      return { times: [], durations: [], venues: [], previousSummary: null };
    }
    return buildExamSuggestions({
      currentEntries: draftEntries.map((d) => ({
        id: d.id,
        subjectId: d.subjectId || null,
        date: d.date,
        time: d.time || null,
        durationMinutes: Math.max(0, Number(d.durationMinutes) || 0),
        venue: d.venue,
      })),
      activeEntryId: activeEntry.id,
      allExams: data.exams || [],
      currentExamId: exam?.id ?? null,
      subjectLabelMap,
    });
  }, [activeEntry, draftEntries, data.exams, exam?.id, subjectLabelMap]);

  const patchEntry = (entryId: string, updater: (prev: DraftEntry) => DraftEntry) => {
    setDraftEntries((prev) => prev.map((ent) => (ent.id === entryId ? updater(ent) : ent)));
  };

  const handleSubjectChange = (entryId: string, newSubjectId: string) => {
    const sub = subjectById.get(newSubjectId);
    if (!exam && draftEntries.length === 1 && newSubjectId && sub && !title.trim()) {
      setTitle(`${sub.name} Examination`);
    }
    patchEntry(entryId, (prev) => ({
      ...prev,
      subjectId: newSubjectId,
      selectedTopicIds:
        sub && sub.topics.length > 0 ? new Set(sub.topics.map((t) => t.id)) : new Set(),
      topicSearch: '',
      collapsedModules: new Set(),
    }));
  };

  const handleAddSubjectRow = () => {
    const lastEntry = draftEntries[draftEntries.length - 1];
    const newId = uid('ent');
    const newDraft: DraftEntry = {
      id: newId,
      subjectId: '',
      date: lastEntry?.date || todayISO(),
      time: '',
      durationMinutes: '',
      venue: '',
      selectedTopicIds: new Set<string>(),
      existingSyllabus: [],
      existingChecked: [],
      topicSearch: '',
      collapsedModules: new Set<string>(),
    };
    setDraftEntries((prev) => [...prev, newDraft]);
    setActiveEntryId(newId);
  };

  const handleRemoveEntry = (entryId: string) => {
    if (draftEntries.length <= 1) return;
    setDraftEntries((prev) => {
      const idx = prev.findIndex((e) => e.id === entryId);
      const next = prev.filter((e) => e.id !== entryId);
      if (activeEntryId === entryId) {
        const fallback = next[Math.min(idx, next.length - 1)];
        if (fallback) setActiveEntryId(fallback.id);
      }
      return next;
    });
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    if (draftEntries.some((d) => !d.date)) return;

    const finalEntries = draftEntries.map((d) => buildFinalEntry(d, data.subjects));
    const payload = normalizeExamPayload({
      title,
      notes,
      entries: finalEntries,
    });

    const totalTopics = payload.syllabus.length;
    const subjectCount = payload.entries?.length ?? 1;

    if (exam) {
      updateExam(exam.id, payload);
      toast({
        kind: 'success',
        title: 'Exam updated',
        message: `${subjectCount} ${subjectCount === 1 ? 'subject' : 'subjects'} · ${totalTopics} topics in checklist`,
      });
    } else {
      createExam(payload);
      toast({
        kind: 'success',
        title: 'Exam scheduled',
        message:
          totalTopics > 0
            ? `${subjectCount} ${subjectCount === 1 ? 'subject' : 'subjects'} · ${totalTopics} topics in checklist`
            : `${subjectCount} ${subjectCount === 1 ? 'subject' : 'subjects'} scheduled`,
      });
    }
    onClose();
  };

  return (
    <Modal open onClose={onClose} title={exam ? 'Edit Exam' : 'Schedule Exam'} size="lg">
      <form onSubmit={submit} className="space-y-4">
        <div>
          <label className="block label">Exam Title *</label>
          <input
            className="input"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="e.g. Practical Examination DEC-2026 or End Semester Exam"
            required
            data-autofocus
          />
        </div>

        {/* Subjects inside this Exam */}
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="text-xs font-semibold text-ink">
                Subjects in this exam ({draftEntries.length})
              </span>
              <span className="hidden text-[11px] text-muted sm:inline">
                Each subject keeps its own date, timing, venue & syllabus
              </span>
            </div>
            <button
              type="button"
              onClick={handleAddSubjectRow}
              className="btn-outline btn-xs gap-1 px-2.5 py-1 text-xs"
            >
              <Plus size={13} /> Add subject
            </button>
          </div>

          <div className="space-y-2.5">
            {draftEntries.map((entry, idx) => {
              const isExpanded = entry.id === activeEntryId;
              const selectedSubject = entry.subjectId ? subjectById.get(entry.subjectId) : null;
              const usedSubjectIds = new Set(
                draftEntries
                  .filter((other) => other.id !== entry.id && other.subjectId)
                  .map((other) => other.subjectId),
              );

              if (!isExpanded) {
                const durNum = Number(entry.durationMinutes) || 0;
                return (
                  <div
                    key={entry.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-ctl border border-line bg-elevated/35 px-3.5 py-2.5 transition-colors hover:border-line hover:bg-elevated/60"
                  >
                    <button
                      type="button"
                      onClick={() => setActiveEntryId(entry.id)}
                      className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1 text-left"
                    >
                      <span className="text-[11px] font-semibold tabular text-muted">
                        #{idx + 1}
                      </span>
                      {selectedSubject ? (
                        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-ink">
                          <span
                            className="h-2 w-2 rounded-full shrink-0"
                            style={{ background: selectedSubject.color }}
                          />
                          <span className="truncate">
                            {selectedSubject.code} · {selectedSubject.name}
                          </span>
                        </span>
                      ) : (
                        <span className="text-xs italic text-muted">No subject linked</span>
                      )}
                      <span className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-muted tabular">
                        {entry.date && (
                          <span className="inline-flex items-center gap-1">
                            <Calendar size={11} />
                            {formatDateShort(entry.date)}
                          </span>
                        )}
                        {entry.time && (
                          <span className="inline-flex items-center gap-1">
                            <Clock size={11} />
                            {formatHHMM12(entry.time)}
                            {durNum > 0 ? ` (${durNum}m)` : ''}
                          </span>
                        )}
                        {entry.venue.trim() && (
                          <span className="inline-flex items-center gap-1">
                            <MapPin size={11} />
                            {entry.venue.trim()}
                          </span>
                        )}
                      </span>
                    </button>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <span className="chip text-[10px] py-0.5 px-2 tabular">
                        {entry.selectedTopicIds.size} topics
                      </span>
                      <button
                        type="button"
                        onClick={() => setActiveEntryId(entry.id)}
                        className="btn-ghost btn-xs px-2 py-0.5 text-xs text-accent"
                      >
                        Edit
                      </button>
                      {draftEntries.length > 1 && (
                        <button
                          type="button"
                          onClick={() => handleRemoveEntry(entry.id)}
                          className="btn-ghost btn-xs h-6 w-6 p-0 text-muted hover:text-danger"
                          title="Remove subject from exam"
                          aria-label={`Remove subject ${idx + 1}`}
                        >
                          <Trash2 size={12} />
                        </button>
                      )}
                    </div>
                  </div>
                );
              }

              return (
                <ExpandedEntryEditor
                  key={entry.id}
                  entry={entry}
                  index={idx}
                  totalEntries={draftEntries.length}
                  previousDate={idx > 0 ? draftEntries[idx - 1]?.date : undefined}
                  activeSubjects={activeSubjects}
                  usedSubjectIds={usedSubjectIds}
                  selectedSubject={selectedSubject ?? null}
                  suggestions={suggestions}
                  venueDatalistId={venueDatalistId}
                  onSubjectChange={(subId) => handleSubjectChange(entry.id, subId)}
                  onPatch={(updater) => patchEntry(entry.id, updater)}
                  onRemove={() => handleRemoveEntry(entry.id)}
                />
              );
            })}
          </div>

          <datalist id={venueDatalistId}>
            {suggestions.venues.map((v) => (
              <option key={v} value={v} />
            ))}
          </datalist>

          <button
            type="button"
            onClick={handleAddSubjectRow}
            className="flex w-full items-center justify-center gap-1.5 rounded-ctl border border-dashed border-line py-2 text-xs font-medium text-muted transition-colors hover:border-accent/50 hover:bg-elevated/40 hover:text-ink"
          >
            <Plus size={14} /> Add another subject to this exam
          </button>
        </div>

        <div>
          <label className="block label">Instructions / Notes</label>
          <textarea
            className="input resize-none"
            rows={2}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Bring scientific calculator, hall ticket, admit card..."
          />
        </div>

        <div className="flex justify-end gap-2 border-t border-line pt-3">
          <button type="button" className="btn-outline" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn-primary">
            {exam ? 'Save changes' : 'Schedule exam'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

/* ------------------------------------------------------------------
   Expanded Subject Row Editor
------------------------------------------------------------------ */

function ExpandedEntryEditor({
  entry,
  index,
  totalEntries,
  previousDate,
  activeSubjects,
  usedSubjectIds,
  selectedSubject,
  suggestions,
  venueDatalistId,
  onSubjectChange,
  onPatch,
  onRemove,
}: {
  entry: DraftEntry;
  index: number;
  totalEntries: number;
  previousDate?: ISODate;
  activeSubjects: Subject[];
  usedSubjectIds: Set<string>;
  selectedSubject: Subject | null;
  suggestions: ReturnType<typeof buildExamSuggestions>;
  venueDatalistId: string;
  onSubjectChange: (subId: string) => void;
  onPatch: (updater: (prev: DraftEntry) => DraftEntry) => void;
  onRemove: () => void;
}) {
  const moduleGroups = useMemo<ModuleGroup[]>(() => {
    if (!selectedSubject || selectedSubject.topics.length === 0) return [];
    const map = new Map<string, Topic[]>();
    for (const topic of selectedSubject.topics) {
      const modName = topic.module?.trim() || 'General Topics';
      const list = map.get(modName);
      if (list) list.push(topic);
      else map.set(modName, [topic]);
    }
    return Array.from(map.entries()).map(([name, topics]) => ({ name, topics }));
  }, [selectedSubject]);

  const filteredGroups = useMemo(() => {
    if (!entry.topicSearch.trim()) return moduleGroups;
    const q = entry.topicSearch.trim().toLowerCase();
    return moduleGroups
      .map((group) => {
        const matchesGroupName = group.name.toLowerCase().includes(q);
        const matchingTopics = group.topics.filter(
          (t) => matchesGroupName || t.title.toLowerCase().includes(q),
        );
        return { name: group.name, topics: matchingTopics };
      })
      .filter((g) => g.topics.length > 0);
  }, [moduleGroups, entry.topicSearch]);

  const toggleGroup = (group: ModuleGroup) => {
    const allSelected = group.topics.every((t) => entry.selectedTopicIds.has(t.id));
    onPatch((prev) => {
      const next = new Set(prev.selectedTopicIds);
      if (allSelected) group.topics.forEach((t) => next.delete(t.id));
      else group.topics.forEach((t) => next.add(t.id));
      return { ...prev, selectedTopicIds: next };
    });
  };

  const toggleTopic = (topicId: string) => {
    onPatch((prev) => {
      const next = new Set(prev.selectedTopicIds);
      if (next.has(topicId)) next.delete(topicId);
      else next.add(topicId);
      return { ...prev, selectedTopicIds: next };
    });
  };

  const toggleCollapseModule = (moduleName: string) => {
    onPatch((prev) => {
      const next = new Set(prev.collapsedModules);
      if (next.has(moduleName)) next.delete(moduleName);
      else next.add(moduleName);
      return { ...prev, collapsedModules: next };
    });
  };

  const prevSummary = suggestions.previousSummary;
  const applyPreviousBundle = (useNextSlot: boolean) => {
    if (!prevSummary) return;
    const chosenTime = useNextSlot ? prevSummary.nextSlotTime : prevSummary.time;
    onPatch((prev) => ({
      ...prev,
      time: chosenTime ?? prev.time,
      durationMinutes:
        prevSummary.durationMinutes > 0
          ? String(prevSummary.durationMinutes)
          : prev.durationMinutes,
      venue: prevSummary.venue || prev.venue,
    }));
  };

  return (
    <div className="space-y-3 rounded-card border border-accent/40 bg-surface/80 p-3.5">
      {totalEntries > 1 && (
        <div className="flex items-center justify-between gap-2 border-b border-line/70 pb-2">
          <div className="flex items-center gap-2">
            <span className="text-xs font-semibold tabular text-accent">Subject #{index + 1}</span>
            {selectedSubject && (
              <span className="text-xs text-muted truncate">
                {selectedSubject.code} · {selectedSubject.name}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onRemove}
            className="btn-ghost btn-xs gap-1 px-2 py-0.5 text-xs text-muted hover:text-danger"
          >
            <Trash2 size={12} /> Remove
          </button>
        </div>
      )}

      {/* Subject & Date */}
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className="block label">Subject</label>
          <select
            className="input"
            value={entry.subjectId}
            onChange={(e) => onSubjectChange(e.target.value)}
          >
            <option value="">No subject linked</option>
            {activeSubjects.map((s) => (
              <option key={s.id} value={s.id}>
                {s.code} · {s.name}
                {usedSubjectIds.has(s.id) ? ' (already added)' : ''}
              </option>
            ))}
          </select>
        </div>

        <div>
          <div className="flex items-center justify-between gap-2">
            <label className="block label">Exam Date *</label>
            {previousDate && (
              <div className="mb-1.5 flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => onPatch((p) => ({ ...p, date: previousDate }))}
                  className={cn(
                    'rounded border px-1.5 py-0.5 text-[10px] transition-colors',
                    entry.date === previousDate
                      ? 'border-accent/45 bg-accent-soft text-accent'
                      : 'border-line text-muted hover:text-ink',
                  )}
                >
                  Same day
                </button>
                <button
                  type="button"
                  onClick={() => onPatch((p) => ({ ...p, date: addDaysISO(previousDate, 1) }))}
                  className={cn(
                    'rounded border px-1.5 py-0.5 text-[10px] transition-colors',
                    entry.date === addDaysISO(previousDate, 1)
                      ? 'border-accent/45 bg-accent-soft text-accent'
                      : 'border-line text-muted hover:text-ink',
                  )}
                >
                  +1 day
                </button>
              </div>
            )}
          </div>
          <input
            type="date"
            className="input tabular"
            value={entry.date}
            onChange={(e) => onPatch((p) => ({ ...p, date: e.target.value }))}
            required
          />
        </div>
      </div>

      {/* Topic and Module syllabus selector */}
      {selectedSubject && (
        <div className="space-y-3 rounded-card border border-line bg-surface/70 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <BookOpen size={15} className="shrink-0 text-accent" />
              <div>
                <span className="text-xs font-semibold text-ink">Exam Syllabus & Topics</span>
                <span className="ml-2 hidden text-[11px] text-muted sm:inline">
                  Choose which modules and topics are in this subject
                </span>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="chip px-2 py-0.5 text-[11px] font-medium">
                {entry.selectedTopicIds.size} of {selectedSubject.topics.length} selected
              </span>
              <button
                type="button"
                className="btn-ghost btn-xs px-2 py-0.5 text-xs"
                onClick={() =>
                  onPatch((p) => ({
                    ...p,
                    selectedTopicIds: new Set(selectedSubject.topics.map((t) => t.id)),
                  }))
                }
              >
                Select all
              </button>
              <button
                type="button"
                className="btn-ghost btn-xs px-2 py-0.5 text-xs text-muted hover:text-danger"
                onClick={() => onPatch((p) => ({ ...p, selectedTopicIds: new Set() }))}
              >
                Clear all
              </button>
            </div>
          </div>

          {selectedSubject.topics.length === 0 ? (
            <p className="rounded border border-line/50 bg-elevated/40 p-2 text-xs italic text-muted">
              This subject has no topics in its syllabus yet. You can add topics directly to its checklist later.
            </p>
          ) : (
            <>
              {selectedSubject.topics.length > 5 && (
                <div className="relative">
                  <Search
                    size={13}
                    className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted"
                  />
                  <input
                    type="text"
                    value={entry.topicSearch}
                    onChange={(e) => onPatch((p) => ({ ...p, topicSearch: e.target.value }))}
                    placeholder="Search topics or modules..."
                    className="input input-sm h-8 w-full pl-7 text-xs"
                  />
                </div>
              )}

              <div className="max-h-48 space-y-2 overflow-y-auto divide-y divide-line/30 pr-1">
                {filteredGroups.length === 0 ? (
                  <p className="py-4 text-center text-xs italic text-muted">
                    No topics match &ldquo;{entry.topicSearch}&rdquo;
                  </p>
                ) : (
                  filteredGroups.map((group) => {
                    const selectedInGroup = group.topics.filter((t) =>
                      entry.selectedTopicIds.has(t.id),
                    ).length;
                    const isAllGroupSelected =
                      group.topics.length > 0 && selectedInGroup === group.topics.length;
                    const isGroupPartiallySelected =
                      selectedInGroup > 0 && !isAllGroupSelected;
                    const isCollapsed = entry.collapsedModules.has(group.name);

                    return (
                      <div key={group.name} className="space-y-1.5 pt-2 first:pt-0">
                        <div className="flex items-center justify-between gap-2 rounded-lg border border-line/60 bg-elevated/60 px-2.5 py-1.5">
                          <label className="flex min-w-0 flex-1 cursor-pointer select-none items-center gap-2">
                            <IndeterminateCheckbox
                              checked={isAllGroupSelected}
                              indeterminate={isGroupPartiallySelected}
                              onChange={() => toggleGroup(group)}
                              className="rounded border-line text-accent focus:ring-accent"
                            />
                            <span className="truncate text-xs font-semibold text-ink">
                              {group.name}
                            </span>
                          </label>
                          <div className="flex shrink-0 items-center gap-1.5">
                            <span className="rounded border border-line/50 bg-surface px-1.5 py-0.5 text-[10px] tabular text-muted">
                              {selectedInGroup}/{group.topics.length}
                            </span>
                            <button
                              type="button"
                              className="btn-ghost btn-xs h-6 w-6 p-0 text-muted hover:text-ink"
                              onClick={() => toggleCollapseModule(group.name)}
                              title={isCollapsed ? 'Expand module' : 'Collapse module'}
                            >
                              {isCollapsed ? <ChevronDown size={13} /> : <ChevronUp size={13} />}
                            </button>
                          </div>
                        </div>

                        {!isCollapsed && (
                          <div className="animate-fade-in grid grid-cols-1 gap-1 pl-6 pr-1 sm:grid-cols-2">
                            {group.topics.map((t) => {
                              const isChecked = entry.selectedTopicIds.has(t.id);
                              return (
                                <label
                                  key={t.id}
                                  className={cn(
                                    'flex cursor-pointer items-center gap-2 rounded-md p-1.5 text-xs transition-colors hover:bg-elevated/50',
                                    isChecked ? 'bg-elevated/20 font-medium text-ink' : 'text-muted',
                                  )}
                                >
                                  <input
                                    type="checkbox"
                                    checked={isChecked}
                                    onChange={() => toggleTopic(t.id)}
                                    className="rounded border-line text-accent focus:ring-accent"
                                  />
                                  <span className="truncate" title={t.title}>
                                    {t.title}
                                  </span>
                                </label>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>

              {entry.selectedTopicIds.size === 0 && (
                <div className="flex items-center gap-2 rounded-lg border border-warn/25 bg-warn/10 p-2 text-xs text-warn">
                  <AlertCircle size={14} className="shrink-0" />
                  <span>0 topics selected for this subject.</span>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* Quick-Fill Suggestion Bar from Previous Subject */}
      {prevSummary && (
        <div className="flex flex-wrap items-center gap-2 rounded-ctl border border-accent/25 bg-accent-soft/35 px-3 py-2 text-xs">
          <span className="inline-flex items-center gap-1.5 font-medium text-ink">
            <Sparkles size={13} className="text-accent" />
            <span>From {prevSummary.label}:</span>
          </span>
          <button
            type="button"
            onClick={() => applyPreviousBundle(false)}
            className="rounded border border-line bg-surface px-2 py-0.5 text-[11px] font-medium text-ink transition-colors hover:border-accent/50 hover:text-accent tabular"
          >
            Same (
            {[
              prevSummary.time ? formatHHMM12(prevSummary.time) : null,
              prevSummary.durationMinutes > 0 ? `${prevSummary.durationMinutes}m` : null,
              prevSummary.venue || null,
            ]
              .filter(Boolean)
              .join(' · ')}
            )
          </button>
          {prevSummary.nextSlotTime && (
            <button
              type="button"
              onClick={() => applyPreviousBundle(true)}
              className="rounded border border-line bg-surface px-2 py-0.5 text-[11px] font-medium text-ink transition-colors hover:border-accent/50 hover:text-accent tabular"
            >
              Next slot (
              {[
                formatHHMM12(prevSummary.nextSlotTime),
                prevSummary.durationMinutes > 0 ? `${prevSummary.durationMinutes}m` : null,
                prevSummary.venue || null,
              ]
                .filter(Boolean)
                .join(' · ')}
              )
            </button>
          )}
        </div>
      )}

      {/* Start Time, Duration & Venue with Per-Field Smart Suggestions */}
      <div className="grid gap-3 sm:grid-cols-3">
        <div>
          <label className="block label">Start Time</label>
          <input
            type="time"
            className="input tabular"
            value={entry.time}
            onChange={(e) => onPatch((p) => ({ ...p, time: e.target.value as HHMM | '' }))}
          />
          {suggestions.times.length > 0 && (
            <div className="mt-1.5 flex flex-wrap gap-1">
              {suggestions.times.map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => onPatch((p) => ({ ...p, time: t }))}
                  className={cn(
                    'rounded border px-1.5 py-0.5 text-[10px] tabular transition-colors',
                    entry.time === t
                      ? 'border-accent/50 bg-accent-soft text-accent font-medium'
                      : 'border-line bg-elevated/50 text-muted hover:border-accent/40 hover:text-ink',
                  )}
                >
                  {formatHHMM12(t)}
                </button>
              ))}
            </div>
          )}
        </div>

        <div>
          <label className="block label">Duration (min)</label>
          <input
            type="number"
            min={10}
            max={600}
            className="input tabular"
            value={entry.durationMinutes}
            onChange={(e) => onPatch((p) => ({ ...p, durationMinutes: e.target.value }))}
            placeholder="e.g. 180"
          />
          {suggestions.durations.length > 0 && (
            <div className="mt-1.5 flex flex-wrap gap-1">
              {suggestions.durations.map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => onPatch((p) => ({ ...p, durationMinutes: String(d) }))}
                  className={cn(
                    'rounded border px-1.5 py-0.5 text-[10px] tabular transition-colors',
                    Number(entry.durationMinutes) === d
                      ? 'border-accent/50 bg-accent-soft text-accent font-medium'
                      : 'border-line bg-elevated/50 text-muted hover:border-accent/40 hover:text-ink',
                  )}
                >
                  {d} min
                </button>
              ))}
            </div>
          )}
        </div>

        <div>
          <label className="block label">Venue / Hall</label>
          <input
            className="input"
            list={venueDatalistId}
            value={entry.venue}
            onChange={(e) => onPatch((p) => ({ ...p, venue: e.target.value }))}
            placeholder="e.g. LAB-2, Room 204"
          />
          {suggestions.venues.length > 0 && (
            <div className="mt-1.5 flex flex-wrap gap-1">
              {suggestions.venues.map((v) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => onPatch((p) => ({ ...p, venue: v }))}
                  className={cn(
                    'rounded border px-1.5 py-0.5 text-[10px] transition-colors',
                    entry.venue.trim().toLowerCase() === v.toLowerCase()
                      ? 'border-accent/50 bg-accent-soft text-accent font-medium'
                      : 'border-line bg-elevated/50 text-muted hover:border-accent/40 hover:text-ink',
                  )}
                >
                  {v}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
