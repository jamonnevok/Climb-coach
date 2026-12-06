import type { ClimbLog } from '../data/schema';
import { isValidISODate, todayISO, type ISODate } from '../lib/dates';
import { FONT_GRADES, fontIndex } from '../lib/grades';

/** BoardLib 0.16 logbook CSV fields: board, angle, climb_name, date, logged_grade,
 * displayed_grade, is_benchmark, tries, is_mirror, sessions_count, tries_total, is_repeat,
 * is_ascent, comment.
 */
const REQUIRED_HEADERS = [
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
] as const;

export type KilterClimbDraft = Omit<ClimbLog, 'id' | 'createdAt' | 'updatedAt' | 'deleted' | 'sessionLogId'> & {
  kilter: NonNullable<ClimbLog['kilter']>;
};

export interface KilterImportRecord {
  sourceKey: string;
  climb: KilterClimbDraft;
}

export interface KilterRejectedRow {
  line: number;
  reason: string;
}

export interface KilterImportPreview {
  rowsRead: number;
  validRows: number;
  newRecords: number;
  existingDuplicates: number;
  updates: number;
  duplicateRows: number;
  rejectedRows: KilterRejectedRow[];
  records: KilterImportRecord[];
}

interface CsvRow {
  cells: string[];
  line: number;
  syntaxError?: string;
}

function readCsv(text: string): CsvRow[] {
  const rows: CsvRow[] = [];
  let cells: string[] = [];
  let value = '';
  let line = 1;
  let rowLine = 1;
  let inQuotes = false;
  let afterQuote = false;
  let syntaxError: string | undefined;

  const endCell = () => {
    cells.push(value.trim());
    value = '';
    afterQuote = false;
  };
  const endRow = () => {
    endCell();
    if (cells.some((cell) => cell !== '') || syntaxError) rows.push({ cells, line: rowLine, syntaxError });
    cells = [];
    syntaxError = undefined;
    rowLine = line + 1;
  };

  const source = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (inQuotes) {
      if (ch === '"') {
        if (source[i + 1] === '"') {
          value += '"';
          i++;
        } else {
          inQuotes = false;
          afterQuote = true;
        }
      } else {
        value += ch;
        if (ch === '\n') line++;
      }
      continue;
    }

    if (afterQuote) {
      if (ch === ',') endCell();
      else if (ch === '\r' || ch === '\n') {
        if (ch === '\r' && source[i + 1] === '\n') i++;
        endRow();
        line++;
        rowLine = line;
      } else if (!/\s/.test(ch)) syntaxError ??= 'Unexpected character after a quoted CSV value.';
      continue;
    }

    if (ch === '"') {
      if (value.trim() === '') {
        value = '';
        inQuotes = true;
      } else {
        syntaxError ??= 'Unexpected quote in an unquoted CSV value.';
        value += ch;
      }
    } else if (ch === ',') endCell();
    else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && source[i + 1] === '\n') i++;
      endRow();
      line++;
      rowLine = line;
    } else value += ch;
  }
  if (inQuotes) throw new Error(`Unclosed quoted CSV value starting on line ${rowLine}.`);
  if (cells.length || value || syntaxError) endRow();
  return rows;
}

function normalizeText(value: string) {
  return value.trim().replace(/\s+/g, ' ');
}

function identityText(value: string) {
  return normalizeText(value).toLowerCase();
}

function parseBoolean(value: string, field: string): boolean {
  switch (value.trim().toLowerCase()) {
    case 'true':
    case '1':
    case 'yes':
    case 'y':
    case 't':
      return true;
    case 'false':
    case '0':
    case 'no':
    case 'n':
    case 'f':
      return false;
    default:
      throw new Error(`${field} must be a boolean (true/false, 1/0, or yes/no).`);
  }
}

function parseNullableBoolean(value: string, field: string): boolean | null {
  return value.trim() === '' ? null : parseBoolean(value, field);
}

function parseDate(value: string): ISODate {
  const match = /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}):(\d{2}):(\d{2}))?$/.exec(value.trim());
  if (!match || !isValidISODate(match[1])) throw new Error('Date must be a valid YYYY-MM-DD date or BoardLib local timestamp.');
  if (match[2] !== undefined && (+match[2] > 23 || +match[3] > 59 || +match[4] > 59)) {
    throw new Error('BoardLib timestamp has an invalid time.');
  }
  return match[1];
}

