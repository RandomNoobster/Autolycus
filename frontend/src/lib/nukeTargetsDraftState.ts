import {
  classifyInactiveColumnValue,
  parseNumericValue,
} from '@/lib/raidFilterParsing';

export type NukeTargetsDraftFilters = {
  allianceMode: 'include' | 'exclude';
  alliance: string[];
  allianceExclude: string[];
  beige: 'all' | 'only' | 'hide';
  /** 'all' or the most defensive wars a target may have ('0'-'2'). */
  maxWars: string;
  inactiveMode: 'none' | 'preset' | 'custom';
  inactivePreset: string;
  inactiveCustom: string;
  minMaxInfra: string;
  minAvgInfra: string;
  hideVds: boolean;
  hideIronDome: boolean;
  scoreMode: 'yours' | 'custom';
  yourScore: string;
  minScore: string;
  maxScore: string;
};

export const DEFAULT_NUKE_TARGETS_DRAFT = (
  scoreDefaults: { scoreMode: NukeTargetsDraftFilters['scoreMode']; yourScore: string }
): NukeTargetsDraftFilters => ({
  allianceMode: 'include',
  alliance: [],
  allianceExclude: [],
  beige: 'hide',
  maxWars: '2',
  inactiveMode: 'none',
  inactivePreset: '3',
  inactiveCustom: '',
  minMaxInfra: '',
  minAvgInfra: '',
  hideVds: false,
  hideIronDome: false,
  scoreMode: scoreDefaults.scoreMode,
  yourScore: scoreDefaults.yourScore,
  minScore: '',
  maxScore: '',
});

/** The query keys the filters own ('sortMode' only to drop it from old links). */
export const NUKE_TARGETS_FILTER_URL_KEYS = [
  'alliance',
  'allianceExclude',
  'allianceMode',
  'beige',
  'maxWars',
  'inactiveMinDays',
  'minMaxInfra',
  'minAvgInfra',
  'hideVds',
  'hideIronDome',
  'minScore',
  'maxScore',
  'scoreMode',
  'yourScore',
  'sortMode',
] as const;

const MAX_WARS_VALUES = new Set(['all', '0', '1', '2']);

function parseAlliances(sp: URLSearchParams, key: 'alliance' | 'allianceExclude'): string[] {
  return [...new Set(sp.getAll(key).map((s) => s.trim()).filter(Boolean))];
}

function parseBooleanParam(sp: URLSearchParams, key: string): boolean | undefined {
  const val = sp.get(key);
  if (val === null) return undefined;
  return val === 'true' || val === '1';
}

function defaultScoreMode(nationId: string | undefined): NukeTargetsDraftFilters['scoreMode'] {
  return nationId ? 'yours' : 'custom';
}

export function buildNukeTargetsDraftFromSearchParams(
  sp: URLSearchParams,
  nationId: string | undefined
): NukeTargetsDraftFilters {
  const scoreModeRaw = sp.get('scoreMode');
  const base = DEFAULT_NUKE_TARGETS_DRAFT({
    scoreMode:
      scoreModeRaw === 'yours' || scoreModeRaw === 'custom' ? scoreModeRaw : defaultScoreMode(nationId),
    yourScore: sp.get('yourScore') || '',
  });

  const beigeRaw = sp.get('beige');
  const beige: NukeTargetsDraftFilters['beige'] =
    beigeRaw === 'true' || beigeRaw === '1'
      ? 'only'
      : beigeRaw === 'false' || beigeRaw === '0'
        ? 'hide'
        : beigeRaw === 'all'
          ? 'all'
          : base.beige;

  const maxWarsRaw = sp.get('maxWars');
  // Missing -> page default (2). "3" (every slot) means any number of wars.
  const maxWars =
    maxWarsRaw === '3' ? 'all' : maxWarsRaw && MAX_WARS_VALUES.has(maxWarsRaw) ? maxWarsRaw : base.maxWars;

  const inactive = classifyInactiveColumnValue(sp.get('inactiveMinDays'));

  return {
    ...base,
    allianceMode: sp.get('allianceMode') === 'exclude' ? 'exclude' : 'include',
    alliance: parseAlliances(sp, 'alliance'),
    allianceExclude: parseAlliances(sp, 'allianceExclude'),
    beige,
    maxWars,
    minMaxInfra: sp.get('minMaxInfra') || '',
    minAvgInfra: sp.get('minAvgInfra') || '',
    hideVds: parseBooleanParam(sp, 'hideVds') ?? false,
    hideIronDome: parseBooleanParam(sp, 'hideIronDome') ?? false,
    minScore: sp.get('minScore') || '',
    maxScore: sp.get('maxScore') || '',
    inactiveMode: inactive.inactiveMode,
    inactivePreset: inactive.inactivePreset,
    inactiveCustom: inactive.inactiveCustom,
  };
}

export function effectiveInactiveMinString(d: NukeTargetsDraftFilters): string | undefined {
  if (d.inactiveMode === 'none') return undefined;
  if (d.inactiveMode === 'custom') {
    const n = parseNumericValue(d.inactiveCustom);
    return n > 0 ? String(n) : undefined;
  }
  return d.inactivePreset;
}

