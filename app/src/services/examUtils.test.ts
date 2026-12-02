import { describe, expect, it } from 'vitest';
import type { Exam, ExamSubjectEntry, Subject } from '@/types';
import {
  applySyllabusItemsChecked,
  buildExamSuggestions,
  computeNextSlotTime,
  getExamDateInfo,
  getExamEntries,
  getExamProgress,
  groupExamSyllabusByModule,
  normalizeExamPayload,
} from './examUtils';

function makeLegacyExam(overrides: Partial<Exam> = {}): Exam {
  return {
    id: 'exam_legacy',
    subjectId: 'sub_stat',
    title: 'STAT311 Practical',
    date: '2026-12-02',
    time: '10:00',
    durationMinutes: 180,
    venue: 'LAB-2',
    syllabus: [
      { id: 't1', text: 'R basics', topicId: 't1' },
      { id: 't2', text: 'ARIMA', topicId: 't2' },
    ],
    syllabusChecked: ['t1'],
    notes: 'Bring admit card',
    createdAt: '2026-11-25T10:00:00.000Z',
    ...overrides,
  };
}

function makeEntry(overrides: Partial<ExamSubjectEntry> = {}): ExamSubjectEntry {
  return {
    id: 'ent_1',
    subjectId: 'sub_1',
    date: '2026-12-02',
    time: '10:00',
    durationMinutes: 180,
    venue: 'LAB-2',
    syllabus: [],
    syllabusChecked: [],
    ...overrides,
  };
}

