import type {
  Exam,
  ExamSubjectEntry,
  ExamSyllabusItem,
  HHMM,
  ISODate,
  Subject,
  Topic,
} from '@/types';
import { hhmmToMinutes, MINUTES_PER_DAY, minutesToHHMM } from '@/utils/date';
import { pct } from '@/utils/misc';
import { daysUntil } from '@/utils/time';

export interface ExamProgress {
  checked: number;
  total: number;
  percent: number;
}

export interface ExamDateInfo {
  entriesSorted: ExamSubjectEntry[];
  firstDate: ISODate;
  lastDate: ISODate;
  nextUpcomingEntry: ExamSubjectEntry | null;
  isUpcoming: boolean;
  sortDate: ISODate;
  sortTime: string;
  daysToNext: number;
}

export interface ExamPreviousSummary {
  label: string;
  date: ISODate;
  time: HHMM | null;
  durationMinutes: number;
  venue: string;
  nextSlotTime: HHMM | null;
}

export interface ExamFieldSuggestions {
  times: HHMM[];
  durations: number[];
  venues: string[];
  previousSummary: ExamPreviousSummary | null;
}

export function getExamEntries(exam: Exam): ExamSubjectEntry[] {
  if (exam.entries && exam.entries.length > 0) {
    return exam.entries;
  }
  return [
    {
      id: exam.id,
      subjectId: exam.subjectId,
      date: exam.date,
      time: exam.time,
      durationMinutes: exam.durationMinutes,
      venue: exam.venue,
      syllabus: exam.syllabus,
      syllabusChecked: exam.syllabusChecked,
    },
  ];
}

export function getExamProgress(exam: Exam): ExamProgress {
  const entries = getExamEntries(exam);
  let checked = 0;
  let total = 0;
  for (const entry of entries) {
    total += entry.syllabus.length;
    checked += entry.syllabusChecked.length;
  }
  return {
    checked,
    total,
    percent: pct(checked, total),
  };
}

export function sortExamEntries(entries: readonly ExamSubjectEntry[]): ExamSubjectEntry[] {
  return [...entries].sort(
    (a, b) => a.date.localeCompare(b.date) || (a.time ?? '').localeCompare(b.time ?? ''),
  );
}

export function getExamDateInfo(exam: Exam, today: ISODate): ExamDateInfo {
  const entriesSorted = sortExamEntries(getExamEntries(exam));
  const first = entriesSorted[0];
  const last = entriesSorted[entriesSorted.length - 1];
  const firstDate = first?.date ?? exam.date;
  const lastDate = last?.date ?? exam.date;
  const nextUpcomingEntry = entriesSorted.find((entry) => entry.date >= today) ?? null;
  const isUpcoming = nextUpcomingEntry !== null;
  const sortDate = nextUpcomingEntry?.date ?? firstDate;
  const sortTime = nextUpcomingEntry?.time ?? first?.time ?? '';
  const targetDate = nextUpcomingEntry ? nextUpcomingEntry.date : lastDate;

  return {
    entriesSorted,
    firstDate,
    lastDate,
    nextUpcomingEntry,
    isUpcoming,
    sortDate,
    sortTime,
    daysToNext: daysUntil(targetDate, today),
  };
}

export function computeNextSlotTime(time: HHMM | null, durationMinutes: number): HHMM | null {
  if (!time || !/^\d{1,2}:\d{2}$/.test(time) || durationMinutes <= 0) return null;
  const endMin = hhmmToMinutes(time) + durationMinutes;
  if (endMin <= 0 || endMin >= MINUTES_PER_DAY) return null;
  return minutesToHHMM(endMin);
}

type SuggestableEntry = Pick<
  ExamSubjectEntry,
  'id' | 'subjectId' | 'date' | 'time' | 'durationMinutes' | 'venue'
>;

function hasFilledSchedule(entry: SuggestableEntry): boolean {
  return Boolean(entry.time) || entry.durationMinutes > 0 || entry.venue.trim() !== '';
}

