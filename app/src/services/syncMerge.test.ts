import { describe, expect, it } from 'vitest';
import { createDefaultData } from '@/data/defaults';
import { mergeAppData } from './syncMerge';
import type { Task } from '@/types';

function makeTask(id: string, title: string, updatedAt: string): Task {
  return {
    id,
    title,
    description: '',
    date: '2026-11-18',
    start: null,
    end: null,
    category: 'study',
    subjectId: null,
    priority: 'medium',
    difficulty: 3,
    estimatedMinutes: 30,
    actualMinutes: null,
    status: 'todo',
    recurrence: null,
    recurrenceParentId: null,
    notes: '',
    createdAt: updatedAt,
    updatedAt,
    completedAt: null,
    xpAwarded: 0,
    order: 0,
  };
}

describe('mergeAppData', () => {
  it('keeps tasks and habits created on both offline local and online remote', () => {
    const local = createDefaultData('2026-11-18T10:00:00.000Z');
    local.lastUpdated = '2026-11-18T12:00:00.000Z';
    local.profile.onboarded = true;
    local.tasks = [makeTask('t_local', 'Offline laptop task', '2026-11-18T12:00:00.000Z')];
    local.dailyLogs = [
      {
        date: '2026-11-18',
        wokeAt: '05:30',
        sleptAt: null,
        sleepMinutes: null,
        minutes: { study: 60, coding: 0, college: 0, travel: 0, relationship: 0, exercise: 0, entertainment: 0, socialMedia: 0, other: 0 },
        relationshipDayMinutes: 0,
        relationshipNightMinutes: 0,
        habitsDone: ['h1'],
        habitsSkipped: [],
        mood: null,
        energy: null,
        note: '',
        reviewWentWell: '',
        reviewImprove: '',
        reviewedAt: null,
        score: null,
        xpEarned: 0,
      },
    ];

    const remote = createDefaultData('2026-11-18T10:00:00.000Z');
    remote.lastUpdated = '2026-11-18T12:05:00.000Z';
    remote.profile.onboarded = true;
    remote.tasks = [makeTask('t_remote', 'Phone task', '2026-11-18T12:05:00.000Z')];
    remote.dailyLogs = [
      {
        date: '2026-11-18',
        wokeAt: null,
        sleptAt: null,
        sleepMinutes: null,
        minutes: { study: 30, coding: 45, college: 0, travel: 0, relationship: 0, exercise: 0, entertainment: 0, socialMedia: 0, other: 0 },
        relationshipDayMinutes: 0,
        relationshipNightMinutes: 0,
        habitsDone: ['h2'],
        habitsSkipped: [],
        mood: 4,
        energy: null,
        note: '',
        reviewWentWell: 'Focused well',
        reviewImprove: '',
        reviewedAt: '2026-11-18T12:05:00.000Z',
        score: null,
        xpEarned: 0,
      },
    ];

    const merged = mergeAppData(local, remote, '2026-11-18');
    expect(merged.tasks.map((t) => t.id).sort()).toEqual(['t_local', 't_remote']);

    const log = merged.dailyLogs.find((l) => l.date === '2026-11-18')!;
    expect(log.habitsDone.sort()).toEqual(['h1', 'h2']);
    expect(log.wokeAt).toBe('05:30');
    expect(log.mood).toBe(4);
    expect(log.minutes.study).toBe(60);
    expect(log.minutes.coding).toBe(45);
  });

  it('keeps deleted study materials deleted across devices using tombstones', () => {
    const laptop = createDefaultData('2026-12-02T10:00:00.000Z');
    laptop.lastUpdated = '2026-12-02T12:10:00.000Z';
    laptop.deletedMaterialIds = { mat_1: '2026-12-02T12:10:00.000Z' };
    laptop.studyMaterials = [
      {
        id: 'mat_keep',
        title: 'Linear Regression PDF',
        description: '',
        type: 'pdf',
        subjectId: null,
        topicId: null,
        tags: [],
        createdAt: '2026-12-02T10:05:00.000Z',
        lastOpenedAt: null,
      },
    ];

    const phone = createDefaultData('2026-12-02T10:00:00.000Z');
    phone.lastUpdated = '2026-12-02T12:12:00.000Z';
    phone.studyMaterials = [
      {
        id: 'mat_1',
        title: 'Old Deleted Deck',
        description: '',
        type: 'other',
        subjectId: null,
        topicId: null,
        tags: [],
        createdAt: '2026-12-02T10:02:00.000Z',
        lastOpenedAt: null,
      },
      {
        id: 'mat_keep',
        title: 'Linear Regression PDF',
        description: '',
        type: 'pdf',
        subjectId: null,
        topicId: null,
        tags: [],
        createdAt: '2026-12-02T10:05:00.000Z',
        lastOpenedAt: null,
      },
    ];

    const merged = mergeAppData(phone, laptop, '2026-12-02');
    expect(merged.studyMaterials.map((m) => m.id)).toEqual(['mat_keep']);
    expect(merged.deletedMaterialIds?.mat_1).toBe('2026-12-02T12:10:00.000Z');
  });

  it('respects drive:<id> tombstones and deduplicates synthetic Drive entries sharing driveFileId', () => {
    const pc = createDefaultData('2026-12-02T10:00:00.000Z');
    pc.lastUpdated = '2026-12-02T12:00:00.000Z';
    pc.studyMaterials = [
      {
        id: 'mat_pc_authored',
        title: 'Linear Algebra Annotated Slides',
        description: 'With custom subject link',
        type: 'pdf',
        subjectId: 'sub_math',
        topicId: null,
        tags: ['unit1', 'exam'],
        cloudProvider: 'gdrive',
        driveFileId: 'drive_shared_1',
        fileName: 'slides.pdf',
        createdAt: '2026-12-02T10:00:00.000Z',
        lastOpenedAt: null,
      },
    ];

    const phone = createDefaultData('2026-12-02T10:00:00.000Z');
    phone.lastUpdated = '2026-12-02T12:05:00.000Z';
    phone.deletedMaterialIds = {
      'drive:drive_deleted_2': '2026-12-02T12:05:00.000Z',
    };
    phone.studyMaterials = [
      {
        id: 'mat_drv_drive_shared_1',
        title: 'slides',
        description: '',
        type: 'pdf',
        subjectId: null,
        topicId: null,
        tags: [],
        cloudProvider: 'gdrive',
        driveFileId: 'drive_shared_1',
        fileName: 'slides.pdf',
        createdAt: '2026-12-02T12:04:00.000Z',
        lastOpenedAt: null,
      },
      {
        id: 'mat_old_deleted',
        title: 'Deleted Drive Deck',
        description: '',
        type: 'pdf',
        subjectId: null,
        topicId: null,
        tags: [],
        cloudProvider: 'gdrive',
        driveFileId: 'drive_deleted_2',
        createdAt: '2026-12-02T10:01:00.000Z',
        lastOpenedAt: null,
      },
    ];

    const merged = mergeAppData(phone, pc, '2026-12-02');
    expect(merged.studyMaterials).toHaveLength(1);
    expect(merged.studyMaterials[0].id).toBe('mat_pc_authored');
    expect(merged.studyMaterials[0].title).toBe('Linear Algebra Annotated Slides');
  });
});