describe('examUtils', () => {
  it('synthesizes a 1-element entries list for legacy single-subject exams', () => {
    const legacy = makeLegacyExam();
    const entries = getExamEntries(legacy);

    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      id: 'exam_legacy',
      subjectId: 'sub_stat',
      date: '2026-12-02',
      time: '10:00',
      durationMinutes: 180,
      venue: 'LAB-2',
    });
    expect(getExamProgress(legacy)).toEqual({ checked: 1, total: 2, percent: 50 });
  });

  it('aggregates syllabus progress and multi-day date info across subjects', () => {
    const multi = makeLegacyExam({
      id: 'exam_multi',
      entries: [
        makeEntry({
          id: 'e1',
          subjectId: 'sub_1',
          date: '2026-11-30', // yesterday
          time: '09:30',
          syllabus: [{ id: 'a1', text: 'A1' }],
          syllabusChecked: ['a1'],
        }),
        makeEntry({
          id: 'e2',
          subjectId: 'sub_2',
          date: '2026-12-03', // upcoming (+2 days from Dec 1)
          time: '14:00',
          durationMinutes: 120,
          venue: 'LAB-1',
          syllabus: [
            { id: 'b1', text: 'B1' },
            { id: 'b2', text: 'B2' },
            { id: 'b3', text: 'B3' },
          ],
          syllabusChecked: ['b1'],
        }),
      ],
    });

    expect(getExamProgress(multi)).toEqual({ checked: 2, total: 4, percent: 50 });

    const info = getExamDateInfo(multi, '2026-12-01');
    expect(info.isUpcoming).toBe(true);
    expect(info.firstDate).toBe('2026-11-30');
    expect(info.lastDate).toBe('2026-12-03');
    expect(info.nextUpcomingEntry?.id).toBe('e2');
    expect(info.daysToNext).toBe(2);
  });

  it('computes next slot end times cleanly and guards midnight overflow', () => {
    expect(computeNextSlotTime('10:00', 180)).toBe('13:00');
    expect(computeNextSlotTime('09:30', 90)).toBe('11:00');
    expect(computeNextSlotTime('22:00', 180)).toBeNull();
    expect(computeNextSlotTime(null, 120)).toBeNull();
    expect(computeNextSlotTime('10:00', 0)).toBeNull();
  });

  it('prioritizes previous subject + next slot + deduplicated past venues cleanly', () => {
    const currentEntries = [
      makeEntry({
        id: 'e1',
        subjectId: 'sub_stat',
        date: '2026-12-02',
        time: '10:00',
        durationMinutes: 180,
        venue: 'LAB-2',
      }),
      makeEntry({
        id: 'e2',
        subjectId: null,
        date: '2026-12-02',
        time: null,
        durationMinutes: 0,
        venue: '',
      }),
    ];

    const pastExams: Exam[] = [
      makeLegacyExam({
        id: 'old_1',
        venue: 'lab-2', // duplicate ignoring case
        time: '14:00',
        durationMinutes: 120,
        createdAt: '2026-11-28T10:00:00.000Z',
      }),
      makeLegacyExam({
        id: 'old_2',
        venue: 'Room 204',
        time: '09:30',
        durationMinutes: 90,
        createdAt: '2026-11-20T10:00:00.000Z',
      }),
    ];

    const suggestions = buildExamSuggestions({
      currentEntries,
      activeEntryId: 'e2',
      allExams: pastExams,
      subjectLabelMap: new Map([['sub_stat', 'STAT311']]),
    });

    expect(suggestions.previousSummary).toEqual({
      label: 'STAT311',
      date: '2026-12-02',
      time: '10:00',
      durationMinutes: 180,
      venue: 'LAB-2',
      nextSlotTime: '13:00',
    });
    expect(suggestions.times).toEqual(['10:00', '13:00', '14:00', '09:30']);
    expect(suggestions.durations).toEqual([180, 120, 90]);
    expect(suggestions.venues).toEqual(['LAB-2', 'Room 204']);
  });

  it('normalizes multi-subject exam payload with sorted entries and legacy mirror fields', () => {
    const payload = normalizeExamPayload({
      title: '  Practical Examination DEC-2026  ',
      notes: '  Bring admit card ',
      entries: [
        makeEntry({
          id: 'e2',
          subjectId: 'sub_java',
          date: '2026-12-04',
          time: '14:00',
          durationMinutes: 120,
          venue: '  LAB-1 ',
          syllabus: [{ id: 'j1', text: 'JDBC' }],
          syllabusChecked: ['j1'],
        }),
        makeEntry({
          id: 'e1',
          subjectId: 'sub_stat',
          date: '2026-12-02',
          time: '10:00',
          durationMinutes: 180,
          venue: 'LAB-2 ',
          syllabus: [{ id: 's1', text: 'ARIMA' }],
          syllabusChecked: [],
        }),
      ],
    });

    expect(payload.title).toBe('Practical Examination DEC-2026');
    expect(payload.entries?.map((e) => e.id)).toEqual(['e1', 'e2']);
    expect(payload.subjectId).toBe('sub_stat');
    expect(payload.date).toBe('2026-12-02');
    expect(payload.venue).toBe('LAB-2');
    expect(payload.syllabus.map((s) => s.id)).toEqual(['s1', 'j1']);
    expect(payload.syllabusChecked).toEqual(['j1']);
  });

  it('groups syllabus topics by module with counts, partial state, fallback ordering, and null subject handling', () => {
    const subject: Subject = {
      id: 'sub_ds',
      code: 'CSIT379',
      name: 'Data Science',
      teacher: '',
      credits: 4,
      difficulty: 3,
      targetMinutes: 1800,
      color: '#3b82f6',
      topics: [
        { id: 't1', title: 'Introduction to data science', module: 'Module I — Foundations', done: false },
        { id: 't2', title: 'Analysis vs reporting', module: 'Module I — Foundations', done: false },
        { id: 't3', title: 'Computer Vision', module: 'Module II — Inference & Analytics', done: false },
        { id: 't4', title: 'Streaming data', module: 'Module II — Inference & Analytics', done: false },
        { id: 't5', title: 'Untagged topic', module: '   ', done: false },
      ],
      assignments: [],
      examDate: null,
      notes: '',
      archived: false,
    };

    const syllabus = [
      { id: 's1', text: 'Introduction to data science', topicId: 't1' },
      { id: 's_custom', text: 'Formula sheet review' },
      { id: 's2', text: 'computer vision' }, // case-insensitive title fallback
      { id: 's3', text: 'Analysis vs reporting', topicId: 't2' },
      { id: 's4', text: 'Streaming data', topicId: 't4' },
      { id: 's5', text: 'Untagged topic', topicId: 't5' },
    ];

    const groups = groupExamSyllabusByModule(
      syllabus,
      ['s1', 's2', 's4', 'stale_id'],
      subject,
    );

    expect(groups.map((g) => g.name)).toEqual([
      'Module I — Foundations',
      'Module II — Inference & Analytics',
      'General Topics',
    ]);
    expect(groups[0]).toMatchObject({
      isFallback: false,
      checkedCount: 1,
      totalCount: 2,
      allChecked: false,
      someChecked: true,
    });
    expect(groups[0].items.map((i) => i.id)).toEqual(['s1', 's3']);

    expect(groups[1]).toMatchObject({
      isFallback: false,
      checkedCount: 2,
      totalCount: 2,
      allChecked: true,
      someChecked: false,
    });

    expect(groups[2]).toMatchObject({
      isFallback: true,
      checkedCount: 0,
      totalCount: 2,
      allChecked: false,
      someChecked: false,
    });
    expect(groups[2].items.map((i) => i.id)).toEqual(['s_custom', 's5']);

    const nullSubjectGroups = groupExamSyllabusByModule(syllabus, ['s1'], null);
    expect(nullSubjectGroups).toHaveLength(1);
    expect(nullSubjectGroups[0]).toMatchObject({
      name: 'General Topics',
      isFallback: true,
      checkedCount: 1,
      totalCount: 6,
      allChecked: false,
      someChecked: true,
    });
  });

  it('applies bulk module check and uncheck without duplicating or touching unrelated items', () => {
    const syllabus = [
      { id: 'm1_a', text: 'M1 A' },
      { id: 'm1_b', text: 'M1 B' },
      { id: 'm2_a', text: 'M2 A' },
      { id: 'm2_b', text: 'M2 B' },
    ];

    const checked = applySyllabusItemsChecked(
      syllabus,
      ['m1_a', 'm2_a'],
      ['m1_a', 'm1_b', 'non_existent'],
      true,
    );
    expect(checked).toEqual(['m1_a', 'm2_a', 'm1_b']);

    const unchecked = applySyllabusItemsChecked(
      syllabus,
      checked,
      ['m1_a', 'm1_b'],
      false,
    );
    expect(unchecked).toEqual(['m2_a']);
  });
});
