/**
 * Damage Dashboard Component
 *
 * Full dashboard layout with chart and tables for damage analysis.
 */

import { memo, useMemo } from 'react';
import { Stack, Text, Paper, Tabs } from '@mantine/core';

import type { AttackStats, ChartConfig, DamageResponse } from '@/types';
import { DamageChart } from './DamageChart';
import { DamageTable } from './DamageTable';
import { ScenarioAttackHeading } from './ScenarioAttackHeading';

const SCENARIO_MODES = [
  {
    value: 'attack',
    label: 'Per Attack',
    description:
      'Compare direct damage per attack. Best for quick baseline comparisons.',
  },
  {
    value: 'resistance',
    label: 'Per Resistance',
    description:
      "Damage per resistance reduced. Useful for maximizing damage without beiging. This takes into account your chance of winning the attack; if you lose an attack, you still deal damage but you don't reduce the opponent's resistance. Attacks that can't reduce resistance show —.",
  },
  {
    value: 'map',
    label: 'Per MAP',
    description:
      "Damage per MAP spent. Useful when MAPs, not resistance, are what limits you, for example when you can't win the attacks that reduce resistance.",
  },
] as const;

type ScenarioMode = (typeof SCENARIO_MODES)[number]['value'];

/** Each scenario with its form slots (nation 1 blue, nation 2 red, even for the same nation). */
const SCENARIOS = [
  { key: 'nation1Attacks', attackerSlot: 'nation1', defenderSlot: 'nation2' },
  { key: 'nation2Attacks', attackerSlot: 'nation2', defenderSlot: 'nation1' },
] as const;

type AttackerStatsBundle =
  DamageResponse['scenarios']['nation1Attacks']['attacker']['stats'];

/** The API zero-fills per-resistance rows for attacks that remove no resistance. */
function isZeroFilled(row: AttackStats): boolean {
  return (
    row.netDamage === 0 &&
    row.damageDealt === 0 &&
    row.damageReceived === 0 &&
    row.gasConsumed === 0 &&
    row.munConsumed === 0 &&
    row.steelConsumed === 0 &&
    row.alumConsumed === 0 &&
    row.uraniumConsumed === 0 &&
    row.foodConsumed === 0 &&
    row.moneyUsed === 0 &&
    row.infraDestroyed === 0
  );
}

function getStatsForMode(stats: AttackerStatsBundle, mode: ScenarioMode): AttackStats[] {
  if (mode === 'resistance') {
    return stats.perResistance.map((row) =>
      isZeroFilled(row) ? { ...row, unavailable: true } : row,
    );
  }
  if (mode === 'map') return stats.perMap;
  return stats.perAttack;
}

function buildChartDataForMode(data: DamageResponse, mode: ScenarioMode): ChartConfig {
  const { scenarios } = data;
  const nation1Name = scenarios.nation1Attacks.attacker.info.nationName;
  const nation2Name = scenarios.nation2Attacks.attacker.info.nationName;
  const sameName = nation1Name === nation2Name;
  const nation1Stats = getStatsForMode(scenarios.nation1Attacks.attacker.stats, mode);
  const nation2Stats = getStatsForMode(scenarios.nation2Attacks.attacker.stats, mode);
  const nation2Lookup = new Map(nation2Stats.map((row) => [row.attackType, row]));
  const netValue = (row: AttackStats | undefined) =>
    row && !row.unavailable ? row.netDamage : null;

  // Keyed by slot, not by name: a nation can be compared with itself.
  const rows = nation1Stats.map((row) => ({
    attackType: row.label,
    nation1: netValue(row),
    nation2: netValue(nation2Lookup.get(row.attackType)),
  }));

  return {
    data: rows,
    series: [
      { name: 'nation1', label: sameName ? `${nation1Name} (Nation 1)` : nation1Name, color: 'blue.6' },
      { name: 'nation2', label: sameName ? `${nation2Name} (Nation 2)` : nation2Name, color: 'red.6' },
    ],
  };
}

interface DamageDashboardProps {
  data: DamageResponse;
}

function DamageDashboardComponent({ data }: DamageDashboardProps) {
  const { scenarios } = data;

  const chartByMode = useMemo(
    () => ({
      attack: buildChartDataForMode(data, 'attack'),
      resistance: buildChartDataForMode(data, 'resistance'),
      map: buildChartDataForMode(data, 'map'),
    }),
    [data],
  );

  return (
    <Stack gap="lg">
      <Text size="sm" c="dimmed">
        Use the tabs to switch between per-attack (default), per-resistance, and per-MAP
        views. Positive net damage is better; negative means the opponent would do more damage.
      </Text>

      <Tabs defaultValue="attack" keepMounted={false}>
        <Tabs.List>
          {SCENARIO_MODES.map((mode) => (
            <Tabs.Tab key={mode.value} value={mode.value}>
              {mode.label}
            </Tabs.Tab>
          ))}
        </Tabs.List>

        {SCENARIO_MODES.map((mode) => (
          <Tabs.Panel key={mode.value} value={mode.value}>
            <Stack gap="lg" mt="md">
              <Text size="sm" c="dimmed">
                {mode.description}
              </Text>
              <DamageChart
                data={chartByMode[mode.value]}
                title={`Net Damage Comparison (${mode.label})`}
              />

              {SCENARIOS.map(({ key, attackerSlot, defenderSlot }) => {
                const scenario = scenarios[key];
                return (
                  <Paper key={key} shadow="sm" p="lg" radius="md" withBorder>
                    <ScenarioAttackHeading
                      attacker={scenario.attacker.info}
                      defender={scenario.defender.info}
                      attackerSlot={attackerSlot}
                      defenderSlot={defenderSlot}
                    />
                    <DamageTable
                      attackerName={scenario.attacker.info.nationName}
                      defenderName={scenario.defender.info.nationName}
                      attackerSlot={attackerSlot}
                      defenderSlot={defenderSlot}
                      attackerData={getStatsForMode(scenario.attacker.stats, mode.value)}
                      defenderData={getStatsForMode(scenario.defender.stats, mode.value)}
                    />
                  </Paper>
                );
              })}
            </Stack>
          </Tabs.Panel>
        ))}
      </Tabs>
    </Stack>
  );
}

export const DamageDashboard = memo(
  DamageDashboardComponent,
  (prev, next) => prev.data === next.data,
);