export function buildExamSuggestions(params: {
  currentEntries: SuggestableEntry[];
  activeEntryId: string;
  allExams: Exam[];
  currentExamId?: string | null;
  subjectLabelMap?: Map<string, string>;
}): ExamFieldSuggestions {
  const { currentEntries, activeEntryId, allExams, currentExamId, subjectLabelMap } = params;
  const activeIdx = currentEntries.findIndex((e) => e.id === activeEntryId);

  let previousEntry: SuggestableEntry | null = null;
  if (activeIdx > 0) {
    for (let i = activeIdx - 1; i >= 0; i--) {
      if (hasFilledSchedule(currentEntries[i])) {
        previousEntry = currentEntries[i];
        break;
      }
    }
  }
  if (!previousEntry) {
    previousEntry =
      currentEntries.find((e) => e.id !== activeEntryId && hasFilledSchedule(e)) ?? null;
  }

  const times: HHMM[] = [];
  const timeSeen = new Set<string>();
  const addTime = (t: HHMM | null | undefined, limit = 4) => {
    if (!t || times.length >= limit || timeSeen.has(t)) return;
    timeSeen.add(t);
    times.push(t);
  };

  const durations: number[] = [];
  const durationSeen = new Set<number>();
  const addDuration = (d: number | undefined, limit = 4) => {
    if (!d || d <= 0 || durations.length >= limit || durationSeen.has(d)) return;
    durationSeen.add(d);
    durations.push(d);
  };

  const venues: string[] = [];
  const venueSeen = new Set<string>();
  const addVenue = (v: string | undefined, limit = 5) => {
    const trimmed = (v ?? '').trim();
    if (!trimmed || venues.length >= limit) return;
    const key = trimmed.toLowerCase();
    if (venueSeen.has(key)) return;
    venueSeen.add(key);
    venues.push(trimmed);
  };

  // Priority 1 & 2: Previous entry in this exam + computed next slot time
  let previousSummary: ExamPreviousSummary | null = null;
  if (previousEntry) {
    const nextSlotTime = computeNextSlotTime(previousEntry.time, previousEntry.durationMinutes);
    addTime(previousEntry.time);
    addTime(nextSlotTime);
    addDuration(previousEntry.durationMinutes);
    addVenue(previousEntry.venue);

    const prevIndex = currentEntries.findIndex((e) => e.id === previousEntry.id);
    const label =
      (previousEntry.subjectId && subjectLabelMap?.get(previousEntry.subjectId)) ||
      (prevIndex >= 0 ? `Subject #${prevIndex + 1}` : 'Previous subject');

    previousSummary = {
      label,
      date: previousEntry.date,
      time: previousEntry.time,
      durationMinutes: previousEntry.durationMinutes,
      venue: previousEntry.venue.trim(),
      nextSlotTime,
    };
  }

  // Priority 3: Other entries in the current exam (reverse order so recent ones come first)
  for (let i = currentEntries.length - 1; i >= 0; i--) {
    const entry = currentEntries[i];
    if (entry.id === activeEntryId || entry.id === previousEntry?.id) continue;
    addTime(entry.time);
    addDuration(entry.durationMinutes);
    addVenue(entry.venue);
  }

  // Priority 4: Most recently created / scheduled other exams
  const pastExamsSorted = [...allExams]
    .filter((e) => e.id !== currentExamId)
    .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || '') || b.date.localeCompare(a.date));

  for (const exam of pastExamsSorted) {
    for (const entry of getExamEntries(exam)) {
      addTime(entry.time);
      addDuration(entry.durationMinutes);
      addVenue(entry.venue);
    }
  }

  return {
    times,
    durations,
    venues,
    previousSummary,
  };
}

export function flattenSyllabusFromEntries(entries: readonly ExamSubjectEntry[]): {
  syllabus: ExamSyllabusItem[];
  syllabusChecked: string[];
} {
  if (entries.length === 1) {
    return {
      syllabus: entries[0].syllabus,
      syllabusChecked: entries[0].syllabusChecked,
    };
  }
  const syllabus: ExamSyllabusItem[] = [];
  const syllabusChecked: string[] = [];
  const checkedSet = new Set<string>();

  for (const entry of entries) {
    for (const item of entry.syllabus) {
      syllabus.push(item);
    }
    for (const id of entry.syllabusChecked) {
      if (!checkedSet.has(id)) {
        checkedSet.add(id);
        syllabusChecked.push(id);
      }
    }
  }
  return { syllabus, syllabusChecked };
}

