/**
 * Damage Page
 *
 * Displays damage calculator with charts and tables (public page, no authentication required).
 */

import {
  Alert,
  Anchor,
  Badge,
  Box,
  Card,
  Center,
  Container,
  Title,
  Text,
  Stack,
  Group,
  Flex,
  Paper,
  Autocomplete,
  Button,
  SimpleGrid,
  NumberInput,
  Select,
  Switch,
  Divider,
  Grid,
  SegmentedControl,
  Loader,
  Image,
  List,
  Progress,
  ThemeIcon,
  useMantineColorScheme,
  useMantineTheme,
} from "@mantine/core";
import { useForm } from "@mantine/form";
import { useQuery } from "@tanstack/react-query";
import {
  IconBrandDiscord,
  IconCalculator,
  IconLink,
  IconSearch,
  IconSword,
  IconTarget,
} from "@tabler/icons-react";
import { useDebouncedValue } from "@mantine/hooks";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { useNavigate, useLocation } from "react-router-dom";

import {
  calculateDamage,
  fetchDamage,
  fetchLinkedActiveWars,
  searchNations,
} from "@/api";
import { getDiscordLoginUrl } from "@/api/auth";
import { isTransientApiError, toApiError } from "@/api/errors";
import { DamageDashboard, DamagePageSkeleton } from "@/components/damage";
import { ErrorState, VerifyNationModal } from "@/components/common";
import { normalizeNationId, parseNationId } from "@/utils/nationId";
import type {
  DamageCalculationInput,
  DamageLinkedActiveWarsResponse,
  DamageLinkedWarPreset,
  DamageResponse,
  DamageWarType,
} from "@/types";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useLinkedNation } from "@/hooks/useLinkedNation";

// Per PWPedia "War-Policy" article. "Loot stolen" is loot this nation takes when it wins;
// "loot lost" is loot taken from it.
const WAR_POLICY_OPTIONS = [
  {
    value: "Attrition",
    label: "Attrition",
    description: "Infra damage dealt +10%; loot stolen -20%.",
  },
  {
    value: "Turtle",
    label: "Turtle",
    description: "Infra damage taken -10%; loot lost +20%.",
  },
  {
    value: "Moneybags",
    label: "Moneybags",
    description: "Loot lost -40%; infra damage taken +5%.",
  },
  {
    value: "Pirate",
    label: "Pirate",
    description:
      "Loot stolen +40%; double chance to lose own improvements in ground/naval attacks.",
  },
  {
    value: "Tactician",
    label: "Tactician",
    description: "Double chance to destroy enemy improvements (ground/naval).",
  },
  {
    value: "Guardian",
    label: "Guardian",
    description: "Improvement loss chance halved; loot lost +20%.",
  },
  {
    value: "Covert",
    label: "Covert",
    description: "Infra damage taken +5%.",
  },
  {
    value: "Arcane",
    label: "Arcane",
    description: "Infra damage taken +5%.",
  },
  {
    value: "Blitzkrieg",
    label: "Blitzkrieg",
    description:
      "First 12 turns: infra damage dealt +10% and casualties dealt +10%; if declared on, attacker +1 MAP. The calculator doesn't apply these bonuses (it has no war turn).",
  },
  {
    value: "Fortress",
    label: "Fortress",
    description: "Starting MAP for both attacker and defender -1.",
  },
];

// Per PWPedia "War-Types" and individual war type articles.
const WAR_TYPE_OPTIONS: {
  value: DamageWarType;
  label: string;
  description: string;
}[] = [
  {
    value: "RAID",
    label: "Raid",
    description:
      "War attacker: 25% infra dealt, 100% loot stolen. War defender: 50% infra dealt, 100% loot stolen.",
  },
  {
    value: "ORDINARY",
    label: "Ordinary",
    description: "War attacker & defender: 50% infra dealt, 50% loot stolen.",
  },
  {
    value: "ATTRITION",
    label: "Attrition",
    description:
      "War attacker: 100% infra dealt, 25% loot stolen. War defender: 100% infra dealt, 50% loot stolen.",
  },
];

type UnitKey = "soldiers" | "tanks" | "aircraft" | "ships";

const UNIT_KEYS: readonly UnitKey[] = ["soldiers", "tanks", "aircraft", "ships"];

interface UnitConfig {
  label: string;
  perDay: number;
  capacity: number;
  improvementLabel: string;
  improvementKey: keyof MmrCounts;
}

interface MmrCounts {
  barracks: number;
  factories: number;
  hangars: number;
  drydocks: number;
}

// Per PWPedia: "Soldiers", "Tanks", "Planes", and "Ships" articles.
const UNIT_CONFIG: Record<UnitKey, UnitConfig> = {
  soldiers: {
    label: "Soldiers",
    perDay: 1000,
    capacity: 3000,
    improvementLabel: "Barracks",
    improvementKey: "barracks",
  },
  tanks: {
    label: "Tanks",
    perDay: 50,
    capacity: 250,
    improvementLabel: "Factories",
    improvementKey: "factories",
  },
  aircraft: {
    label: "Aircraft",
    perDay: 3,
    capacity: 15,
    improvementLabel: "Hangars",
    improvementKey: "hangars",
  },
  ships: {
    label: "Ships",
    perDay: 1,
    capacity: 5,
    improvementLabel: "Drydocks",
    improvementKey: "drydocks",
  },
};

const MAX_MMR_COUNTS: MmrCounts = {
  barracks: 5,
  factories: 5,
  hangars: 5,
  drydocks: 3,
};

const normalizeNumberInput = (value: string | number | null): number => {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

const clampNumber = (value: number, min: number, max: number) =>
  Math.min(Math.max(value, min), max);

const validateCityInfrastructure = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) && value >= 0
    ? null
    : "Enter the city's infrastructure (0 or more).";

interface ResetLinkProps {
  isDirty: boolean;
  onClick: () => void;
}

/** A real button, so keyboard and screen-reader users can reset a value. */
function ResetLink({ isDirty, onClick }: ResetLinkProps) {
  return (
    <Anchor
      component="button"
      type="button"
      size="xs"
      fw={600}
      c={isDirty ? "orange" : "dimmed"}
      disabled={!isDirty}
      onClick={onClick}
      style={{ alignSelf: "flex-start", cursor: isDirty ? "pointer" : "default" }}
    >
      Reset to current
    </Anchor>
  );
}

interface UnitInputWithRebuyProps {
  label: string;
  value: number;
  max: number;
  dailyRebuy: number;
  onChange: (value: number) => void;
  onReset: () => void;
  isDirty: boolean;
}

function UnitInputWithRebuy({
  label,
  value,
  max,
  dailyRebuy,
  onChange,
  onReset,
  isDirty,
}: UnitInputWithRebuyProps) {
  const addUnits = (days: number) => {
    const increment = dailyRebuy * days;
    if (increment <= 0) return;
    onChange(clampNumber(value + increment, 0, max));
  };

  const removeUnits = (days: number) => {
    const decrement = dailyRebuy * days;
    if (decrement <= 0) return;
    onChange(clampNumber(value - decrement, 0, max));
  };

  return (
    <Stack gap={4}>
      <Group align="flex-end" justify="space-between" wrap="wrap">
        <NumberInput
          label={label}
          value={value}
          onChange={(nextValue) =>
            onChange(clampNumber(normalizeNumberInput(nextValue), 0, max))
          }
          min={0}
          max={max}
          allowDecimal={false}
          step={1}
          style={{ flex: 1, minWidth: 160 }}
        />
        <Group gap="xs">
          <Button
            size="xs"
            variant="light"
            onClick={() => removeUnits(1)}
            disabled={dailyRebuy <= 0 || value <= 0}
          >
            -1 day
          </Button>
          <Button
            size="xs"
            variant="light"
            onClick={() => addUnits(1)}
            disabled={dailyRebuy <= 0 || value >= max}
          >
            +1 day
          </Button>
          <Button
            size="xs"
            variant="light"
            onClick={() => addUnits(2)}
            disabled={dailyRebuy <= 0 || value >= max}
          >
            +2 days
          </Button>
        </Group>
      </Group>
      <Text size="xs" c="dimmed">
        Daily buy: {dailyRebuy.toLocaleString()} · Double buy:{" "}
        {(dailyRebuy * 2).toLocaleString()} · Max: {max.toLocaleString()}
      </Text>
      <ResetLink isDirty={isDirty} onClick={onReset} />
    </Stack>
  );
}

