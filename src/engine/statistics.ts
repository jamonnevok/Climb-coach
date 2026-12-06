import type { ClimbLog } from '../data/schema';
import { fontIndex, sportIndex } from '../lib/grades';

export function gradePyramid(climbs: Pick<ClimbLog, 'discipline' | 'date' | 'grade' | 'style'>[], discipline: ClimbLog['discipline'], from: string) {
  const index = discipline === 'route' ? sportIndex : fontIndex;
  const counts = new Map<string, { sends: number; attempts: number }>();
  for (const climb of climbs.filter((item) => item.discipline === discipline && item.date >= from)) {
    const count = counts.get(climb.grade) ?? { sends: 0, attempts: 0 };
    if (climb.style === 'attempt') count.attempts++;
    else count.sends++;
    counts.set(climb.grade, count);
  }
  return [...counts.entries()].map(([grade, value]) => ({ grade, ...value })).sort((a, b) => index(b.grade) - index(a.grade));
}