export function normalizeExamPayload(input: {
  title: string;
  notes: string;
  entries: ExamSubjectEntry[];
}): Omit<Exam, 'id' | 'createdAt'> {
  const sortedEntries = sortExamEntries(
    input.entries.map((entry) => ({
      ...entry,
      durationMinutes: Math.max(0, Number(entry.durationMinutes) || 0),
      venue: entry.venue.trim(),
    })),
  );
  const first = sortedEntries[0];
  const { syllabus, syllabusChecked } = flattenSyllabusFromEntries(sortedEntries);

  return {
    title: input.title.trim(),
    subjectId: first?.subjectId ?? null,
    date: first?.date ?? '',
    time: first?.time ?? null,
    durationMinutes: first?.durationMinutes ?? 0,
    venue: first?.venue ?? '',
    syllabus,
    syllabusChecked,
    entries: sortedEntries,
    notes: input.notes.trim(),
  };
}

export interface ExamSyllabusModuleGroup {
  name: string;
  isFallback: boolean;
  items: ExamSyllabusItem[];
  checkedCount: number;
  totalCount: number;
  allChecked: boolean;
  someChecked: boolean;
}

/**
 * Group an exam entry's syllabus items by their linked subject topic's module,
 * preserving encounter order and placing untagged/custom items under "General Topics".
 */
export function groupExamSyllabusByModule(
  syllabus: readonly ExamSyllabusItem[],
  syllabusChecked: readonly string[],
  subject: Subject | null,
): ExamSyllabusModuleGroup[] {
  const byId = new Map<string, Topic>();
  const byTitle = new Map<string, Topic>();

  for (const topic of subject?.topics ?? []) {
    byId.set(topic.id, topic);
    const titleKey = topic.title.trim().toLowerCase();
    if (titleKey && !byTitle.has(titleKey)) {
      byTitle.set(titleKey, topic);
    }
  }

  const checkedSet = new Set(syllabusChecked);
  const namedGroups = new Map<string, ExamSyllabusItem[]>();
  const fallbackItems: ExamSyllabusItem[] = [];

  for (const item of syllabus) {
    const topicInfo =
      (item.topicId ? byId.get(item.topicId) : undefined) ??
      byTitle.get(item.text.trim().toLowerCase());
    const rawModule = topicInfo?.module?.trim() ?? '';

    if (rawModule) {
      const existing = namedGroups.get(rawModule);
      if (existing) existing.push(item);
      else namedGroups.set(rawModule, [item]);
    } else {
      fallbackItems.push(item);
    }
  }

  const buildGroup = (
    name: string,
    items: ExamSyllabusItem[],
    isFallback: boolean,
  ): ExamSyllabusModuleGroup => {
    let checkedCount = 0;
    for (const item of items) {
      if (checkedSet.has(item.id)) checkedCount += 1;
    }
    const totalCount = items.length;
    return {
      name,
      isFallback,
      items,
      checkedCount,
      totalCount,
      allChecked: totalCount > 0 && checkedCount === totalCount,
      someChecked: checkedCount > 0 && checkedCount < totalCount,
    };
  };

  const groups: ExamSyllabusModuleGroup[] = [];
  for (const [name, items] of namedGroups.entries()) {
    groups.push(buildGroup(name, items, false));
  }
  if (fallbackItems.length > 0) {
    groups.push(buildGroup('General Topics', fallbackItems, true));
  }
  return groups;
}

/**
 * Return an updated checked-ID list after checking or unchecking a batch of syllabus item IDs.
 */
export function applySyllabusItemsChecked(
  syllabus: readonly ExamSyllabusItem[],
  syllabusChecked: readonly string[],
  itemIds: readonly string[],
  checked: boolean,
): string[] {
  if (itemIds.length === 0) return [...syllabusChecked];

  if (!checked) {
    const removeSet = new Set(itemIds);
    return syllabusChecked.filter((id) => !removeSet.has(id));
  }

  const validIds = new Set(syllabus.map((item) => item.id));
  const next = [...syllabusChecked];
  const seen = new Set(next);
  for (const id of itemIds) {
    if (validIds.has(id) && !seen.has(id)) {
      seen.add(id);
      next.push(id);
    }
  }
  return next;
}