interface NationUnitPlannerProps {
  form: DamageForm;
  basePath: "nation1" | "nation2";
  /** The nation's real city count, where the planner starts. */
  initialCityCount: number;
  /** The nation's current units: "Reset to current" restores them, and no cap goes below them. */
  baselineUnits: Record<UnitKey, number>;
}

/**
 * Plans unit counts from improvements and daily buys. The page remounts it for each nation
 * pair, so its own state starts from the loaded nation. It only changes the form's units when
 * the user edits them: the caps are estimates and never overwrite the real counts.
 */
// Per PWPedia: "Propaganda-Bureau" and "Beige-Buff" articles.
function NationUnitPlanner({
  form,
  basePath,
  initialCityCount,
  baselineUnits,
}: NationUnitPlannerProps) {
  const [cityCount, setCityCount] = useState(initialCityCount);
  const [mmrCounts, setMmrCounts] = useState<MmrCounts>(MAX_MMR_COUNTS);
  const [propagandaBureau, setPropagandaBureau] = useState(false);
  const units = form.values[basePath];
  const dailyMultiplier = propagandaBureau ? 1.1 : 1;

  // Improvements × cities, but never below what the nation already has: capacity research
  // raises the real cap beyond the improvements.
  const maxUnits = useMemo(() => {
    const out = {} as Record<UnitKey, number>;
    for (const unit of UNIT_KEYS) {
      const config = UNIT_CONFIG[unit];
      out[unit] = Math.max(
        mmrCounts[config.improvementKey] * cityCount * config.capacity,
        baselineUnits[unit],
      );
    }
    return out;
  }, [mmrCounts, cityCount, baselineUnits]);

  const dailyRebuy = useMemo(() => {
    const out = {} as Record<UnitKey, number>;
    for (const unit of UNIT_KEYS) {
      const config = UNIT_CONFIG[unit];
      out[unit] = Math.floor(
        mmrCounts[config.improvementKey] * cityCount * config.perDay * dailyMultiplier,
      );
    }
    return out;
  }, [mmrCounts, cityCount, dailyMultiplier]);

  const updateMmrCount = (key: keyof MmrCounts, value: number) => {
    setMmrCounts((prev) => ({
      ...prev,
      [key]: clampNumber(value, 0, MAX_MMR_COUNTS[key]),
    }));
  };

  const setUnitValue = (unit: UnitKey, value: number) => {
    form.setFieldValue(`${basePath}.${unit}`, clampNumber(value, 0, maxUnits[unit]));
  };

  return (
    <Stack gap="sm">
      <Text size="sm" fw={600}>
        Unit Planner
      </Text>
      <Group grow align="flex-end">
        <Stack gap={4}>
          <NumberInput
            label="Cities"
            value={cityCount}
            onChange={(value) =>
              setCityCount(Math.max(0, normalizeNumberInput(value)))
            }
            min={0}
            allowDecimal={false}
          />
          <ResetLink
            isDirty={cityCount !== initialCityCount}
            onClick={() => setCityCount(initialCityCount)}
          />
        </Stack>
        <Switch
          label="Propaganda Bureau"
          description="+10% daily recruits for soldiers, tanks, aircraft, and ships."
          checked={propagandaBureau}
          onChange={(event) => setPropagandaBureau(event.currentTarget.checked)}
        />
      </Group>
      <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="xs">
        {UNIT_KEYS.map((unit) => {
          const key = UNIT_CONFIG[unit].improvementKey;
          return (
            <Stack gap={4} key={key}>
              <NumberInput
                label={`${UNIT_CONFIG[unit].improvementLabel} per City`}
                value={mmrCounts[key]}
                onChange={(value) => updateMmrCount(key, normalizeNumberInput(value))}
                min={0}
                max={MAX_MMR_COUNTS[key]}
                allowDecimal={false}
              />
              <ResetLink
                isDirty={mmrCounts[key] !== MAX_MMR_COUNTS[key]}
                onClick={() => updateMmrCount(key, MAX_MMR_COUNTS[key])}
              />
            </Stack>
          );
        })}
      </SimpleGrid>
      <Divider my="xs" />
      <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
        {UNIT_KEYS.map((unit) => (
          <UnitInputWithRebuy
            key={unit}
            label={UNIT_CONFIG[unit].label}
            value={units[unit]}
            max={maxUnits[unit]}
            dailyRebuy={dailyRebuy[unit]}
            onChange={(value) => setUnitValue(unit, value)}
            onReset={() => setUnitValue(unit, baselineUnits[unit])}
            isDirty={units[unit] !== baselineUnits[unit]}
          />
        ))}
      </SimpleGrid>
      <Text size="xs" c="dimmed">
        Max units = improvements per city × cities, and never less than the nation has now
        (capacity research raises the real cap). Daily buys and caps don&apos;t include
        military research or population limits.
      </Text>
    </Stack>
  );
}

const buildNationOptions = (
  nation1Id: number,
  nation2Id: number,
  nation1Label: string,
  nation2Label: string,
  includeNone = false,
): { value: string; label: string }[] => {
  const options = [
    ...(includeNone ? [{ value: "none", label: "None" }] : []),
    { value: String(nation1Id), label: nation1Label },
    { value: String(nation2Id), label: nation2Label },
  ];

  const seen = new Set<string>();
  return options.filter((option) => {
    if (seen.has(option.value)) {
      return false;
    }
    seen.add(option.value);
    return true;
  });
};

/** Layout for war fortified toggles: wrap labels, top-align track, avoid horizontal overflow. */
const FORTIFIED_SWITCH_FIELD_STYLES = {
  root: { width: "100%" },
  body: { alignItems: "flex-start" as const, width: "100%" },
  track: { flexShrink: 0, marginTop: 2 },
  labelWrapper: { flex: 1, minWidth: 0 },
  label: { whiteSpace: "normal" as const, lineHeight: 1.35 },
  description: { whiteSpace: "normal" as const, lineHeight: 1.35 },
};

