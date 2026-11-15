import {
  Alert,
  Badge,
  Box,
  Button,
  Container,
  Grid,
  Group,
  Loader,
  MultiSelect,
  Paper,
  SegmentedControl,
  Select,
  Skeleton,
  Stack,
  Switch,
  Text,
  Title,
} from '@mantine/core';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { IconDownload, IconInfoCircle, IconX } from '@tabler/icons-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MRT_ColumnOrderState, MRT_DensityState } from 'mantine-react-table';

import { isTransientApiError, toApiError } from '@/api/errors';
import { fetchNukeTargets } from '@/api/nukeTargets';
import { ErrorState, JumpToTableButton, NationIdField } from '@/components/common';
import { NukeTargetsTable } from '@/components/nukeTargets/NukeTargetsTable';
import {
  DebouncedNumberInput,
  PresetOrCustomFilterCard,
  ResetLink,
} from '@/components/raids/RaidsFilterControls';
import {
  useIsMobile,
  useLinkedNation,
  useLiveNationScore,
  useNationId,
  useNukeTargetsSearchParams,
  useTablePersistence,
} from '@/hooks';
import {
  DEFAULT_NUKE_TARGETS_DRAFT,
  effectiveInactiveMinString,
  loadInitialNukeTargetsDraft,
  NUKE_TARGETS_FILTER_STORAGE_KEY,
  serializeNukeTargetsFilters,
  writeNukeTargetsDraftToSearchParams,
  type NukeTargetsDraftFilters,
} from '@/lib/nukeTargetsDraftState';
import { NUKE_TARGET_FILTER_DOCS, NUKE_TARGETS_PAGE_GUIDE } from '@/lib/nukeTargetsColumnDocs';
import { parseNumericValue } from '@/lib/raidFilterParsing';
import { validScore } from '@/lib/raidsDraftState';
import { MIN_QUERY_SCORE, warRangeQueryBounds } from '@/lib/warRange';
import { normalizeNationId } from '@/utils/nationId';

function parseOptionalBoolParam(sp: URLSearchParams, key: string): boolean | null {
  const val = sp.get(key);
  if (val === null) return null;
  return val === 'true' || val === '1';
}

const INACTIVE_OPTIONS = [
  { value: '3', label: '3+ days' },
  { value: '5', label: '5+ days' },
  { value: '7', label: '7+ days' },
  { value: '14', label: '14+ days' },
  { value: '30', label: '30+ days' },
];

const NUKE_TARGETS_TABLE_DEFAULTS = {
  columnVisibility: {
    id: true,
    nationName: true,
    leaderName: true,
    allianceName: true,
    alliancePosition: true,
    numCities: true,
    score: true,
    simNukeNet: true,
    simMissileNet: true,
    nukeDamage: true,
    nukeDamageWithoutVds: false,
    nukeNet: true,
    missileDamage: false,
    missileDamageWithoutIronDome: false,
    nukeInfraLost: false,
    maxInfra: true,
    avgInfra: true,
    vds: true,
    ironDome: true,
    falloutShelter: false,
    defenderWarPolicy: false,
    daysInactive: true,
    defSlots: true,
    beigeTurns: true,
    simNukeShots: false,
    simMissileShots: false,
  },
  columnOrder: [
    'id',
    'nationName',
    'leaderName',
    'allianceName',
    'alliancePosition',
    'numCities',
    'score',
    'simNukeNet',
    'simMissileNet',
    'nukeDamage',
    'nukeNet',
    'maxInfra',
    'avgInfra',
    'vds',
    'ironDome',
    'daysInactive',
    'defSlots',
    'beigeTurns',
    'nukeDamageWithoutVds',
    'missileDamage',
    'missileDamageWithoutIronDome',
    'nukeInfraLost',
    'falloutShelter',
    'defenderWarPolicy',
    'simNukeShots',
    'simMissileShots',
    'mrt-row-spacer',
  ] as MRT_ColumnOrderState,
  density: 'xs' as MRT_DensityState,
};