function normalizeGrade(value: string): string | null {
  const directIndex = fontIndex(value);
  if (directIndex >= 0) return FONT_GRADES[directIndex];

  // BoardLib's default "boulder" label is a Font/Hueco pair, e.g. 6A+/V3.
  const paired = /^([^/]+)\/(V\d+\+?)$/i.exec(value.trim());
  if (!paired) return null;
  const fontGrade = paired[1].trim();
  const fontGradeIndex = fontIndex(fontGrade);
  return fontGradeIndex >= 0 ? FONT_GRADES[fontGradeIndex] : null;
}

function parseCount(value: string, field: string, required: boolean): number | undefined {
  if (!value.trim() && !required) return undefined;
  if (!/^\d+$/.test(value.trim())) throw new Error(`${field} must be a non-negative whole number.`);
  const count = Number(value);
  if (!Number.isSafeInteger(count) || (required && count < 1)) {
    throw new Error(`${field} must be a ${required ? 'positive' : 'non-negative'} whole number.`);
  }
  return count;
}

function parseAngle(value: string): number {
  if (!/^\d+(?:\.\d+)?$/.test(value.trim())) throw new Error('Angle must be a number from 0 to 90 degrees.');
  const angle = Number(value);
  if (!Number.isFinite(angle) || angle < 0 || angle > 90) throw new Error('Angle must be from 0 to 90 degrees.');
  return angle;
}

function categoricalAngle(degrees: number): ClimbLog['angle'] {
  if (degrees === 0) return 'vertical';
  if (degrees <= 10) return 'slight_overhang';
  if (degrees <= 30) return 'overhang';
  if (degrees <= 50) return 'steep';
  return 'roof';
}

function makeRecord(
  cells: string[],
  columns: Map<string, number>,
  today: ISODate,
  occurrence: number,
): KilterImportRecord {
  const value = (header: (typeof REQUIRED_HEADERS)[number]) => cells[columns.get(header)!] ?? '';
  const board = normalizeText(value('board'));
  const name = normalizeText(value('climb_name'));
  const rawDate = value('date').trim();
  if (!board) throw new Error('Board is required.');
  if (!name) throw new Error('Climb name is required.');
  const date = parseDate(rawDate);
  if (date > today) throw new Error('Future-dated climbs cannot be imported.');

  const boardAngleDeg = parseAngle(value('angle'));
  const displayedGrade = normalizeText(value('displayed_grade'));
  const loggedGrade = normalizeText(value('logged_grade'));
  const selectedGrade = displayedGrade || loggedGrade;
  const grade = normalizeGrade(selectedGrade);
  if (!grade) throw new Error(`Unknown bouldering grade "${selectedGrade}".`);
  const tries = parseCount(value('tries'), 'Tries', true)!;
  const isBenchmark = parseNullableBoolean(value('is_benchmark'), 'Benchmark flag');
  const isMirror = parseNullableBoolean(value('is_mirror'), 'Mirror flag');
  const isRepeat = parseBoolean(value('is_repeat'), 'Repeat flag');
  const isAscent = parseBoolean(value('is_ascent'), 'Ascent flag');
  const sessionsCount = parseCount(value('sessions_count'), 'Sessions count', false);
  const triesTotal = parseCount(value('tries_total'), 'Total tries', false);
  const comment = normalizeText(value('comment')) || undefined;

  // The export has no Kilter ID. Core route/date/board identity plus a stable
  // occurrence slot distinguishes multiple entries; mutable metadata is excluded.
  const baseIdentity = [
    identityText(board),
    String(boardAngleDeg),
    date,
    identityText(name),
    isMirror === true ? 'mirror' : isMirror === false ? 'standard' : 'unknown-mirror-status',
  ];
  const sourceKey = `kilter:v1:${JSON.stringify([...baseIdentity, occurrence])}`;
  const climb: KilterClimbDraft = {
    date,
    name,
    discipline: 'boulder',
    grade,
    style: isAscent ? (tries === 1 && !isRepeat ? 'flash' : 'redpoint') : 'attempt',
    angle: categoricalAngle(boardAngleDeg),
    boardAngleDeg,
    setting: 'board',
    board,
    grips: [],
    attempts: tries,
    notes: comment,
    kilter: {
      sourceKey,
      loggedGrade: loggedGrade || undefined,
      displayedGrade: displayedGrade || undefined,
      isBenchmark,
      isMirror,
      isRepeat,
      isAscent,
      sessionsCount,
      triesTotal,
      comment,
    },
  };
  return { sourceKey, climb };
}