const buildDefaultInputs = (
  nation1Id: number,
  nation2Id: number,
): DamageCalculationInput => ({
  nation1Id,
  nation2Id,
  nation1: {
    id: nation1Id,
    soldiers: 0,
    tanks: 0,
    aircraft: 0,
    ships: 0,
    missiles: 0,
    nukes: 0,
    warpolicy: "",
    vds: false,
    irond: false,
    falloutShelter: false,
    guidingSatellite: false,
    militarySalvage: false,
    advancedPirateEconomy: false,
    soldiersUseMunitions: true,
    cityInfrastructure: 0,
    cityLand: 0,
  },
  nation2: {
    id: nation2Id,
    soldiers: 0,
    tanks: 0,
    aircraft: 0,
    ships: 0,
    missiles: 0,
    nukes: 0,
    warpolicy: "",
    vds: false,
    irond: false,
    falloutShelter: false,
    guidingSatellite: false,
    militarySalvage: false,
    advancedPirateEconomy: false,
    soldiersUseMunitions: true,
    cityInfrastructure: 0,
    cityLand: 0,
  },
  war: {
    attackerId: nation1Id,
    defenderId: nation2Id,
    warType: "ORDINARY",
    groundControlId: null,
    airSuperiorityId: null,
    navalBlockadeId: null,
    nation1Fortified: false,
    nation2Fortified: false,
    attackerPeace: false,
    defenderPeace: false,
  },
});

/** A nation id from an id, link or search label; a name is searched for (first match). */
const resolveNationId = async (value: string): Promise<number> => {
  const query = value.trim();
  if (!query) return 0;
  const parsed = parseNationId(query);
  if (parsed) return Number(normalizeNationId(parsed) ?? 0);
  const results = await searchNations(query, 5);
  return results[0] ? Number(results[0].id) : 0;
};

/** Both nations' ids, or a message naming what matched nothing. Throws if the search fails. */
async function resolveNationPair(query1: string, query2: string): Promise<[number, number] | string> {
  if (!query1.trim() || !query2.trim()) return "Enter both nations.";
  const [id1, id2] = await Promise.all([resolveNationId(query1), resolveNationId(query2)]);
  const unmatched = [id1 ? null : query1.trim(), id2 ? null : query2.trim()].filter(Boolean);
  if (unmatched.length) {
    return `No nation matches ${unmatched.map((q) => `"${q}"`).join(" or ")}. Pick one from the list or enter its ID or link.`;
  }
  return [id1, id2];
}

interface NationAutocompleteFieldProps {
  label?: string;
  placeholder?: string;
  leftSection?: ReactNode;
  value: string;
  onChange: (value: string) => void;
}

function NationAutocompleteField({
  label,
  placeholder,
  leftSection,
  value,
  onChange,
}: NationAutocompleteFieldProps) {
  // Search only what the user types, not an id or label the page filled in or they picked.
  const [hasTyped, setHasTyped] = useState(false);
  const [debouncedValue] = useDebouncedValue(value, 300);
  const query = debouncedValue.trim();
  const isPickedOrLink = Boolean(parseNationId(query)) && !/^\d+$/.test(query);
  const shouldSearch = hasTyped && query.length >= 2 && !isPickedOrLink;

  const { data: options = [] } = useQuery({
    queryKey: ["nation-search", query],
    queryFn: ({ signal }) => searchNations(query, 10, signal),
    enabled: shouldSearch,
    staleTime: 60_000,
  });

  const optionData = useMemo(
    () =>
      (shouldSearch ? options : []).slice(0, 6).map((option) => ({
        value: option.label,
        label: option.label,
      })),
    [options, shouldSearch],
  );

  return (
    <Autocomplete
      label={label}
      placeholder={placeholder}
      leftSection={leftSection}
      value={value}
      onChange={(next) => {
        setHasTyped(true);
        onChange(next);
      }}
      data={optionData}
      limit={6}
    />
  );
}

type DamageForm = ReturnType<typeof useForm<DamageCalculationInput>>;

interface DamageNationSearchRowProps {
  initialNation1: string;
  initialNation2: string;
  onLoad: (nation1Query: string, nation2Query: string) => void;
  loading: boolean;
  error: string | null;
}

/**
 * The nation pickers above the inputs. The page keys it by the loaded pair, so it starts from
 * that pair and keeps what the user types until they load. Enter or the button loads.
 */
function DamageNationSearchRow({
  initialNation1,
  initialNation2,
  onLoad,
  loading,
  error,
}: DamageNationSearchRowProps) {
  const [nation1Query, setNation1Query] = useState(initialNation1);
  const [nation2Query, setNation2Query] = useState(initialNation2);

  return (
    <Paper p="md" withBorder radius="md">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          onLoad(nation1Query, nation2Query);
        }}
      >
        <Stack gap="xs">
          <Flex
            direction={{ base: "column", sm: "row" }}
            gap="sm"
            align={{ base: "stretch", sm: "flex-end" }}
            wrap="nowrap"
          >
            <Box flex={{ sm: 1 }} miw={{ sm: 0 }}>
              <NationAutocompleteField
                label="Nation 1 ID, name, or leader"
                value={nation1Query}
                onChange={setNation1Query}
              />
            </Box>
            <Box flex={{ sm: 1 }} miw={{ sm: 0 }}>
              <NationAutocompleteField
                label="Nation 2 ID, name, or leader"
                value={nation2Query}
                onChange={setNation2Query}
              />
            </Box>
            <Button variant="light" type="submit" loading={loading}>
              Load Nations
            </Button>
          </Flex>
          {error ? (
            <Text c="red" size="sm">
              {error}
            </Text>
          ) : null}
        </Stack>
      </form>
    </Paper>
  );
}

function DamageCalculatorPageHeader() {
  return (
    <Group justify="space-between" align="flex-start">
      <Stack gap="xs">
        <Title order={2}>Damage Calculator</Title>
        <Text c="dimmed">
          Analyze war damage between two nations. Use this to plan attacks and
          maximize efficiency.
        </Text>
      </Stack>
    </Group>
  );
}

interface NationDamageModifiersProps {
  form: DamageForm;
  basePath: "nation1" | "nation2";
}

// Per PWPedia: "Soldiers", "Vital-Defense-System", "Iron-Dome",
// "Fallout-Shelter", "Guiding-Satellite", "Military-Salvage", and
// "Advanced-Pirate-Economy" articles.
function NationDamageModifiers({ form, basePath }: NationDamageModifiersProps) {
  const isChecked = (
    field:
      | "soldiersUseMunitions"
      | "vds"
      | "irond"
      | "falloutShelter"
      | "guidingSatellite"
      | "militarySalvage"
      | "advancedPirateEconomy",
  ) => Boolean(form.values[basePath][field]);

  const handleToggle = (
    field:
      | "soldiersUseMunitions"
      | "vds"
      | "irond"
      | "falloutShelter"
      | "guidingSatellite"
      | "militarySalvage"
      | "advancedPirateEconomy",
    checked: boolean,
  ) => {
    form.setFieldValue(`${basePath}.${field}`, checked);
  };

  return (
    <>
      <Switch
        label="Soldiers Use Munitions"
        description="Soldiers fight at 175% combat value with munitions (1 munition per 5,000 soldiers per ground battle)."
        checked={isChecked("soldiersUseMunitions")}
        onChange={(event) =>
          handleToggle("soldiersUseMunitions", event.currentTarget.checked)
        }
      />
      <Switch
        label="Vital Defense System"
        description="25% chance to shoot down incoming nukes; reduces non-power-plant, non-military improvements destroyed by a nuke by 1."
        checked={isChecked("vds")}
        onChange={(event) => handleToggle("vds", event.currentTarget.checked)}
      />
      <Switch
        label="Iron Dome"
        description="30% chance to shoot down incoming missiles; reduces improvements destroyed by a missile by 1."
        checked={isChecked("irond")}
        onChange={(event) => handleToggle("irond", event.currentTarget.checked)}
      />
      <Switch
        label="Fallout Shelter"
        description="Nukes: infrastructure damage -10%, fallout length -25%."
        checked={isChecked("falloutShelter")}
        onChange={(event) =>
          handleToggle("falloutShelter", event.currentTarget.checked)
        }
      />
      <Switch
        label="Guiding Satellite"
        description="Missiles and nukes deal +20% infrastructure damage and destroy +1 improvement (improvement value is not included in $ damage)."
        checked={isChecked("guidingSatellite")}
        onChange={(event) =>
          handleToggle("guidingSatellite", event.currentTarget.checked)
        }
      />
      <Switch
        label="Military Salvage"
        description="Recover 5% of steel and aluminum costs from units lost in victorious war attacks (based on both sides' losses)."
        checked={isChecked("militarySalvage")}
        onChange={(event) =>
          handleToggle("militarySalvage", event.currentTarget.checked)
        }
      />
      <Switch
        label="Advanced Pirate Economy"
        description="+5% loot from ground attacks and +10% loot from a defeated nation and its alliance bank."
        checked={isChecked("advancedPirateEconomy")}
        onChange={(event) =>
          handleToggle("advancedPirateEconomy", event.currentTarget.checked)
        }
      />
      <Divider my="sm" />
      <NumberInput
        label="City Infrastructure When Attacked"
        description="Infrastructure of this nation's city that the other side's attacks hit (by default its highest-infrastructure city)."
        {...form.getInputProps(`${basePath}.cityInfrastructure`)}
        min={0}
      />
    </>
  );
}