export function NukeTargetsPage() {
  const [searchParams, setSearchParams] = useNukeTargetsSearchParams();
  const { nationId: savedNationIdRaw, setNationId } = useNationId();
  const savedNationId = normalizeNationId(savedNationIdRaw);
  const isNarrowNationCard = useIsMobile();

  const { data: linkedNationData } = useLinkedNation();
  const linkedNationId = linkedNationData?.linked
    ? normalizeNationId(String(linkedNationData.nation_id ?? ''))
    : undefined;
  const attackerNationIdParam = normalizeNationId(searchParams.get('attackerNationId'));

  // The URL wins, then the saved nation; the linked nation fills an empty page when it arrives.
  const [appliedNationId, setAppliedNationId] = useState<string | undefined>(
    () => attackerNationIdParam ?? savedNationId
  );
  const appliedNationIdNum = appliedNationId ? Number(appliedNationId) : NaN;
  const [nationInputError, setNationInputError] = useState<string | null>(null);
  /** The user typed in the Nation ID field: a late linked-nation answer must not replace it. */
  const nationIdTypedRef = useRef(false);

  useEffect(() => {
    if (attackerNationIdParam) {
      setAppliedNationId(attackerNationIdParam);
      return;
    }
    if (!appliedNationId && linkedNationId && !nationIdTypedRef.current) {
      setAppliedNationId(linkedNationId);
      if (!savedNationId) setNationId(linkedNationId);
    }
  }, [attackerNationIdParam, linkedNationId, appliedNationId, savedNationId, setNationId]);

  /**
   * null = omit override (API uses the nation's real Guiding Satellite project).
   * Setting a boolean (URL or user toggle) is what triggers a targets refetch.
   * War policies don't change missile/nuke damage dealt, so there is no policy toggle.
   */
  const [guidingSatelliteOverride, setGuidingSatelliteOverride] = useState<boolean | null>(() =>
    parseOptionalBoolParam(searchParams, 'guidingSatellite')
  );
  const tableSectionRef = useRef<HTMLDivElement>(null);

  // Read once at load: the URL, else storage. After that the draft owns the filters.
  const [draftFilters, setDraftFilters] = useState<NukeTargetsDraftFilters>(() =>
    loadInitialNukeTargetsDraft(searchParams, attackerNationIdParam ?? savedNationId)
  );
  /** The score last filled in for the applied nation; followed while the user hasn't edited it. */
  const autofilledScoreRef = useRef<{ nationId: string; score: string } | null>(null);

  const {
    columnVisibility,
    setColumnVisibility,
    columnOrder,
    setColumnOrder,
  } = useTablePersistence('nuke-targets', NUKE_TARGETS_TABLE_DEFAULTS);

  const {
    data: liveAttacker,
    isError: liveScoreError,
    isFetched: liveScoreFetched,
  } = useLiveNationScore(appliedNationId);

  const prevAppliedNationIdRef = useRef(appliedNationId);
  useEffect(() => {
    const prev = prevAppliedNationIdRef.current;
    if (prev === appliedNationId) return;
    prevAppliedNationIdRef.current = appliedNationId;
    // Only reset when switching between two concrete nations (not the first one loading).
    if (!prev || !appliedNationId) return;
    // New nation -> drop overrides so the first fetch uses the nation's own GS.
    setGuidingSatelliteOverride(null);
    autofilledScoreRef.current = null;
    setDraftFilters((prevDraft) =>
      prevDraft.scoreMode === 'yours' && prevDraft.yourScore
        ? { ...prevDraft, yourScore: '' }
        : prevDraft
    );
  }, [appliedNationId]);

  const yourScore = validScore(draftFilters.yourScore);
  // Wait for this nation's live score before fetching: a stored or previous nation's score would
  // be replaced as soon as it lands, and every list is a full server computation. If the live
  // score fails, stop blocking: a default-range fetch can still find the attacker in the cache.
  const yoursScoreUnconfirmed =
    draftFilters.scoreMode === 'yours' &&
    !!appliedNationId &&
    autofilledScoreRef.current?.nationId !== appliedNationId;
  const liveScoreFailed = liveScoreFetched && (liveScoreError || liveAttacker == null);
  const waitingForScoreBounds = yoursScoreUnconfirmed && !liveScoreFailed;
  // 'Your score' with no usable score has no war range to ask for, unless the live score is
  // unavailable: then the whole list (and the cached attacker in it) is the way forward.
  const scoreReady =
    draftFilters.scoreMode !== 'yours' || yourScore !== undefined || liveScoreFailed;

  const apiScoreBounds = useMemo(() => {
    if (draftFilters.scoreMode === 'yours') {
      return yourScore !== undefined
        ? warRangeQueryBounds(yourScore)
        : { minScore: MIN_QUERY_SCORE, maxScore: undefined };
    }
    const min = validScore(draftFilters.minScore);
    return {
      minScore: Math.max(MIN_QUERY_SCORE, min ?? MIN_QUERY_SCORE),
      maxScore: validScore(draftFilters.maxScore),
    };
  }, [draftFilters.scoreMode, draftFilters.minScore, draftFilters.maxScore, yourScore]);

  const targetsQueryEnabled = !!appliedNationId && scoreReady && !waitingForScoreBounds;

  const { data, error, isLoading, isFetching, isPlaceholderData, refetch } = useQuery({
    queryKey: [
      'nuke-targets',
      appliedNationId,
      apiScoreBounds.minScore,
      apiScoreBounds.maxScore,
      guidingSatelliteOverride,
    ],
    queryFn: ({ signal }) =>
      fetchNukeTargets(
        {
          attackerNationId: appliedNationIdNum,
          minScore: apiScoreBounds.minScore,
          maxScore: apiScoreBounds.maxScore,
          vmode: false,
          ...(guidingSatelliteOverride !== null
            ? { guidingSatellite: guidingSatelliteOverride }
            : {}),
        },
        signal
      ),
    enabled: targetsQueryEnabled,
    // Keep the current rows on screen (and the table mounted) while a new range loads.
    placeholderData: keepPreviousData,
    retry: (failureCount, err) => failureCount < 1 && isTransientApiError(err),
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  });

  /** Disabled while waiting for the new nation's score: loading, not "no data". */
  const isInitialLoading =
    !!appliedNationId && !data && (isLoading || waitingForScoreBounds || !scoreReady);
  /** Rows on screen are from the previous range while the new one loads. */
  const showUpdating = isFetching || (isPlaceholderData && waitingForScoreBounds);

  /** Prefer the live PnW score; only use the API attacker when it matches the applied nation. */
  const cachedAttackerMatches =
    data?.attacker?.id != null && Number(data.attacker.id) === appliedNationIdNum;
  const effectiveAttackerScore =
    liveAttacker?.score ?? (cachedAttackerMatches ? data?.attacker?.score ?? null : null);
  const effectiveAttackerName =
    liveAttacker?.nationName ??
    (cachedAttackerMatches ? data?.attacker?.nation_name ?? null : null);
  const effectiveAttackerScoreText =
    effectiveAttackerScore != null ? String(effectiveAttackerScore) : '';

  // The switch starts from the nation's own Guiding Satellite, so it waits until that is known.
  const damageModsPending =
    !!appliedNationId && guidingSatelliteOverride === null && !cachedAttackerMatches;

  const nationHasGuidingSatellite = Boolean(cachedAttackerMatches && data?.attacker?.guidingSatellite);
  const guidingSatelliteEnabled = guidingSatelliteOverride ?? nationHasGuidingSatellite;

  useEffect(() => {
    if (!appliedNationId) return;
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        // Links saved while the page had an Attrition toggle.
        next.delete('attrition');
        if (guidingSatelliteOverride === null) next.delete('guidingSatellite');
        else next.set('guidingSatellite', guidingSatelliteOverride ? 'true' : 'false');
        return next;
      },
      { replace: true }
    );
  }, [appliedNationId, guidingSatelliteOverride, setSearchParams]);

  // Auto-fill yourScore from the live score (else a matching cached one), and keep following
  // it while the field still holds the filled-in value.
  useEffect(() => {
    if (!appliedNationId) {
      autofilledScoreRef.current = null;
      setDraftFilters((prev) => (prev.scoreMode === 'yours' ? { ...prev, scoreMode: 'custom' } : prev));
      return;
    }

    const liveMatches = liveAttacker != null && Number(liveAttacker.id) === appliedNationIdNum;
    let score: number | null = null;
    if (liveMatches) {
      score = liveAttacker.score;
    } else if (liveScoreFailed && cachedAttackerMatches) {
      score = data?.attacker?.score ?? null;
    }
    if (score == null || !Number.isFinite(Number(score))) return;
    const s = String(score);
    const sameAs = (text: string, other: string) =>
      text === other ||
      (validScore(text) !== undefined && Math.abs(Number(text) - Number(other)) < 0.005);

    const filled = autofilledScoreRef.current;
    if (filled?.nationId === appliedNationId) {
      if (filled.score === s) return;
      autofilledScoreRef.current = { nationId: appliedNationId, score: s };
      // The score changed in game: move the war range with it unless the user typed their own.
      setDraftFilters((prev) =>
        sameAs(prev.yourScore, filled.score) ? { ...prev, yourScore: s } : prev
      );
      return;
    }

    autofilledScoreRef.current = { nationId: appliedNationId, score: s };
    setDraftFilters((prev) => {
      const sameScore = sameAs(prev.yourScore, s);
      if (prev.scoreMode === 'custom' && (prev.minScore || prev.maxScore)) {
        return sameScore ? prev : { ...prev, yourScore: s };
      }
      if (prev.scoreMode === 'yours' && sameScore) return prev;
      return { ...prev, yourScore: s, scoreMode: 'yours' };
    });
  }, [
    appliedNationId,
    appliedNationIdNum,
    liveAttacker,
    liveScoreFailed,
    cachedAttackerMatches,
    data?.attacker?.score,
  ]);

  // The draft drives the URL and storage.
  useEffect(() => {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        writeNukeTargetsDraftToSearchParams(next, draftFilters);
        return next;
      },
      { replace: true }
    );
  }, [draftFilters, setSearchParams]);

  useEffect(() => {
    try {
      localStorage.setItem(NUKE_TARGETS_FILTER_STORAGE_KEY, serializeNukeTargetsFilters(draftFilters));
    } catch (error) {
      console.warn('Failed to persist nuke targets filters', error);
    }
  }, [draftFilters]);

  const allianceOptions = useMemo(() => {
    const names = new Set<string>();
    (data?.targets ?? []).forEach((t) => {
      if (t.allianceName && t.allianceName !== 'None') names.add(t.allianceName);
    });
    draftFilters.alliance.forEach((n) => names.add(n));
    draftFilters.allianceExclude.forEach((n) => names.add(n));
    return [...names].sort((a, b) => a.localeCompare(b)).map((n) => ({ value: n, label: n }));
  }, [data?.targets, draftFilters.alliance, draftFilters.allianceExclude]);

  const filteredTargets = useMemo(() => {
    const f = draftFilters;
    const maxWars = f.maxWars === 'all' ? null : Number(f.maxWars);
    const inactiveMin = effectiveInactiveMinString(f);
    const minDays = inactiveMin ? parseNumericValue(inactiveMin) : 0;
    const exclude =
      f.allianceMode === 'exclude' && f.allianceExclude.length
        ? new Set(f.allianceExclude.map((a) => a.toLowerCase()))
        : null;
    const include =
      f.allianceMode === 'include' && f.alliance.length
        ? new Set(f.alliance.map((a) => a.toLowerCase()))
        : null;
    const minMaxInfra = parseNumericValue(f.minMaxInfra);
    const minAvgInfra = parseNumericValue(f.minAvgInfra);

    return (data?.targets ?? []).filter((r) => {
      if (f.beige === 'only' && !(r.beigeTurns > 0)) return false;
      if (f.beige === 'hide' && r.beigeTurns > 0) return false;
      if (maxWars !== null && r.defSlots > maxWars) return false;
      if (minDays > 0 && r.daysInactive < minDays) return false;
      const alliance = r.allianceName.toLowerCase();
      if (exclude && exclude.has(alliance)) return false;
      if (include && !include.has(alliance)) return false;
      if (minMaxInfra > 0 && (r.maxInfra ?? 0) < minMaxInfra) return false;
      if (minAvgInfra > 0 && (r.avgInfra ?? 0) < minAvgInfra) return false;
      if (f.hideVds && r.vds) return false;
      if (f.hideIronDome && r.ironDome) return false;
      return true;
    });
  }, [data?.targets, draftFilters]);

  const resetFilters = useCallback(() => {
    setDraftFilters(
      DEFAULT_NUKE_TARGETS_DRAFT({
        scoreMode: appliedNationId ? 'yours' : 'custom',
        yourScore: effectiveAttackerScoreText,
      })
    );
  }, [appliedNationId, effectiveAttackerScoreText]);

  const applyNation = useCallback(
    (nationId: string) => {
      setAppliedNationId(nationId);
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.set('attackerNationId', nationId);
          return next;
        },
        { replace: true }
      );
    },
    [setSearchParams]
  );

  const patchDraft = (patch: Partial<NukeTargetsDraftFilters>) =>
    setDraftFilters((prev) => ({ ...prev, ...patch }));

  const scoreIsDefault =
    draftFilters.scoreMode === (appliedNationId ? 'yours' : 'custom') &&
    draftFilters.yourScore === effectiveAttackerScoreText &&
    !draftFilters.minScore &&
    !draftFilters.maxScore;

  const attackerPolicy = cachedAttackerMatches ? data?.attacker?.warpolicy || '' : '';

  return (
    <Container size="xl" py="md">
      <Stack gap="md">
        <Group justify="space-between" align="flex-start" wrap="wrap">
          <Stack gap={4}>
            <Title order={2}>Nuke Targets</Title>
            <Text c="dimmed">
              Find nations to burn in Attrition wars, ranked by potential damage from nukes and
              missiles.
            </Text>
          </Stack>
        </Group>

        <Paper withBorder radius="md" p="lg">
          <Stack gap="sm">
            <Group justify="space-between" wrap="wrap" align="flex-start">
              <Group gap="xs">
                <Title order={3}>Your Nation</Title>
                <Badge color="blue" variant="light">
                  Optional
                </Badge>
              </Group>
              {(effectiveAttackerName || effectiveAttackerScore != null) &&
                appliedNationId &&
                (!isInitialLoading || liveAttacker) && (
                <Group
                  gap="xs"
                  wrap="wrap"
                  align="center"
                  justify={isNarrowNationCard ? 'flex-start' : 'flex-end'}
                  w={isNarrowNationCard ? '100%' : 'auto'}
                  style={{ flex: '1 1 auto', minWidth: 0, maxWidth: '100%' }}
                >
                  <Text size="sm" c="dimmed" style={{ wordBreak: 'break-word', maxWidth: '100%' }}>
                    {effectiveAttackerName}
                  </Text>
                  <Badge variant="light" color="blue" style={{ flexShrink: 0 }}>
                    Score:{' '}
                    {effectiveAttackerScore != null
                      ? effectiveAttackerScore.toFixed(2)
                      : 'N/A'}
                  </Badge>
                  {attackerPolicy ? (
                    <Badge variant="outline" style={{ flexShrink: 0 }}>
                      Nation policy: {attackerPolicy}
                    </Badge>
                  ) : null}
                </Group>
              )}
            </Group>
            <Text size="sm" c="dimmed">
              Load your nation for personalized damage math and score-based target range.
            </Text>
            <NationIdField
              label="Nation ID"
              placeholder="Nation ID or link"
              size="sm"
              value={appliedNationId ?? ''}
              disableWhenUnchanged
              onEdit={() => {
                nationIdTypedRef.current = true;
              }}
              onSubmit={(raw) => {
                const nationId = normalizeNationId(raw);
                if (!nationId) {
                  setNationInputError('Enter a nation ID or a link to a nation.');
                  return;
                }
                setNationInputError(null);
                applyNation(nationId);
                // Remember it for users with no saved or linked nation; for everyone else this
                // stays a page-only override of their home nation.
                if (!savedNationId && !linkedNationId) setNationId(nationId);
              }}
              buttonLabel="Load Nation"
              buttonIcon={<IconDownload size={14} />}
              loading={(isLoading || waitingForScoreBounds) && !!appliedNationId}
              inputProps={{ style: { maxWidth: 260 } }}
              errorMessage={nationInputError}
              warningMessage={data?.warning || null}
            />
            {linkedNationId && appliedNationId && appliedNationId !== linkedNationId && (
              <Alert color="yellow" variant="light" title="Temporary Override" mt="sm">
                <Stack gap="sm">
                  <Text size="sm">
                    You are currently overriding your linked nation ({linkedNationId}) for this page.
                  </Text>
                  <Button
                    size="xs"
                    variant="light"
                    color="yellow"
                    w="fit-content"
                    onClick={() => {
                      applyNation(linkedNationId);
                      setNationId(linkedNationId);
                    }}
                  >
                    Use linked nation
                  </Button>
                </Stack>
              </Alert>
            )}
            <Stack gap={6} mt="xs">
              <Text size="sm" fw={600}>
                Damage modifiers
              </Text>
              <Text size="xs" c="dimmed">
                {NUKE_TARGET_FILTER_DOCS.damageMods}
              </Text>
              <Switch
                label="Guiding Satellite"
                description="+20% missile and nuke infrastructure damage."
                checked={guidingSatelliteEnabled}
                disabled={!appliedNationId || damageModsPending}
                onChange={(event) => {
                  const checked = event.currentTarget.checked;
                  // Back to the nation's own setting: reuse that list instead of a new override.
                  setGuidingSatelliteOverride(
                    cachedAttackerMatches && checked === nationHasGuidingSatellite ? null : checked
                  );
                }}
              />
            </Stack>
            {!appliedNationId ? (
              <Alert color="yellow" icon={<IconInfoCircle size={16} />} variant="light">
                Load your nation to calculate damage metrics and simulated war net damage.
              </Alert>
            ) : null}
          </Stack>
        </Paper>

        <Paper withBorder radius="md" p="lg">
          <Stack gap="md">
            <Stack gap={4}>
              <Title order={3}>How this page works</Title>
              <Text size="sm" c="dimmed">
                A quick guide to the numbers below, written for Attrition wars in Politics &amp; War.
              </Text>
            </Stack>
            <Stack gap="sm">
              {NUKE_TARGETS_PAGE_GUIDE.map((section) => (
                <Stack key={section.title} gap={4}>
                  <Text size="sm" fw={600}>
                    {section.title}
                  </Text>
                  <Text size="sm" c="dimmed" lh={1.55}>
                    {section.body}
                  </Text>
                </Stack>
              ))}
            </Stack>
          </Stack>
        </Paper>

        <Paper withBorder radius="md" p="lg">
          <Stack gap="sm">
            <Stack gap={4}>
              <Title order={3}>Target Filters</Title>
              <Text size="sm" c="dimmed">
                Refine the target list. Hover column headers for definitions; use table filters for
                per-column minimums.
              </Text>
            </Stack>

            <Grid gutter={{ base: 'sm', sm: 'md' }}>
              <Grid.Col span={{ base: 12, md: 8, lg: 8 }}>
                <Paper withBorder radius="sm" p="sm">
                  <Stack gap={6}>
                    <Group gap="xs" justify="space-between">
                      <Text size="sm" fw={600}>
                        Score Range
                      </Text>
                      {!scoreIsDefault && (
                        <ResetLink
                          onClick={() =>
                            patchDraft({
                              scoreMode: appliedNationId ? 'yours' : 'custom',
                              yourScore: effectiveAttackerScoreText,
                              minScore: '',
                              maxScore: '',
                            })
                          }
                        />
                      )}
                    </Group>
                    <Text size="xs" c="dimmed">
                      {NUKE_TARGET_FILTER_DOCS.score}
                    </Text>
                    <Select
                      size="sm"
                      allowDeselect={false}
                      data={[
                        { value: 'custom', label: 'Custom min/max' },
                        {
                          value: 'yours',
                          label: 'Based on your score (0.75× – 2.5×)',
                          disabled: !appliedNationId,
                        },
                      ]}
                      value={draftFilters.scoreMode}
                      onChange={(v) => patchDraft({ scoreMode: v === 'yours' ? 'yours' : 'custom' })}
                    />
                    {draftFilters.scoreMode === 'yours' ? (
                      <DebouncedNumberInput
                        size="sm"
                        label="Your score"
                        placeholder={appliedNationId ? 'Auto-filled from nation' : 'Set nation above'}
                        value={draftFilters.yourScore}
                        onCommit={(v) => patchDraft({ yourScore: v })}
                        min={0}
                        step={0.01}
                        disabled={!appliedNationId}
                      />
                    ) : (
                      <Grid gutter="sm">
                        <Grid.Col span={6}>
                          <DebouncedNumberInput
                            size="sm"
                            label="Min score"
                            placeholder="Min"
                            value={draftFilters.minScore}
                            onCommit={(v) => patchDraft({ minScore: v })}
                            min={0}
                            step={0.1}
                          />
                        </Grid.Col>
                        <Grid.Col span={6}>
                          <DebouncedNumberInput
                            size="sm"
                            label="Max score"
                            placeholder="Max"
                            value={draftFilters.maxScore}
                            onCommit={(v) => patchDraft({ maxScore: v })}
                            min={0}
                            step={0.1}
                          />
                        </Grid.Col>
                      </Grid>
                    )}
                  </Stack>
                </Paper>
              </Grid.Col>

              <Grid.Col span={{ base: 12, sm: 6, md: 4, lg: 4 }}>
                <Paper withBorder radius="sm" p="sm">
                  <Stack gap={6}>
                    <Group gap="xs" justify="space-between">
                      <Text size="sm" fw={600}>
                        Alliance Name
                      </Text>
                      {(draftFilters.alliance.length > 0 ||
                        draftFilters.allianceExclude.length > 0 ||
                        draftFilters.allianceMode === 'exclude') && (
                        <ResetLink
                          onClick={() =>
                            patchDraft({ allianceMode: 'include', alliance: [], allianceExclude: [] })
                          }
                        />
                      )}
                    </Group>
                    <SegmentedControl
                      size="xs"
                      fullWidth
                      data={[
                        { label: 'Include', value: 'include' },
                        { label: 'Exclude', value: 'exclude' },
                      ]}
                      value={draftFilters.allianceMode}
                      onChange={(v) =>
                        setDraftFilters((p) => {
                          const nextMode = v === 'exclude' ? 'exclude' : 'include';
                          if (nextMode === p.allianceMode) return p;
                          if (nextMode === 'exclude') {
                            return {
                              ...p,
                              allianceMode: 'exclude',
                              allianceExclude: p.alliance,
                              alliance: [],
                            };
                          }
                          return {
                            ...p,
                            allianceMode: 'include',
                            alliance: p.allianceExclude,
                            allianceExclude: [],
                          };
                        })
                      }
                    />
                    <Text size="xs" c="dimmed">
                      {NUKE_TARGET_FILTER_DOCS.alliances}
                    </Text>
                    <MultiSelect
                      size="sm"
                      placeholder={
                        draftFilters.allianceMode === 'exclude'
                          ? 'Select alliances to exclude'
                          : 'Select alliances'
                      }
                      data={allianceOptions}
                      value={
                        draftFilters.allianceMode === 'exclude'
                          ? draftFilters.allianceExclude
                          : draftFilters.alliance
                      }
                      onChange={(vals) =>
                        setDraftFilters((p) =>
                          p.allianceMode === 'exclude'
                            ? { ...p, allianceExclude: vals }
                            : { ...p, alliance: vals }
                        )
                      }
                      searchable
                      clearable
                      hidePickedOptions
                      maxDropdownHeight={280}
                    />
                  </Stack>
                </Paper>
              </Grid.Col>

              <Grid.Col span={{ base: 12, sm: 6, md: 4, lg: 4 }}>
                <Paper withBorder radius="sm" p="sm">
                  <Stack gap={6}>
                    <Group gap="xs" justify="space-between">
                      <Text size="sm" fw={600}>
                        Infrastructure
                      </Text>
                      {(draftFilters.minMaxInfra || draftFilters.minAvgInfra) && (
                        <ResetLink onClick={() => patchDraft({ minMaxInfra: '', minAvgInfra: '' })} />
                      )}
                    </Group>
                    <Text size="xs" c="dimmed">
                      {NUKE_TARGET_FILTER_DOCS.infra}
                    </Text>
                    <Grid gutter="sm">
                      <Grid.Col span={6}>
                        <DebouncedNumberInput
                          size="sm"
                          label="Min best-city infra"
                          placeholder="No min"
                          value={draftFilters.minMaxInfra}
                          onCommit={(v) => patchDraft({ minMaxInfra: v })}
                          min={0}
                        />
                      </Grid.Col>
                      <Grid.Col span={6}>
                        <DebouncedNumberInput
                          size="sm"
                          label="Min avg city infra"
                          placeholder="No min"
                          value={draftFilters.minAvgInfra}
                          onCommit={(v) => patchDraft({ minAvgInfra: v })}
                          min={0}
                        />
                      </Grid.Col>
                    </Grid>
                  </Stack>
                </Paper>
              </Grid.Col>

              <Grid.Col span={{ base: 12, sm: 6, md: 4, lg: 4 }}>
                <Paper withBorder radius="sm" p="sm">
                  <Stack gap={6}>
                    <Group gap="xs" justify="space-between">
                      <Text size="sm" fw={600}>
                        Defense Projects
                      </Text>
                      {(draftFilters.hideVds || draftFilters.hideIronDome) && (
                        <ResetLink onClick={() => patchDraft({ hideVds: false, hideIronDome: false })} />
                      )}
                    </Group>
                    <Text size="xs" c="dimmed">
                      {NUKE_TARGET_FILTER_DOCS.defense}
                    </Text>
                    <Switch
                      size="sm"
                      label="Hide VDS targets"
                      checked={draftFilters.hideVds}
                      onChange={(e) => patchDraft({ hideVds: e.currentTarget.checked })}
                    />
                    <Switch
                      size="sm"
                      label="Hide Iron Dome targets"
                      checked={draftFilters.hideIronDome}
                      onChange={(e) => patchDraft({ hideIronDome: e.currentTarget.checked })}
                    />
                  </Stack>
                </Paper>
              </Grid.Col>

              <Grid.Col span={{ base: 12, sm: 6, md: 4, lg: 4 }}>
                <Paper withBorder radius="sm" p="sm">
                  <Stack gap={6}>
                    <Group gap="xs" justify="space-between">
                      <Text size="sm" fw={600}>
                        Beige Status
                      </Text>
                      {draftFilters.beige !== 'hide' && (
                        <ResetLink onClick={() => patchDraft({ beige: 'hide' })} />
                      )}
                    </Group>
                    <Text size="xs" c="dimmed">
                      {NUKE_TARGET_FILTER_DOCS.beige}
                    </Text>
                    <Select
                      size="sm"
                      allowDeselect={false}
                      data={[
                        { value: 'all', label: 'Show all nations' },
                        { value: 'only', label: 'Only beige nations' },
                        { value: 'hide', label: 'Hide beige nations' },
                      ]}
                      value={draftFilters.beige}
                      onChange={(v) =>
                        patchDraft({ beige: (v as NukeTargetsDraftFilters['beige']) || 'all' })
                      }
                    />
                  </Stack>
                </Paper>
              </Grid.Col>

              <Grid.Col span={{ base: 12, sm: 6, md: 4, lg: 4 }}>
                <Paper withBorder radius="sm" p="sm">
                  <Stack gap={6}>
                    <Group gap="xs" justify="space-between">
                      <Text size="sm" fw={600}>
                        Defensive Wars
                      </Text>
                      {draftFilters.maxWars !== '2' && (
                        <ResetLink onClick={() => patchDraft({ maxWars: '2' })} />
                      )}
                    </Group>
                    <Text size="xs" c="dimmed">
                      {NUKE_TARGET_FILTER_DOCS.defWars}
                    </Text>
                    <Group gap="xs" align="center" wrap="nowrap">
                      <Select
                        size="sm"
                        allowDeselect={false}
                        style={{ flex: 1, minWidth: 120 }}
                        data={[
                          { value: 'all', label: 'Any' },
                          { value: '0', label: '0' },
                          { value: '1', label: '1' },
                          { value: '2', label: '2' },
                        ]}
                        value={draftFilters.maxWars}
                        onChange={(v) => patchDraft({ maxWars: v || 'all' })}
                      />
                      <Text size="sm" c="dimmed">
                        active wars
                      </Text>
                    </Group>
                  </Stack>
                </Paper>
              </Grid.Col>

              <Grid.Col span={{ base: 12, sm: 6, md: 4, lg: 4 }}>
                <PresetOrCustomFilterCard
                  title="Inactivity"
                  description={NUKE_TARGET_FILTER_DOCS.inactivity}
                  noneValue="none"
                  defaultPreset="3"
                  options={INACTIVE_OPTIONS}
                  customLabel="Custom min days"
                  placeholder="e.g. 10 or 10k"
                  value={{
                    mode: draftFilters.inactiveMode,
                    preset: draftFilters.inactivePreset,
                    custom: draftFilters.inactiveCustom,
                  }}
                  onChange={(next) =>
                    patchDraft({
                      inactiveMode: next.mode,
                      inactivePreset: next.preset,
                      inactiveCustom: next.custom,
                    })
                  }
                />
              </Grid.Col>
            </Grid>

            <Group gap="sm" justify="center">
              <Button
                leftSection={<IconX size={16} />}
                onClick={resetFilters}
                variant="light"
                color="gray"
                size="sm"
                disabled={isInitialLoading}
              >
                Reset All
              </Button>
            </Group>
          </Stack>
        </Paper>

        <Stack
          gap="xs"
          ref={tableSectionRef}
          style={{ scrollMarginTop: 72 }}
        >
          <Group justify="space-between" align="flex-end" wrap="wrap">
            <Stack gap={4}>
              <Title order={2}>Target List</Title>
              <Text c="dimmed">
                Find vulnerable nations and calculate expected damage. Click a column header to sort by that column. Use filters to narrow down results.
              </Text>
            </Stack>
            {appliedNationId && data ? (
              <Text size="sm" c="dimmed">
                {filteredTargets.length.toLocaleString()} targets
              </Text>
            ) : null}
          </Group>
        </Stack>

        <JumpToTableButton targetRef={tableSectionRef} />

        {!appliedNationId ? (
          <Paper withBorder p="xl" radius="md">
            <Text ta="center" c="dimmed">
              Load your nation above to view the target table with damage calculations.
            </Text>
          </Paper>
        ) : error && !data ? (
          <ErrorState
            title="Failed to load nuke targets"
            message={toApiError(error).message || 'An unexpected error occurred'}
            onRetry={() => refetch()}
          />
        ) : (
          <Box pos="relative">
            {error ? (
              <Alert color="red" variant="light" mb="sm" title="Couldn't refresh the targets">
                <Group justify="space-between" wrap="wrap" gap="xs">
                  <Text size="sm">
                    {toApiError(error).message || 'An unexpected error occurred'} Showing the last
                    loaded list.
                  </Text>
                  <Button size="xs" variant="light" color="red" onClick={() => refetch()}>
                    Retry
                  </Button>
                </Group>
              </Alert>
            ) : null}
            {showUpdating && !isInitialLoading && (
              <Box
                pos="absolute"
                top={0}
                left={0}
                right={0}
                bottom={0}
                style={{
                  zIndex: 3,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  backgroundColor: 'rgba(0, 0, 0, 0.35)',
                  backdropFilter: 'blur(1px)',
                  borderRadius: 'var(--mantine-radius-md)',
                  pointerEvents: 'none',
                }}
              >
                <Loader size="lg" color="orange" />
                <Text size="sm" fw={500} mt="xs" c="white">
                  Updating...
                </Text>
              </Box>
            )}
            {isInitialLoading ? (
              <Paper withBorder radius="md" p="md">
                <Stack gap="xs">
                  <Skeleton height={28} radius="sm" />
                  <Skeleton height={18} radius="sm" />
                  {Array.from({ length: 10 }).map((_, idx) => (
                    <Skeleton key={`nuke-table-skeleton-${idx}`} height={26} radius="sm" />
                  ))}
                </Stack>
              </Paper>
            ) : data ? (
              <NukeTargetsTable
                data={filteredTargets}
                attackerNationId={appliedNationId}
                columnVisibility={columnVisibility}
                columnOrder={columnOrder}
                onColumnVisibilityChange={setColumnVisibility}
                onColumnOrderChange={setColumnOrder}
              />
            ) : null}
          </Box>
        )}
      </Stack>
    </Container>
  );
}
