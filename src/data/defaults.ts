import { nowISO, todayISO, type ISODate } from '../lib/dates';
import { newId } from '../lib/ids';
import {
  SCHEMA_VERSION,
  STORE_NAMES,
  type ProfileEntry,
  type Settings,
  type Snapshot,
  type StoreMap,
  type VenueEquipment,
  type VenueType,
} from './schema';

export const SETTINGS_ID = 'settings';

export function defaultVenueEquipment(venue: VenueType): VenueEquipment[] {
  switch (venue) {
    case 'kilter':
      return ['kilter', 'hangboard'];
    case 'climbing_gym':
      return ['wall', 'climbing_wall', 'rope'];
    case 'strength_gym':
      return ['hangboard', 'weights', 'no_hang_device', 'loading_pin', 'pullup_bar', 'pulley', 'tindeq', 'band'];
    case 'home_hangboard':
      return ['hangboard', 'pullup_bar', 'band'];
    case 'outdoor':
      return ['rope'];
    case 'any':
      return [];
  }
}

export function defaultSettings(now: Date = new Date()): Settings {
  const ts = nowISO(now);
  return {
    id: SETTINGS_ID,
    createdAt: ts,
    updatedAt: ts,
    sessionsPerWeek: 3,
    performanceBlockWeeks: 3,
    weekdaySessionMin: 90,
    weekendSessionMin: 180,
    preferredDays: [1, 3, 5], // Tue, Thu, Sat
    trainingDayVenues: [],
    unavailableWeekdays: [],
    theme: 'dark',
    accent: '#22d3ee',
    mode: 'normal',
    modeChangedAt: null,
    newbornSuggestFrom: null,
    returnRampStartedAt: null,
    sleepBaselineH: null,
    reminders: { morningCheckin: null, sessionReminder: null, weeklyReview: '19:00' },
    coldStart: null,
    onboardingDone: false,
    tindeq: { deviceId: null, deviceName: null },
    sync: { gistId: null, lastSyncAt: null, autoSync: true },
    backup: { lastAutoBackupAt: null },
  };
}

/**
 * Initial profile pre-filled from the owner's brief. Everything is editable in
 * Settings > Profile; each edit creates a new dated entry (history preserved).
 */
export function initialProfile(date: ISODate = todayISO(), now: Date = new Date()): ProfileEntry {
  const ts = nowISO(now);
  return {
    id: newId(),
    createdAt: ts,
    updatedAt: ts,
    date,
    sex: 'other',
    birthYear: 2000,
    heightCm: 170,
    bodyMassKg: 70,
    gradeSportRedpoint: 'unknown',
    gradeSportOnsight: 'unknown',
    gradeBoulderOutdoor: 'unknown',
    gradeBoulderBoard: 'unknown',
    boardName: 'Board',
    yearsStructuredTraining: 0,
    goal: {
      discipline: 'boulder',
      style: 'onsight',
      grade: 'unknown',
      horizonMonthsMin: 3,
      horizonMonthsMax: 6,
      targetDate: null,
    },
    strengths: [],
    suspectedWeaknesses: [],
    preferredTerrain: [],
    preferredHolds: [],
    injuryHistory: '',
    notes: '',
  };
}

export function emptyStores(): Snapshot['stores'] {
  const stores = {} as { [K in keyof StoreMap]: StoreMap[K][] };
  for (const name of STORE_NAMES) (stores as Record<string, unknown[]>)[name] = [];
  return stores;
}

export function emptySnapshot(deviceId: string, now: Date = new Date()): Snapshot {
  return {
    app: 'climb-coach',
    schemaVersion: SCHEMA_VERSION,
    exportedAt: nowISO(now),
    deviceId,
    stores: emptyStores(),
  };
}