function PresetFlagImage({
  src,
  alt,
  w,
  h,
}: {
  src: string | null | undefined;
  alt: string;
  w: number;
  h: number;
}) {
  // The URL that failed, so a later flag in the same place still shows.
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  if (!src || src === failedSrc) return null;
  return (
    <Image
      src={src}
      alt={alt}
      w={w}
      h={h}
      radius="sm"
      fit="contain"
      style={{ flexShrink: 0 }}
      onError={() => setFailedSrc(src)}
    />
  );
}

function DamageDiscordPerkPromo({ redirectPath }: { redirectPath: string }) {
  const { colorScheme } = useMantineColorScheme();
  const isLight = colorScheme === "light";
  const loginUrl = getDiscordLoginUrl(redirectPath);

  return (
    <Card
      padding={0}
      radius="md"
      withBorder
      style={{
        overflow: "hidden",
        borderColor: isLight
          ? "var(--mantine-color-indigo-2)"
          : "var(--mantine-color-dark-4)",
        background: isLight
          ? "linear-gradient(145deg, rgba(99, 102, 241, 0.06) 0%, rgba(249, 115, 22, 0.08) 50%, rgba(255, 255, 255, 0.95) 100%)"
          : "linear-gradient(145deg, rgba(88, 101, 242, 0.12) 0%, rgba(249, 115, 22, 0.1) 45%, var(--mantine-color-dark-7) 100%)",
        boxShadow: isLight
          ? "0 12px 40px rgba(15, 23, 42, 0.06)"
          : "0 16px 48px rgba(0, 0, 0, 0.35)",
      }}
    >
      <Stack gap={0}>
        <Box
          px="lg"
          pt="md"
          pb="sm"
          style={{
            borderBottom: `1px solid ${isLight ? "var(--mantine-color-gray-2)" : "var(--mantine-color-dark-5)"}`,
          }}
        >
          <Group gap="sm" wrap="nowrap" align="flex-start">
            <ThemeIcon
              size={44}
              radius="md"
              variant="gradient"
              gradient={{ from: "indigo", to: "orange", deg: 125 }}
            >
              <IconCalculator size={22} stroke={1.5} />
            </ThemeIcon>
            <Stack gap="xs" style={{ flex: 1, minWidth: 0 }}>
              <div>
                <Text size="xs" tt="uppercase" fw={700} c="dimmed" lts={1.2}>
                  Discord perk
                </Text>
                <Title order={3} style={{ lineHeight: 1.25 }}>
                  Your live active wars
                </Title>
              </div>
              <Text size="sm" c="dimmed">
                Link your P&amp;W nation through Discord to open the damage
                calculator on any active war in one click.
              </Text>
            </Stack>
          </Group>
        </Box>

        <Stack px="lg" py="md" gap="sm">
          <List spacing="xs" size="sm" center>
            <List.Item
              icon={
                <ThemeIcon color="indigo" variant="light" size={26} radius="md">
                  <IconSword size={14} />
                </ThemeIcon>
              }
            >
              Presets for every war you are in right now
            </List.Item>
            <List.Item
              icon={
                <ThemeIcon color="indigo" variant="light" size={26} radius="md">
                  <IconTarget size={14} />
                </ThemeIcon>
              }
            >
              Uses the same live data as the rest of the calculator
            </List.Item>
          </List>

          <Button
            component="a"
            href={loginUrl}
            size="sm"
            fullWidth
            color="indigo"
            variant="filled"
            leftSection={<IconBrandDiscord size={18} />}
          >
            Continue with Discord
          </Button>
          <Text size="xs" c="dimmed">
            We use Discord to link your nation to this browser session.
          </Text>
        </Stack>
      </Stack>
    </Card>
  );
}

/** Signed in with Discord but no nation linked: linking, not signing in, unlocks the presets. */
function DamageLinkNationPrompt({ onLink }: { onLink: () => void }) {
  return (
    <Alert
      color="indigo"
      variant="light"
      title="Link your nation for war presets"
      icon={<IconLink size={18} />}
    >
      <Text size="sm">
        You&apos;re signed in with Discord. Link your Politics &amp; War nation to open the
        calculator on any of your active wars in one click.
      </Text>
      <Button size="xs" variant="light" color="indigo" mt="sm" onClick={onLink}>
        Link Nation
      </Button>
    </Alert>
  );
}

/** Same tints as DamageTable: Nation 1 blue / Nation 2 red columns. */
const DAMAGE_PRESET_ATTACKER_BG = "rgba(34, 139, 230, 0.12)";
const DAMAGE_PRESET_DEFENDER_BG = "rgba(250, 82, 82, 0.12)";
const DAMAGE_PRESET_ATTACKER_ACCENT = "rgb(34, 139, 230)";
const DAMAGE_PRESET_DEFENDER_ACCENT = "rgb(250, 82, 82)";

/** Flag in the unit-planner column header; falls back to first letter if missing or broken. */
function DamageNationFlagHeader({
  name,
  flagUrl,
}: {
  name: string;
  flagUrl?: string | null;
}) {
  const theme = useMantineTheme();
  const { colorScheme } = useMantineColorScheme();
  const isDark = colorScheme === "dark";
  // The URL that failed, so another nation shown here still gets its flag.
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const initial = name.trim().charAt(0).toUpperCase() || "?";
  const url = flagUrl?.trim() || null;
  const showImg = Boolean(url) && url !== failedUrl;
  const border = isDark ? theme.colors.dark[4] : theme.colors.gray[4];

  return (
    <Box
      w={120}
      h={80}
      style={{
        flexShrink: 0,
        aspectRatio: "3 / 2",
        borderRadius: theme.radius.md,
        overflow: "hidden",
        border: `1px solid ${border}`,
        backgroundColor: isDark ? theme.colors.dark[6] : theme.colors.gray[1],
      }}
    >
      {showImg ? (
        <Image
          src={url!}
          alt=""
          w={120}
          h={80}
          fit="contain"
          onError={() => setFailedUrl(url)}
        />
      ) : (
        <Center h="100%">
          <Text fz={18} fw={800} c="dimmed">
            {initial}
          </Text>
        </Center>
      )}
    </Box>
  );
}

