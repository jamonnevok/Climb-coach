import { planTemplates } from '../config';
import { defaultVenueEquipment } from '../data/defaults';
import type { ExerciseDef, PlannedItem, VenueEquipment, VenueType } from '../data/schema';

const CLIMBING_CATEGORIES = new Set(['climbing', 'power', 'endurance', 'technique']);
const GENERIC_CATEGORIES = new Set(['warmup', 'cooldown', 'prehab', 'antagonist']);

export function exerciseSupportsVenue(
  exercise: ExerciseDef,
  venue: VenueType,
  availableEquipment: VenueEquipment[] = defaultVenueEquipment(venue),
): boolean {
  if (venue === 'any') return true;
  const equipment = exercise.equipment.map((item) => item.toLowerCase());
  if (GENERIC_CATEGORIES.has(exercise.category) && equipment.length === 0) return true;
  const available = new Set<string>(availableEquipment);
  if (CLIMBING_CATEGORIES.has(exercise.category)) {
    if (venue === 'outdoor') return exercise.category === 'climbing' && (available.has('rope') || equipment.includes('outdoor'));
    return equipment.some((item) => available.has(item));
  }
  if (venue === 'outdoor') return false;
  if (!equipment.length) return true;
  return equipment.every((item) => available.has(item));
}

export function venueExerciseScore(
  exercise: ExerciseDef,
  venue: VenueType,
  availableEquipment: VenueEquipment[] = defaultVenueEquipment(venue),
): number {
  if (!exerciseSupportsVenue(exercise, venue, availableEquipment)) return 0;
  if (venue === 'any') return 1;
  const byVenue: Record<Exclude<VenueType, 'any'>, Partial<Record<ExerciseDef['category'], number>>> = {
    kilter: { power: 12, endurance: 8, technique: 10, climbing: 8, warmup: 1, cooldown: 1 },
    climbing_gym: { technique: 12, climbing: 12, endurance: 10, power: 7, warmup: 1, cooldown: 1 },
    strength_gym: { finger: 12, pull: 10, core: 8, antagonist: 6, prehab: 4, test: 6, warmup: 1, cooldown: 1 },
    home_hangboard: { finger: 10, pull: 6, core: 6, antagonist: 5, prehab: 4, test: 5, warmup: 1, cooldown: 1 },
    outdoor: { climbing: 12, warmup: 1, cooldown: 1 },
  };
  const score = byVenue[venue][exercise.category] ?? 2;
  return venue === 'strength_gym' && exercise.id === 'max_hang_20_hc' ? score + 8 : score;
}

function roleGroup(item: PlannedItem): 'main' | 'accessory' | null {
  if (item.role === 'main') return 'main';
  if (item.role === 'accessory' || item.role === 'prehab') return 'accessory';
  return null;
}

function itemPriority(item: PlannedItem): number {
  return item.priority ?? (item.role === 'main' ? 2 : 3);
}

/** Keeps higher-priority work first; recovery items can be protected during injury adaptation. */
export function capSessionItems(
  items: PlannedItem[],
  protectedItemIds: ReadonlySet<string> = new Set(),
  caps: { main: number; accessory: number } = planTemplates.sessionCaps,
): PlannedItem[] {
  const kept = new Set(items.map((item) => item.id));
  const count = (group: 'main' | 'accessory') =>
    items.filter((item) => kept.has(item.id) && roleGroup(item) === group).length;
  const removeLowestPriority = (group?: 'main' | 'accessory') => {
    const candidate = items
      .map((item, index) => ({ item, index }))
      .filter(({ item }) =>
        kept.has(item.id) &&
        roleGroup(item) !== null &&
        (!group || roleGroup(item) === group) &&
        !protectedItemIds.has(item.id),
      )
      .sort((a, b) => itemPriority(b.item) - itemPriority(a.item) || b.index - a.index)[0];
    if (!candidate) return false;
    kept.delete(candidate.item.id);
    return true;
  };

  while (count('main') > caps.main && removeLowestPriority('main')) {}
  while (count('accessory') > caps.accessory && removeLowestPriority('accessory')) {}
  while (count('main') + count('accessory') > caps.main + caps.accessory && removeLowestPriority()) {}
  return items.filter((item) => kept.has(item.id));
}
