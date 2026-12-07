import { planTemplates } from '../config';
import type { PlannedItem, VenueType } from '../data/schema';
import type { Library } from './library';

export function estimatedItemSeconds(item: PlannedItem, lib: Library, venue: VenueType = 'any'): number {
  const timer = item.timer;
  const timerSeconds = timer.totalS !== undefined ? timer.totalS : (
    timer.sets * timer.reps * timer.workS +
    timer.sets * Math.max(0, timer.reps - 1) * timer.restS +
    Math.max(0, timer.sets - 1) * timer.setRestS
  );
  const category = lib.get(item.exerciseId)?.category;
  const preparation = category && (item.role === 'main' || item.role === 'accessory')
    ? planTemplates.venueExercisePreparationSeconds[venue]?.[category] ?? 0
    : 0;
  const transition = preparation > 0 ? planTemplates.venueExerciseTransitionSeconds[venue] ?? 0 : 0;
  return timerSeconds + preparation + transition;
}

export function estimatedSessionDurationMin(items: PlannedItem[], lib: Library, venue: VenueType = 'any'): number {
  return Math.max(1, Math.ceil(items.reduce((total, item) => total + estimatedItemSeconds(item, lib, venue), 0) / 60));
}