/**
 * Prominent column title for each side: matches chart colors (blue / red) and search field labels.
 */
function DamageNationColumnHeader({
  side,
  name,
  nationId,
  flagUrl,
}: {
  side: "nation1" | "nation2";
  name: string;
  nationId: number;
  flagUrl?: string | null;
}) {
  const theme = useMantineTheme();
  const { colorScheme } = useMantineColorScheme();
  const isDark = colorScheme === "dark";
  const isBlueSide = side === "nation1";
  const accent = isDark
    ? isBlueSide
      ? theme.colors.blue[4]
      : theme.colors.red[5]
    : isBlueSide
      ? DAMAGE_PRESET_ATTACKER_ACCENT
      : DAMAGE_PRESET_DEFENDER_ACCENT;
  const badgeColor = isBlueSide ? "blue" : "red";
  const slotLabel = side === "nation1" ? "Nation 1" : "Nation 2";

  return (
    <Box
      mb="md"
      pl="md"
      style={{
        borderLeft: `4px solid ${accent}`,
      }}
    >
      <Group align="flex-start" gap="md" wrap="nowrap">
        <DamageNationFlagHeader name={name} flagUrl={flagUrl} />
        <Stack gap={6} style={{ flex: 1, minWidth: 0 }}>
          <Badge size="sm" variant="light" color={badgeColor} w="fit-content">
            {slotLabel}
          </Badge>
          <Title order={3} lineClamp={2} style={{ lineHeight: 1.2 }}>
            {name}
          </Title>
          {nationId > 0 ? (
            <Text size="xs" c="dimmed" ff="monospace">
              ID {nationId}
            </Text>
          ) : null}
        </Stack>
      </Group>
    </Box>
  );
}

/**
 * Metrics from GET /api/damage/linked-active-wars.
 * Returns NaN when missing or non-numeric (never pretend 0 is real).
 */
function linkedWarPresetProgress(w: DamageLinkedWarPreset): {
  enemyRes: number;
  yourMaps: number;
} {
  const rawRes = w.enemy_resistance;
  const rawMaps = w.your_maps;
  const toClampedOrNaN = (raw: unknown, cap: number): number => {
    if (raw === undefined || raw === null || raw === "") return Number.NaN;
    const n = Number(raw);
    if (!Number.isFinite(n)) return Number.NaN;
    return Math.min(cap, Math.max(0, n));
  };
  return {
    enemyRes: toClampedOrNaN(rawRes, 100),
    yourMaps: toClampedOrNaN(rawMaps, 12),
  };
}

function formatPresetMetric(value: number, denominator: number): string {
  if (!Number.isFinite(value)) return "—";
  return `${value}/${denominator}`;
}

function mapsProgressPercent(yourMaps: number): number | undefined {
  if (!Number.isFinite(yourMaps)) return undefined;
  return (yourMaps / 12) * 100;
}

interface DamageWarPresetsSectionProps {
  wars: DamageLinkedWarPreset[];
  isLoading: boolean;
  isError: boolean;
  error: unknown;
  onRetry: () => void;
  onSelectWar: (w: DamageLinkedWarPreset) => void;
  /** Current URL pair: Nation 1 = your nation, Nation 2 = opponent (highlights matching preset). */
  selectedNation1Id?: number | null;
  selectedNation2Id?: number | null;
}

function DamageWarPresetsSection({
  wars,
  isLoading,
  isError,
  error,
  onRetry,
  onSelectWar,
  selectedNation1Id = null,
  selectedNation2Id = null,
}: DamageWarPresetsSectionProps) {
  const { colorScheme } = useMantineColorScheme();
  const theme = useMantineTheme();
  const isDark = colorScheme === "dark";

  if (isLoading) {
    return (
      <Stack gap="xs">
        <Text size="sm" fw={600}>
          Your active wars
        </Text>
        <Group gap="xs">
          <Loader size="sm" />
          <Text size="sm" c="dimmed">
            Loading your wars…
          </Text>
        </Group>
      </Stack>
    );
  }

  if (isError) {
    const ae = toApiError(error);
    return (
      <Alert color="red" title="Couldn’t load active wars" variant="light">
        <Text size="sm">{ae.message}</Text>
        <Button variant="light" size="xs" mt="sm" onClick={() => onRetry()}>
          Try again
        </Button>
      </Alert>
    );
  }

  const canHighlightSelection =
    selectedNation1Id != null &&
    selectedNation2Id != null &&
    !Number.isNaN(selectedNation1Id) &&
    !Number.isNaN(selectedNation2Id);

  /** Ring around the card matching the current URL pair — separate from blue/red stance accent. */
  const selectedWarRing = isDark ? theme.colors.violet[4] : theme.colors.violet[6];

  return (
    <Stack gap="sm">
      <Text size="sm" fw={600}>
        Your active wars
      </Text>
      {wars.length === 0 ? (
        <Text size="sm" c="dimmed">
          No active wars right now.
        </Text>
      ) : (
        <Group gap="sm" align="stretch" wrap="wrap">
          {wars.map((w) => {
            const offensive = w.linked_stance === "offensive";
            const accent = isDark
              ? offensive
                ? theme.colors.blue[4]
                : theme.colors.red[5]
              : offensive
                ? DAMAGE_PRESET_ATTACKER_ACCENT
                : DAMAGE_PRESET_DEFENDER_ACCENT;
            const bg = isDark
              ? offensive
                ? "rgba(96, 167, 255, 0.14)"
                : "rgba(255, 130, 130, 0.12)"
              : offensive
                ? DAMAGE_PRESET_ATTACKER_BG
                : DAMAGE_PRESET_DEFENDER_BG;
            const statusColor = isDark
              ? offensive
                ? ("blue.3" as const)
                : ("red.4" as const)
              : offensive
                ? ("blue.6" as const)
                : ("red.6" as const);
            const subtleText = isDark ? ("gray.5" as const) : ("dimmed" as const);
            const allianceText = isDark ? ("gray.4" as const) : ("dimmed" as const);
            const { enemyRes, yourMaps } = linkedWarPresetProgress(w);
            const isSelected =
              canHighlightSelection &&
              w.opponent_id === selectedNation2Id &&
              (w.attacker_id === selectedNation1Id ||
                w.defender_id === selectedNation1Id);

            const progressStyles = isDark
              ? {
                  root: { backgroundColor: theme.colors.dark[5] },
                  section: {
                    backgroundColor: offensive
                      ? theme.colors.blue[4]
                      : theme.colors.red[5],
                  },
                }
              : undefined;

            const cardShadow = isSelected
              ? isDark
                ? `0 0 0 2px ${selectedWarRing}, 0 0 0 6px rgba(0, 0, 0, 0.55)`
                : `0 0 0 2px ${selectedWarRing}, 0 0 0 4px var(--mantine-color-body)`
              : isDark
                ? "0 2px 8px rgba(0, 0, 0, 0.35)"
                : undefined;

            return (
              <Paper
                key={`${w.attacker_id}-${w.defender_id}`}
                component="button"
                type="button"
                withBorder={!isDark}
                radius="md"
                p="sm"
                onClick={() => onSelectWar(w)}
                aria-label={`Open damage calculator versus ${w.opponent_name}`}
                aria-pressed={isSelected}
                style={{
                  cursor: "pointer",
                  textAlign: "left",
                  width: "100%",
                  maxWidth: 280,
                  backgroundColor: bg,
                  border: isDark
                    ? `1px solid ${theme.colors.dark[4]}`
                    : undefined,
                  borderLeft: `4px solid ${accent}`,
                  boxShadow: cardShadow,
                  transition: "box-shadow 120ms ease",
                }}
              >
                <Stack gap={6} align="stretch">
                  <Group gap="sm" wrap="nowrap" align="flex-start">
                    <PresetFlagImage
                      src={w.opponent_flag_url}
                      alt=""
                      w={28}
                      h={20}
                    />
                    <Stack gap={2} align="flex-start" style={{ minWidth: 0, flex: 1 }}>
                      <Text
                        size="10px"
                        fw={700}
                        tt="uppercase"
                        c={statusColor}
                        lts={0.6}
                      >
                        {offensive ? "Attacking" : "Defending"}
                      </Text>
                      <Text
                        size="sm"
                        fw={600}
                        lineClamp={1}
                        style={
                          isDark ? { color: theme.white } : undefined
                        }
                      >
                        vs {w.opponent_name}
                      </Text>
                      {w.opponent_alliance_name ? (
                        <Group gap={6} wrap="nowrap" style={{ minWidth: 0 }}>
                          <PresetFlagImage
                            src={w.opponent_alliance_flag_url}
                            alt=""
                            w={18}
                            h={18}
                          />
                          <Text size="xs" c={allianceText} lineClamp={1}>
                            {w.opponent_alliance_name}
                          </Text>
                        </Group>
                      ) : null}
                    </Stack>
                  </Group>
                  <Stack gap={4}>
                    <Group justify="space-between" gap="xs" wrap="nowrap">
                      <Text size="10px" c={subtleText} tt="uppercase" fw={600}>
                        Enemy resistance
                      </Text>
                      <Text size="10px" c={subtleText} ff="monospace" fw={500}>
                        {formatPresetMetric(enemyRes, 100)}
                      </Text>
                    </Group>
                    <Progress
                      value={Number.isFinite(enemyRes) ? enemyRes : 0}
                      size="xs"
                      color={offensive ? "blue" : "red"}
                      styles={progressStyles}
                    />
                    <Group justify="space-between" gap="xs" wrap="nowrap">
                      <Text size="10px" c={subtleText} tt="uppercase" fw={600}>
                        Your MAPs
                      </Text>
                      <Text size="10px" c={subtleText} ff="monospace" fw={500}>
                        {formatPresetMetric(yourMaps, 12)}
                      </Text>
                    </Group>
                    <Progress
                      value={mapsProgressPercent(yourMaps) ?? 0}
                      size="xs"
                      color={offensive ? "blue" : "red"}
                      styles={progressStyles}
                    />
                  </Stack>
                </Stack>
              </Paper>
            );
          })}
        </Group>
      )}
    </Stack>
  );
}

