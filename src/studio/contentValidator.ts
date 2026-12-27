/**
 * TSBE Phase A3 — `tsbe-content` Protocol Validator (TypeScript mirror).
 *
 * Validates the real Stories of Empires story packs (`data/stories/alexander.json`,
 * `napoleon.json`, `muhammad_ali.json` — 32 + 33 + 29 = 94 sourced events,
 * 53 alt-history endings + 3 canon endings = 56 endings) with the exact same
 * schema & cross-reference rules as `_engine/TSBE/core-rust/crates/tsbe-content/src/lib.rs`.
 */

export const VALID_STAT_KEYS = ['smart', 'looks', 'happiness', 'sadness', 'fitness'] as const;
export type StatKey = (typeof VALID_STAT_KEYS)[number];

export interface StoryEventOption {
  id: string;
  label: string;
  outcome?: string;
  effects?: Array<{ resource: string; amount: number }>;
  stats?: Partial<Record<StatKey, number>>;
  ending?: string;
}

export interface StoryEventRecord {
  id: string;
  year: number;
  season: number;
  place: { name: string; lat: number; lng: number };
  title: string;
  summary: string;
  why?: string;
  verified?: boolean;
  options?: StoryEventOption[];
}

export interface StoryEndingRecord {
  id: string;
  type: string;
  title: string;
  text: string;
  eventId: string;
  requires?: {
    stats?: Array<{ key: string; min: number }>;
    flags?: string[];
  };
}

export interface StoryPackRecord {
  codename: string;
  character: unknown;
  span: unknown;
  fateNodes?: string[];
  sources?: unknown[];
  events: StoryEventRecord[];
  endings: StoryEndingRecord[];
  canonEnding: StoryEndingRecord;
}

export interface ContentValidationIssue {
  story: string;
  path: string;
  message: string;
}

export interface ContentValidationReport {
  ok: boolean;
  storiesChecked: number;
  totalEvents: number;
  totalEndings: number;
  totalFateNodes: number;
  perStory: Array<{ codename: string; events: number; endings: number; fateNodes: number }>;
  issues: ContentValidationIssue[];
}

export function validateStoryPack(pack: StoryPackRecord): ContentValidationIssue[] {
  const issues: ContentValidationIssue[] = [];
  const story = pack.codename || '(unnamed)';

  if (!Array.isArray(pack.events) || pack.events.length === 0) {
    issues.push({ story, path: 'events', message: 'story must define at least one event' });
    return issues;
  }

  const eventIds = new Set<string>();
  let prevYear: number | null = null;

  for (let i = 0; i < pack.events.length; i++) {
    const ev = pack.events[i];
    if (!ev.id || !ev.id.trim()) {
      issues.push({ story, path: `events[${i}].id`, message: 'event id must not be empty' });
    } else if (eventIds.has(ev.id)) {
      issues.push({ story, path: `events[${i}].id`, message: `duplicate event id "${ev.id}"` });
    } else {
      eventIds.add(ev.id);
    }

    if (typeof ev.season !== 'number' || ev.season < 0 || ev.season > 3) {
      issues.push({ story, path: `events[${ev.id}].season`, message: `invalid season ${ev.season}` });
    }
    if (
      !ev.place ||
      typeof ev.place.lat !== 'number' ||
      typeof ev.place.lng !== 'number' ||
      ev.place.lat < -90 ||
      ev.place.lat > 90 ||
      ev.place.lng < -180 ||
      ev.place.lng > 180
    ) {
      issues.push({ story, path: `events[${ev.id}].place`, message: 'invalid lat/lng coordinates' });
    }
    if (!ev.title?.trim() || !ev.summary?.trim()) {
      issues.push({ story, path: `events[${ev.id}]`, message: 'title and summary are mandatory' });
    }
    if (prevYear !== null && ev.year < prevYear) {
      issues.push({
        story,
        path: `events[${ev.id}].year`,
        message: `chronology regression: ${ev.year} < ${prevYear}`,
      });
    }
    prevYear = ev.year;

    for (const opt of ev.options ?? []) {
      if (opt.stats) {
        for (const k of Object.keys(opt.stats)) {
          if (!(VALID_STAT_KEYS as readonly string[]).includes(k)) {
            issues.push({
              story,
              path: `events[${ev.id}].options[${opt.id}].stats`,
              message: `unknown stat key "${k}"`,
            });
          }
        }
      }
    }
  }

  // Cross-reference fate nodes
  for (const fnId of pack.fateNodes ?? []) {
    if (!eventIds.has(fnId)) {
      issues.push({
        story,
        path: `fateNodes[${fnId}]`,
        message: `fateNode "${fnId}" references missing event`,
      });
    }
  }

  // Cross-reference endings + stat requirements
  const endingIds = new Set<string>();
  for (const end of pack.endings ?? []) {
    if (endingIds.has(end.id)) {
      issues.push({ story, path: `endings[${end.id}]`, message: `duplicate ending id "${end.id}"` });
    } else {
      endingIds.add(end.id);
    }
    if (!eventIds.has(end.eventId)) {
      issues.push({
        story,
        path: `endings[${end.id}].eventId`,
        message: `ending "${end.id}" references missing event "${end.eventId}"`,
      });
    }
    for (const req of end.requires?.stats ?? []) {
      if (!(VALID_STAT_KEYS as readonly string[]).includes(req.key)) {
        issues.push({
          story,
          path: `endings[${end.id}].requires.stats`,
          message: `unknown required stat "${req.key}"`,
        });
      }
    }
  }

  // Cross-reference event option -> ending links
  for (const ev of pack.events) {
    for (const opt of ev.options ?? []) {
      if (opt.ending && !endingIds.has(opt.ending) && opt.ending !== pack.canonEnding?.id) {
        issues.push({
          story,
          path: `events[${ev.id}].options[${opt.id}].ending`,
          message: `option references missing ending "${opt.ending}"`,
        });
      }
    }
  }

  // Cross-reference canonEnding
  if (!pack.canonEnding || !eventIds.has(pack.canonEnding.eventId)) {
    issues.push({
      story,
      path: 'canonEnding.eventId',
      message: `canonEnding references missing event "${pack.canonEnding?.eventId ?? ''}"`,
    });
  }

  return issues;
}

export function validateStoryCollection(packs: StoryPackRecord[]): ContentValidationReport {
  const issues: ContentValidationIssue[] = [];
  const perStory: ContentValidationReport['perStory'] = [];
  let totalEvents = 0;
  let totalEndings = 0;
  let totalFateNodes = 0;

  for (const p of packs) {
    const storyIssues = validateStoryPack(p);
    issues.push(...storyIssues);
    const evCount = p.events.length;
    const endCount = (p.endings?.length ?? 0) + (p.canonEnding ? 1 : 0);
    const fateCount = p.fateNodes?.length ?? 0;
    totalEvents += evCount;
    totalEndings += endCount;
    totalFateNodes += fateCount;
    perStory.push({ codename: p.codename, events: evCount, endings: endCount, fateNodes: fateCount });
  }

  return {
    ok: issues.length === 0,
    storiesChecked: packs.length,
    totalEvents,
    totalEndings,
    totalFateNodes,
    perStory,
    issues,
  };
}