export function mergeKilterClimb(current: ClimbLog, incoming: KilterClimbDraft): ClimbLog {
  const oldMetadata = current.kilter;
  return {
    ...current,
    ...incoming,
    id: current.id,
    createdAt: current.createdAt,
    sessionLogId: current.sessionLogId,
    notes: incoming.notes ?? current.notes,
    kilter: {
      ...oldMetadata,
      ...incoming.kilter,
      loggedGrade: incoming.kilter.loggedGrade ?? oldMetadata?.loggedGrade,
      displayedGrade: incoming.kilter.displayedGrade ?? oldMetadata?.displayedGrade,
      sessionsCount: incoming.kilter.sessionsCount ?? oldMetadata?.sessionsCount,
      triesTotal: incoming.kilter.triesTotal ?? oldMetadata?.triesTotal,
      comment: incoming.kilter.comment ?? oldMetadata?.comment,
    },
    deleted: false,
  };
}

export function sameKilterClimb(a: ClimbLog, b: ClimbLog): boolean {
  const fields: (keyof ClimbLog)[] = [
    'date', 'name', 'discipline', 'grade', 'style', 'angle', 'boardAngleDeg', 'setting', 'board', 'rock', 'grips', 'attempts', 'notes', 'kilter',
  ];
  return fields.every((field) => JSON.stringify(a[field]) === JSON.stringify(b[field]));
}

export function previewKilterCsv(csv: string, existing: ClimbLog[] = [], today: ISODate = todayISO()): KilterImportPreview {
  const parsedRows = readCsv(csv);
  if (!parsedRows.length) throw new Error('Kilter CSV is empty.');
  const headerRow = parsedRows[0];
  if (headerRow.syntaxError) throw new Error(`Invalid CSV header on line ${headerRow.line}: ${headerRow.syntaxError}`);
  const headers = headerRow.cells.map((header) => header.trim().toLowerCase().replace(/\*/g, '_'));
  const missing = REQUIRED_HEADERS.filter((header) => !headers.includes(header));
  if (missing.length) throw new Error(`Kilter CSV is missing required headers: ${missing.join(', ')}.`);
  if (new Set(headers).size !== headers.length) throw new Error('Kilter CSV contains duplicate headers.');
  const columns = new Map(REQUIRED_HEADERS.map((header) => [header, headers.indexOf(header)]));

  const rejectedRows: KilterRejectedRow[] = [];
  const records: KilterImportRecord[] = [];
  const duplicateFingerprints = new Set<string>();
  const occurrences = new Map<string, number>();
  let rowsRead = 0;
  let duplicateRows = 0;

  for (const row of parsedRows.slice(1)) {
    if (row.cells.every((cell) => cell === '') && !row.syntaxError) continue;
    rowsRead++;
    if (row.syntaxError) {
      rejectedRows.push({ line: row.line, reason: row.syntaxError });
      continue;
    }
    if (row.cells.length !== headers.length) {
      rejectedRows.push({ line: row.line, reason: `Expected ${headers.length} columns but found ${row.cells.length}.` });
      continue;
    }

    try {
      const noOccurrence = makeRecord(row.cells, columns, today, 1);
      const fingerprint = JSON.stringify(noOccurrence.climb);
      if (duplicateFingerprints.has(fingerprint)) {
        duplicateRows++;
        continue;
      }
      duplicateFingerprints.add(fingerprint);
      const identity = noOccurrence.sourceKey.slice(0, noOccurrence.sourceKey.lastIndexOf(',1]'));
      const occurrence = (occurrences.get(identity) ?? 0) + 1;
      occurrences.set(identity, occurrence);
      records.push(makeRecord(row.cells, columns, today, occurrence));
    } catch (error) {
      rejectedRows.push({ line: row.line, reason: error instanceof Error ? error.message : String(error) });
    }
  }

  const existingByKey = new Map(existing.filter((climb) => climb.kilter).map((climb) => [climb.kilter!.sourceKey, climb]));
  let newRecords = 0;
  let existingDuplicates = 0;
  let updates = 0;
  for (const record of records) {
    const current = existingByKey.get(record.sourceKey);
    if (!current) newRecords++;
    else if (!current.deleted && sameKilterClimb(current, mergeKilterClimb(current, record.climb))) existingDuplicates++;
    else updates++;
  }

  return {
    rowsRead,
    validRows: records.length,
    newRecords,
    existingDuplicates,
    updates,
    duplicateRows,
    rejectedRows,
    records,
  };
}