const retryTransientOnce = (failureCount: number, error: unknown) =>
  failureCount < 1 && isTransientApiError(error);

export function DamagePage() {
  const location = useLocation();
  const navigate = useNavigate();
  const params = new URLSearchParams(location.search);
  const rawNation1 = params.get("nation1") ?? "";
  const rawNation2 = params.get("nation2") ?? "";
  const urlNation1 = normalizeNationId(rawNation1);
  const urlNation2 = normalizeNationId(rawNation2);
  /** The loaded pair ("123-456"), or null on the start page. */
  const pairKey = urlNation1 && urlNation2 ? `${urlNation1}-${urlNation2}` : null;
  const parsedNation1 = Number(urlNation1 ?? 0);
  const parsedNation2 = Number(urlNation2 ?? 0);
  const isNarrowWarForm = useIsMobile();

  // Start page. The inputs start from the link, which may carry only one nation
  // (Raid Targets sends just nation2 when no nation of yours is loaded).
  const [inputNation1, setInputNation1] = useState(rawNation1);
  const [inputNation2, setInputNation2] = useState(rawNation2);
  const [hasTouchedNation1Input, setHasTouchedNation1Input] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [isResolvingStart, setIsResolvingStart] = useState(false);
  const startRequestRef = useRef(0);
  const [verifyModalOpen, setVerifyModalOpen] = useState(false);

  // Loaded pair.
  const [seededPairKey, setSeededPairKey] = useState<string | null>(null);
  const [calculated, setCalculated] = useState<{
    pairKey: string;
    response: DamageResponse;
  } | null>(null);
  const [isCalculating, setIsCalculating] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [isLoadingNations, setIsLoadingNations] = useState(false);
  const calculateRequestRef = useRef(0);
  const loadRequestRef = useRef(0);
  /** The user asked to reload the same pair: the next data replaces their inputs. */
  const reseedRef = useRef(false);

  const form = useForm<DamageCalculationInput>({
    initialValues: buildDefaultInputs(parsedNation1, parsedNation2),
    validate: {
      nation1: { cityInfrastructure: validateCityInfrastructure },
      nation2: { cityInfrastructure: validateCityInfrastructure },
    },
  });

  const linkedNationQuery = useLinkedNation();
  const linkedNation = linkedNationQuery.data;
  // null means signed out (401). A failed check is neither: it shows no prompt.
  const signedOut = linkedNationQuery.isSuccess && !linkedNation?.authenticated;
  const signedInUnlinked =
    linkedNationQuery.isSuccess && Boolean(linkedNation?.authenticated) && !linkedNation?.linked;
  const linkedNationId = linkedNation?.linked
    ? normalizeNationId(String(linkedNation.nation_id ?? ""))
    : undefined;
  const showLinkedWarPresets = Boolean(linkedNationId);

  const linkedWarsQuery = useQuery<DamageLinkedActiveWarsResponse>({
    queryKey: ["damage-linked-wars", linkedNationId],
    queryFn: fetchLinkedActiveWars,
    enabled: showLinkedWarPresets,
    staleTime: 120_000,
    retry: retryTransientOnce,
  });

  const onSelectLinkedWar = useCallback(
    (w: DamageLinkedWarPreset) => {
      if (!linkedNationId) return;
      navigate(`/damage?nation1=${linkedNationId}&nation2=${w.opponent_id}`);
    },
    [navigate, linkedNationId],
  );

  // Start page: fill Nation 1 with the linked nation until the user types there.
  useEffect(() => {
    if (rawNation1 || hasTouchedNation1Input || !linkedNationId) return;
    setInputNation1((current) => (current.trim() ? current : linkedNationId));
  }, [rawNation1, hasTouchedNation1Input, linkedNationId]);

  const handleStartSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const request = ++startRequestRef.current;
    setStartError(null);
    setIsResolvingStart(true);
    try {
      const resolved = await resolveNationPair(inputNation1, inputNation2);
      if (request !== startRequestRef.current) return;
      if (typeof resolved === "string") {
        setStartError(resolved);
        return;
      }
      navigate(`/damage?nation1=${resolved[0]}&nation2=${resolved[1]}`);
    } catch (err) {
      if (request === startRequestRef.current) {
        setStartError(`Couldn't search for nations: ${toApiError(err).message}`);
      }
    } finally {
      if (request === startRequestRef.current) setIsResolvingStart(false);
    }
  };

  const damageQuery = useQuery({
    queryKey: ["damage", urlNation1, urlNation2],
    queryFn: ({ signal }) => fetchDamage(parsedNation1, parsedNation2, signal),
    enabled: pairKey !== null,
    retry: retryTransientOnce,
    staleTime: 120_000,
    gcTime: 600_000,
  });
  const { data } = damageQuery;

  // A new pair: drop anything still in flight or shown for the previous one.
  useEffect(() => {
    calculateRequestRef.current += 1;
    loadRequestRef.current += 1;
    setIsCalculating(false);
    setIsLoadingNations(false);
    setFormError(null);
    setSearchError(null);
  }, [pairKey]);

  // Seed the inputs once per pair. Background refetches (every response is a new object) keep
  // the user's edits and custom result; they only refresh an untouched form, or when the user
  // reloaded the same pair.
  useEffect(() => {
    if (!pairKey || !data?.inputs) return;
    const keepEdits =
      seededPairKey === pairKey &&
      !reseedRef.current &&
      (form.isDirty() || calculated?.pairKey === pairKey);
    if (keepEdits) return;
    reseedRef.current = false;
    form.setInitialValues(data.inputs);
    form.setValues(data.inputs);
    setSeededPairKey(pairKey);
    setCalculated(null);
    setFormError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs when new data arrives
  }, [data, pairKey]);

  const handleLoadNations = async (query1: string, query2: string) => {
    const request = ++loadRequestRef.current;
    setSearchError(null);
    setIsLoadingNations(true);
    try {
      const resolved = await resolveNationPair(query1, query2);
      if (request !== loadRequestRef.current) return;
      if (typeof resolved === "string") {
        setSearchError(resolved);
        return;
      }
      const [id1, id2] = resolved;
      if (String(id1) === urlNation1 && String(id2) === urlNation2) {
        // The same nations: fetch fresh stats and start over from them.
        reseedRef.current = true;
        await damageQuery.refetch();
        return;
      }
      navigate(`/damage?nation1=${id1}&nation2=${id2}`);
    } catch (err) {
      if (request === loadRequestRef.current) {
        setSearchError(`Couldn't search for nations: ${toApiError(err).message}`);
      }
    } finally {
      if (request === loadRequestRef.current) setIsLoadingNations(false);
    }
  };

  // Always the loaded pair: the inputs below belong to it. Other nations load from the search row.
  const handleCalculate = async (values: DamageCalculationInput) => {
    if (!pairKey) return;
    const request = ++calculateRequestRef.current;
    setFormError(null);
    setIsCalculating(true);
    const payload: DamageCalculationInput = {
      ...values,
      nation1Id: parsedNation1,
      nation2Id: parsedNation2,
      nation1: { ...values.nation1, id: parsedNation1 },
      nation2: { ...values.nation2, id: parsedNation2 },
      war: {
        ...values.war,
        attackerId: Number(values.war.attackerId) || parsedNation1,
        defenderId: Number(values.war.defenderId) || parsedNation2,
      },
    };
    try {
      const response = await calculateDamage(payload);
      if (request !== calculateRequestRef.current) return;
      setCalculated({ pairKey, response });
    } catch (err) {
      if (request === calculateRequestRef.current) setFormError(toApiError(err).message);
    } finally {
      if (request === calculateRequestRef.current) setIsCalculating(false);
    }
  };

  const verifyModal = (
    <VerifyNationModal
      opened={verifyModalOpen}
      onClose={() => setVerifyModalOpen(false)}
      onVerified={() => {
        void linkedNationQuery.refetch();
      }}
    />
  );

  const presets = showLinkedWarPresets ? (
    <Paper p="md" withBorder radius="md">
      <DamageWarPresetsSection
        wars={linkedWarsQuery.data?.wars ?? []}
        isLoading={linkedWarsQuery.isLoading}
        isError={linkedWarsQuery.isError}
        error={linkedWarsQuery.error}
        onRetry={() => void linkedWarsQuery.refetch()}
        onSelectWar={onSelectLinkedWar}
        selectedNation1Id={pairKey ? parsedNation1 : null}
        selectedNation2Id={pairKey ? parsedNation2 : null}
      />
    </Paper>
  ) : null;

  if (!pairKey) {
    return (
      <Container size="xl" py="xl">
        <Stack gap="lg">
          <Title order={1}>Damage Calculator</Title>

          {signedOut ? (
            <DamageDiscordPerkPromo redirectPath={`${location.pathname}${location.search}`} />
          ) : null}
          {signedInUnlinked ? (
            <DamageLinkNationPrompt onLink={() => setVerifyModalOpen(true)} />
          ) : null}

          <Paper p="md" withBorder>
            <form onSubmit={handleStartSubmit}>
              <Stack gap="md">
                <Text size="sm" c="dimmed">
                  Enter two nations to calculate damage potential
                </Text>
                <Flex
                  direction={{ base: "column", sm: "row" }}
                  gap="sm"
                  align={{ base: "stretch", sm: "flex-end" }}
                  wrap="nowrap"
                >
                  <Box flex={{ sm: 1 }} miw={{ sm: 0 }}>
                    <NationAutocompleteField
                      placeholder="Nation 1 ID, name, or leader"
                      leftSection={<IconSearch size={16} />}
                      value={inputNation1}
                      onChange={(value) => {
                        setHasTouchedNation1Input(true);
                        setInputNation1(value);
                      }}
                    />
                  </Box>
                  <Box flex={{ sm: 1 }} miw={{ sm: 0 }}>
                    <NationAutocompleteField
                      placeholder="Nation 2 ID, name, or leader"
                      leftSection={<IconSearch size={16} />}
                      value={inputNation2}
                      onChange={setInputNation2}
                    />
                  </Box>
                  <Button
                    type="submit"
                    size="sm"
                    leftSection={<IconCalculator size={20} />}
                    loading={isResolvingStart}
                    disabled={!inputNation1.trim() || !inputNation2.trim()}
                  >
                    Calculate Damage
                  </Button>
                </Flex>
                {startError ? (
                  <Text c="red" size="sm">
                    {startError}
                  </Text>
                ) : null}
              </Stack>
            </form>
          </Paper>

          {presets}

          <Stack gap="md">
            <Title order={2}>Damage Analysis</Title>
            <Text c="dimmed">
              Enter nation IDs above to see damage calculations
            </Text>

            <DamagePageSkeleton />
          </Stack>
        </Stack>
        {verifyModal}
      </Container>
    );
  }

  // The custom result only counts for the pair it was calculated for.
  const customResult = calculated?.pairKey === pairKey ? calculated.response : null;
  const activeData = customResult ?? data ?? null;
  const formReady = Boolean(data) && seededPairKey === pairKey;
  const isPaused = damageQuery.fetchStatus === "paused";
  const loadErrorMessage = damageQuery.error
    ? toApiError(damageQuery.error).message || "An unexpected error occurred"
    : null;

  let results: ReactNode;
  if (activeData) {
    results = (
      <Stack gap="md">
        {loadErrorMessage && !customResult ? (
          <Alert color="red" variant="light" title="Couldn't refresh these nations">
            <Text size="sm">{loadErrorMessage} Showing the last loaded numbers.</Text>
            <Button
              variant="light"
              color="red"
              size="xs"
              mt="sm"
              onClick={() => void damageQuery.refetch()}
            >
              Retry
            </Button>
          </Alert>
        ) : null}
        <DamageDashboard data={activeData} />
      </Stack>
    );
  } else if (damageQuery.isPending) {
    results = (
      <Stack gap="sm">
        {isPaused ? (
          <Text size="sm" c="dimmed">
            You&apos;re offline. The calculation starts when you&apos;re back online.
          </Text>
        ) : null}
        <DamagePageSkeleton variant="results" animated={!isPaused} />
      </Stack>
    );
  } else {
    results = (
      <ErrorState
        title="Failed to load damage data"
        message={loadErrorMessage ?? "No damage data available."}
        onRetry={() => void damageQuery.refetch()}
      />
    );
  }

  let inputs: ReactNode = null;
  if (formReady && data) {
    const nation1Label = data.nations.nation1.nationName || "Nation 1";
    const nation2Label = data.nations.nation2.nationName || "Nation 2";
    const warTypeDescription = WAR_TYPE_OPTIONS.find(
      (option) => option.value === form.values.war.warType,
    )?.description;
    const warPolicyDescriptions: Record<string, string> = Object.fromEntries(
      WAR_POLICY_OPTIONS.map((option) => [option.value, option.description]),
    );
    const renderPolicyOption = ({ option }: { option: { label: string } }) => {
      const details = option as { label: string; description?: string };
      return (
        <div>
          <Text fw={600} size="sm">
            {details.label}
          </Text>
          <Text
            size="xs"
            c="dimmed"
            style={{
              whiteSpace: "normal",
              lineHeight: 1.35,
            }}
          >
            {details.description}
          </Text>
        </div>
      );
    };

    inputs = (
      <form onSubmit={form.onSubmit(handleCalculate)}>
        <Stack gap="lg">
          <Grid gutter="lg">
            {(["nation1", "nation2"] as const).map((side) => (
              <Grid.Col key={side} span={{ base: 12, md: 6 }}>
                <Paper p="md" withBorder radius="md">
                  <Stack gap="sm">
                    <DamageNationColumnHeader
                      side={side}
                      name={side === "nation1" ? nation1Label : nation2Label}
                      nationId={data.nations[side].id}
                      flagUrl={data.nations[side].flagUrl}
                    />
                    <NationUnitPlanner
                      key={`${pairKey}-${side}`}
                      form={form}
                      basePath={side}
                      initialCityCount={data.nations[side].numCities ?? 0}
                      baselineUnits={data.inputs[side]}
                    />
                    <Select
                      label="War Policy"
                      data={WAR_POLICY_OPTIONS}
                      searchable
                      allowDeselect={false}
                      maxDropdownHeight={320}
                      renderOption={renderPolicyOption}
                      {...form.getInputProps(`${side}.warpolicy`)}
                    />
                    {form.values[side].warpolicy && (
                      <Text size="xs" c="dimmed">
                        {warPolicyDescriptions[form.values[side].warpolicy]}
                      </Text>
                    )}
                    <NationDamageModifiers form={form} basePath={side} />
                  </Stack>
                </Paper>
              </Grid.Col>
            ))}
          </Grid>

          <Paper p="md" withBorder radius="md">
            <Stack gap="sm">
              <Text size="sm" fw={600}>
                War State
              </Text>
              <Select
                label="War Type"
                data={WAR_TYPE_OPTIONS}
                allowDeselect={false}
                value={form.values.war.warType}
                onChange={(value) => {
                  if (value) form.setFieldValue("war.warType", value as DamageWarType);
                }}
              />
              {warTypeDescription && (
                <Text size="xs" c="dimmed">
                  {warTypeDescription}
                </Text>
              )}
              <Text size="sm" fw={600}>
                Attacker Selection
              </Text>
              <Text size="xs" c="dimmed">
                Choose the war attacker (the nation that declared the war)
                and the war defender. This affects war type and war policy
                modifiers. It is separate from which side is making a
                specific attack in the tables below.
              </Text>
              <Box w="100%" style={{ minWidth: 0 }}>
                <SegmentedControl
                  fullWidth
                  orientation={
                    isNarrowWarForm ? "vertical" : "horizontal"
                  }
                  value={String(
                    form.values.war.attackerId || form.values.nation1Id,
                  )}
                  onChange={(value) => {
                    const attackerId = Number(value);
                    const defenderId =
                      attackerId === form.values.nation1Id
                        ? form.values.nation2Id
                        : form.values.nation1Id;
                    form.setFieldValue("war.attackerId", attackerId);
                    form.setFieldValue("war.defenderId", defenderId);
                  }}
                  data={buildNationOptions(
                    form.values.nation1Id,
                    form.values.nation2Id,
                    nation1Label,
                    nation2Label,
                  )}
                  styles={{
                    root: { minWidth: 0 },
                    label: {
                      whiteSpace: "normal",
                      textAlign: "center",
                      lineHeight: 1.35,
                      paddingBlock: 6,
                      paddingInline: 4,
                    },
                  }}
                />
              </Box>
              <Divider my="sm" />

              <Group grow>
                <Select
                  label="Air Superiority"
                  allowDeselect={false}
                  value={
                    form.values.war.airSuperiorityId
                      ? String(form.values.war.airSuperiorityId)
                      : "none"
                  }
                  onChange={(value) =>
                    form.setFieldValue(
                      "war.airSuperiorityId",
                      !value || value === "none" ? null : Number(value),
                    )
                  }
                  data={buildNationOptions(
                    form.values.nation1Id,
                    form.values.nation2Id,
                    nation1Label,
                    nation2Label,
                    true,
                  )}
                />
              </Group>

              <SimpleGrid
                cols={{ base: 1, sm: 2 }}
                spacing={{ base: "md", sm: "lg" }}
              >
                <Switch
                  label={`Fortified (${nation1Label})`}
                  description="Apply fortified modifier, causing 25% more casualties when defending."
                  checked={form.values.war.nation1Fortified}
                  onChange={(event) =>
                    form.setFieldValue(
                      "war.nation1Fortified",
                      event.currentTarget.checked,
                    )
                  }
                  styles={FORTIFIED_SWITCH_FIELD_STYLES}
                />
                <Switch
                  label={`Fortified (${nation2Label})`}
                  description="Apply fortified modifier, causing 25% more casualties when defending."
                  checked={form.values.war.nation2Fortified}
                  onChange={(event) =>
                    form.setFieldValue(
                      "war.nation2Fortified",
                      event.currentTarget.checked,
                    )
                  }
                  styles={FORTIFIED_SWITCH_FIELD_STYLES}
                />
              </SimpleGrid>
            </Stack>
          </Paper>

          {formError && (
            <Text c="red" size="sm">
              {formError}
            </Text>
          )}

          <Group justify="center">
            <Button
              type="submit"
              size="sm"
              leftSection={<IconCalculator size={20} />}
              loading={isCalculating}
              fullWidth
            >
              Recalculate Damage
            </Button>
          </Group>
        </Stack>
      </form>
    );
  } else if (data || damageQuery.isPending) {
    inputs = (
      <Paper p="md" withBorder radius="md">
        <Group gap="sm" wrap="nowrap">
          {isPaused ? null : <Loader size="sm" />}
          <Text size="sm" c="dimmed">
            {isPaused
              ? "Waiting for a connection to load nation stats…"
              : "Loading nation stats and form defaults…"}
          </Text>
        </Group>
      </Paper>
    );
  }

  return (
    <Container size="xl" py="md">
      <Stack gap="md">
        <DamageCalculatorPageHeader />

        <Paper p="lg" withBorder radius="md">
          <Stack gap="lg">
            <div>
              <Title order={3}>Damage Inputs</Title>
              <Text size="sm" c="dimmed">
                Adjust the assumptions below and re-run the calculator with
                custom inputs.
              </Text>
            </div>

            <DamageNationSearchRow
              key={pairKey}
              initialNation1={urlNation1 ?? ""}
              initialNation2={urlNation2 ?? ""}
              onLoad={(query1, query2) => void handleLoadNations(query1, query2)}
              loading={isLoadingNations}
              error={searchError}
            />

            {presets}

            {inputs}
          </Stack>
        </Paper>
        <Paper p="lg" withBorder radius="md">
          {results}
        </Paper>
      </Stack>
    </Container>
  );
}
