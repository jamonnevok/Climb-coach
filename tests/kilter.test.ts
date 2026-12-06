import { describe, expect, it } from 'vitest';
import { previewKilterCsv, type KilterImportPreview } from '../src/sync/kilter';
import { gradePyramid } from '../src/engine/statistics';
import type { ClimbLog } from '../src/data/schema';

const HEADER = [
  'board',
  'angle',
  'climb_name',
  'date',
  'logged_grade',
  'displayed_grade',
  'is_benchmark',
  'tries',
  'is_mirror',
  'sessions_count',
  'tries_total',
  'is_repeat',
  'is_ascent',
  'comment',
].join(',');

function row(values: Record<string, string>) {
  const defaults: Record<string, string> = {
    board: 'Kilter Board',
    angle: '40',
    climb_name: 'Blue V4',
    date: '2026-11-20',
    logged_grade: '6b',
    displayed_grade: '6B+/V4',
    is_benchmark: '',
    tries: '3',
    is_mirror: '',
    sessions_count: '1',
    tries_total: '3',
    is_repeat: 'no',
    is_ascent: 'true',
    comment: '',
  };
  const data = { ...defaults, ...values };
  return [
    data.board,
    data.angle,
    data.climb_name,
    data.date,
    data.logged_grade,
    data.displayed_grade,
    data.is_benchmark,
    data.tries,
    data.is_mirror,
    data.sessions_count,
    data.tries_total,
    data.is_repeat,
    data.is_ascent,
    data.comment,
  ]
    .map((value) => `"${value.replace(/"/g, '""')}"`)
    .join(',');
}

function preview(rows: string[], existing: ClimbLog[] = [], today = '2026-11-24'): KilterImportPreview {
  return previewKilterCsv([HEADER, ...rows].join('\r\n'), existing, today);
}

describe('Kilter logbook CSV normalization', () => {
  it('parses BoardLib headers, CRLF, and quoted comments with commas', () => {
    const result = preview([row({ comment: 'Great, "fun" climb' })]);
    expect(result.rowsRead).toBe(1);
    expect(result.validRows).toBe(1);
    expect(result.rejectedRows).toEqual([]);
    expect(result.records[0].climb).toMatchObject({
      date: '2026-11-20',
      name: 'Blue V4',
      discipline: 'boulder',
      grade: '6B+',
      style: 'redpoint',
      setting: 'board',
      board: 'Kilter Board',
      boardAngleDeg: 40,
      attempts: 3,
      notes: 'Great, "fun" climb',
    });
    expect(result.records[0].climb.kilter).toMatchObject({
      loggedGrade: '6b',
      displayedGrade: '6B+/V4',
      isAscent: true,
      isBenchmark: null,
      isMirror: null,
    });
  });

  it('rejects missing required headers', () => {
    expect(() => previewKilterCsv('board,angle,date', [], '2026-11-24')).toThrow(/missing required headers/i);
  });

  it('reports invalid angle, unknown grade, malformed booleans, and future dates by row', () => {
    const result = preview([
      row({ angle: '91' }),
      row({ displayed_grade: 'V4' }),
      row({ is_ascent: 'maybe' }),
      row({ date: '2026-11-25' }),
      row({ date: '2026-02-30' }),
    ]);
    expect(result.validRows).toBe(0);
    expect(result.rejectedRows).toHaveLength(5);
    expect(result.rejectedRows.map((item) => item.reason)).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/angle/i),
        expect.stringMatching(/grade/i),
        expect.stringMatching(/boolean/i),
        expect.stringMatching(/future/i),
        expect.stringMatching(/valid YYYY-MM-DD/i),
      ]),
    );
  });

  it('uses displayed grade first, falls back only when it is blank, and normalizes case', () => {
    const displayed = preview([row({ logged_grade: '6A', displayed_grade: ' 6b+/V4 ' })]);
    const fallback = preview([row({ logged_grade: '6a+', displayed_grade: '' })]);
    expect(displayed.records[0].climb.grade).toBe('6B+');
    expect(fallback.records[0].climb.grade).toBe('6A+');
    expect(preview([row({ logged_grade: '6A', displayed_grade: 'V4' })]).rejectedRows).toHaveLength(1);
  });

  it('normalizes BoardLib local timestamps to their local calendar date', () => {
    const result = preview([row({ date: '2026-11-20 13:15:20' })]);
    expect(result.records[0].climb.date).toBe('2026-11-20');
    expect(preview([row({ date: '2026-11-20 99:00:00' })]).rejectedRows).toHaveLength(1);
  });

  it('maps failed tries to attempts, mirrors distinctly, and retains repeat/benchmark flags', () => {
    const failed = preview([row({ is_ascent: '0', tries: '2', is_benchmark: 'yes', is_repeat: '1' })]);
    const mirrored = preview([row({ is_mirror: 'true' })]);
    const noComment = preview([row({ comment: '' })]);
    expect(failed.records[0].climb.style).toBe('attempt');
    expect(failed.records[0].climb.kilter).toMatchObject({ isAscent: false, isBenchmark: true, isRepeat: true });
    expect(failed.records[0].sourceKey).not.toBe(mirrored.records[0].sourceKey);
    expect(noComment.records[0].climb.notes).toBeUndefined();
  });

  it('deduplicates exact duplicate rows and differentiates distinct same-climb log entries', () => {
    const identical = row({});
    const twoEntries = preview([identical, identical, row({ is_ascent: 'false', tries: '1' })]);
    expect(twoEntries.rowsRead).toBe(3);
    expect(twoEntries.validRows).toBe(2);
    expect(twoEntries.duplicateRows).toBe(1);
    expect(twoEntries.records[0].sourceKey).not.toBe(twoEntries.records[1].sourceKey);
    expect(twoEntries.records.map((record) => record.climb.style)).toEqual(['redpoint', 'attempt']);
    expect(twoEntries.records.map((record) => record.climb.attempts)).toEqual([3, 1]);
  });

  it('keeps identity stable when non-identity metadata changes and classifies an update', () => {
    const original = preview([row({})]);
    const moreComplete = preview([row({ comment: 'Added later', is_benchmark: 'true', tries_total: '5' })], [
      { ...original.records[0].climb, id: 'existing', createdAt: '', updatedAt: '' },
    ]);
    expect(moreComplete.records[0].sourceKey).toBe(original.records[0].sourceKey);
    expect(moreComplete.newRecords).toBe(0);
    expect(moreComplete.updates).toBe(1);
  });

  it('sends successful imported climbs to the existing grade pyramid, not failed attempts', () => {
    const imported = preview([row({}), row({ climb_name: 'Red V3', displayed_grade: '6A', is_ascent: 'false' })]);
    const pyramid = gradePyramid(imported.records.map((record) => record.climb), 'boulder', '2026-01-01');
    expect(pyramid).toContainEqual({ grade: '6B+', sends: 1, attempts: 0 });
    expect(pyramid).toContainEqual({ grade: '6A', sends: 0, attempts: 1 });
  });
});