/** Replace the filter keys in `next` with the URL form of `draft`. */
export function writeNukeTargetsDraftToSearchParams(
  next: URLSearchParams,
  draft: NukeTargetsDraftFilters
): void {
  NUKE_TARGETS_FILTER_URL_KEYS.forEach((k) => next.delete(k));

  if (draft.allianceMode === 'exclude') {
    next.set('allianceMode', 'exclude');
    draft.allianceExclude.forEach((a) => {
      if (a.trim()) next.append('allianceExclude', a.trim());
    });
  } else {
    draft.alliance.forEach((a) => {
      if (a.trim()) next.append('alliance', a.trim());
    });
  }

  if (draft.beige === 'only') next.set('beige', 'true');
  else if (draft.beige === 'hide') next.set('beige', 'false');
  else next.set('beige', 'all');

  next.set('maxWars', draft.maxWars);

  const inactive = effectiveInactiveMinString(draft);
  if (inactive) next.set('inactiveMinDays', inactive);

  if (draft.minMaxInfra) next.set('minMaxInfra', draft.minMaxInfra);
  if (draft.minAvgInfra) next.set('minAvgInfra', draft.minAvgInfra);
  if (draft.hideVds) next.set('hideVds', 'true');
  if (draft.hideIronDome) next.set('hideIronDome', 'true');

  next.set('scoreMode', draft.scoreMode);
  if (draft.scoreMode === 'yours') {
    if (draft.yourScore) next.set('yourScore', draft.yourScore);
  } else {
    if (draft.minScore) next.set('minScore', draft.minScore);
    if (draft.maxScore) next.set('maxScore', draft.maxScore);
  }
}

export const NUKE_TARGETS_FILTER_STORAGE_KEY = 'autolycus-nuke-targets-filters-v1';

export function serializeNukeTargetsFilters(draft: NukeTargetsDraftFilters): string {
  return JSON.stringify({ v: 1, draft });
}

function stringList(value: unknown): string[] | undefined {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : undefined;
}

/** The stored filters, with anything malformed (or from an older shape) replaced by defaults. */
export function parseNukeTargetsFiltersStorage(
  raw: string | null,
  nationId?: string
): NukeTargetsDraftFilters | null {
  if (!raw) return null;
  let stored: Record<string, unknown>;
  try {
    const parsed = JSON.parse(raw) as { draft?: unknown };
    if (!parsed?.draft || typeof parsed.draft !== 'object') return null;
    stored = parsed.draft as Record<string, unknown>;
  } catch {
    return null;
  }
  const out = DEFAULT_NUKE_TARGETS_DRAFT({ scoreMode: defaultScoreMode(nationId), yourScore: '' });
  const text = (key: keyof NukeTargetsDraftFilters) =>
    typeof stored[key] === 'string' ? (stored[key] as string) : undefined;
  const flag = (key: keyof NukeTargetsDraftFilters) =>
    typeof stored[key] === 'boolean' ? (stored[key] as boolean) : undefined;
  const oneOf = <T extends string>(key: keyof NukeTargetsDraftFilters, values: readonly T[]) => {
    const v = stored[key];
    return typeof v === 'string' && (values as readonly string[]).includes(v) ? (v as T) : undefined;
  };
  const maxWars = text('maxWars');
  return {
    allianceMode: oneOf('allianceMode', ['include', 'exclude'] as const) ?? out.allianceMode,
    alliance: stringList(stored.alliance) ?? out.alliance,
    allianceExclude: stringList(stored.allianceExclude) ?? out.allianceExclude,
    beige: oneOf('beige', ['all', 'only', 'hide'] as const) ?? out.beige,
    maxWars: maxWars && MAX_WARS_VALUES.has(maxWars) ? maxWars : out.maxWars,
    inactiveMode: oneOf('inactiveMode', ['none', 'preset', 'custom'] as const) ?? out.inactiveMode,
    inactivePreset: text('inactivePreset') ?? out.inactivePreset,
    inactiveCustom: text('inactiveCustom') ?? out.inactiveCustom,
    minMaxInfra: text('minMaxInfra') ?? out.minMaxInfra,
    minAvgInfra: text('minAvgInfra') ?? out.minAvgInfra,
    hideVds: flag('hideVds') ?? out.hideVds,
    hideIronDome: flag('hideIronDome') ?? out.hideIronDome,
    scoreMode: oneOf('scoreMode', ['yours', 'custom'] as const) ?? out.scoreMode,
    yourScore: text('yourScore') ?? out.yourScore,
    minScore: text('minScore') ?? out.minScore,
    maxScore: text('maxScore') ?? out.maxScore,
  };
}

function hasNukeDraftParams(sp: URLSearchParams): boolean {
  return NUKE_TARGETS_FILTER_URL_KEYS.some((key) =>
    key === 'alliance' || key === 'allianceExclude'
      ? sp.getAll(key).some(Boolean)
      : key !== 'sortMode' && sp.get(key) !== null
  );
}

/** The filters the page starts with: the URL when it has filter params, else storage. */
export function loadInitialNukeTargetsDraft(
  sp: URLSearchParams,
  nationId: string | undefined
): NukeTargetsDraftFilters {
  if (!hasNukeDraftParams(sp)) {
    try {
      const stored = parseNukeTargetsFiltersStorage(
        localStorage.getItem(NUKE_TARGETS_FILTER_STORAGE_KEY),
        nationId
      );
      if (stored) return stored;
    } catch (error) {
      console.warn('Failed to restore nuke targets filters', error);
    }
  }
  return buildNukeTargetsDraftFromSearchParams(sp, nationId);
}
