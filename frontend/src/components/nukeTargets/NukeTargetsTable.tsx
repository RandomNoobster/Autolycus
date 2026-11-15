import {
  useMemo,
  useState,
  useCallback,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import {
  MantineReactTable,
  useMantineReactTable,
  type MRT_ColumnDef,
  type MRT_ColumnOrderState,
  type MRT_TableInstance,
  type MRT_VisibilityState,
} from 'mantine-react-table';
import {
  Anchor,
  Badge,
  Box,
  Menu,
  Stack,
  Text,
} from '@mantine/core';
import {
  IconChartBar,
  IconExternalLink,
} from '@tabler/icons-react';
import { useNavigate, type NavigateFunction } from 'react-router-dom';

import type { NukeTarget } from '@/types';
import { MrtTableToolbarInternalActions } from '@/lib/mrtTableToolbar';
import { buildTableCsv, downloadCsv } from '@/lib/raidsCsvExport';
import {
  headerWithTooltip,
  maxOnlyFilter,
  minOnlyFilter,
  MRT_RAIDS_BODY_CELL_PAD,
  NumericMinOnlyFilterInput,
} from '@/lib/mrtRaidsTableUi';
import { formatCurrency, formatNumber } from '@/utils/format';
import { NUKE_TARGET_COLUMN_DOCS, NUKE_TARGET_COLUMN_LABELS } from '@/lib/nukeTargetsColumnDocs';

function handleSpaMenuAnchorClick(
  e: ReactMouseEvent<HTMLAnchorElement>,
  navigate: NavigateFunction,
  to: string,
  afterNavigate: () => void
) {
  if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  navigate(to);
  afterNavigate();
}

/** External links in the menu hit the same unmount issue (even with target=_blank); open explicitly. */
function handleExternalMenuLinkClick(
  e: ReactMouseEvent<HTMLAnchorElement>,
  after: () => void
) {
  if (e.type === 'auxclick' && e.button !== 1) return;
  const raw = e.currentTarget.getAttribute('href');
  if (!raw || raw === '#' || !raw.startsWith('http')) return;
  e.preventDefault();
  window.open(raw, '_blank', 'noopener,noreferrer');
  after();
}

/** "-$1.50M" style; missing values (no attacker loaded) show a dash. */
const formatMoney = (value: number | null | undefined) =>
  value == null || !Number.isFinite(value) ? '—' : formatCurrency(value, true, 2);

const formatInfra = (value: number | null | undefined) =>
  value == null || !Number.isFinite(value) ? '—' : formatNumber(Math.round(value));

const boolBadge = (on: boolean | undefined, onLabel: string) =>
  on ? (
    <Badge size="sm" color="red" variant="light">
      {onLabel}
    </Badge>
  ) : (
    <Text size="sm" c="dimmed">
      No
    </Text>
  );

/** Soft color by defender infra-taken effect relevant to nuke/missile damage. */
function defenderWarPolicyCell(policy: string | undefined) {
  const label = (policy || '').trim();
  if (!label || label === 'None') {
    return (
      <Text size="sm" c="dimmed">
        {label || '—'}
      </Text>
    );
  }
  // Moneybags: +5% infra taken from every attack (better target). Warmer tone.
  // Other policies only change ground, air, and naval battle damage.
  if (label.toUpperCase() === 'MONEYBAGS') {
    return (
      <Text size="sm" c="orange.4" fw={500}>
        {label}
      </Text>
    );
  }
  return (
    <Text size="sm" c="dimmed">
      {label}
    </Text>
  );
}

/** Export values: raw numbers for spreadsheets, positions as the table shows them. */
function nukeCsvValue(columnId: string, row: NukeTarget): unknown {
  if (columnId === 'alliancePosition') {
    const p = row.alliancePosition;
    return !p || p === 'NOALLIANCE' || p === 'Unknown' ? 'None' : p;
  }
  return (row as unknown as Record<string, unknown>)[columnId];
}

function nukeTargetsCsvFilename(): string {
  return `nuke-targets-${new Date().toISOString().slice(0, 10)}.csv`;
}

export type NukeTargetsTableProps = {
  data: NukeTarget[];
  attackerNationId?: string;
  columnVisibility: MRT_VisibilityState;
  columnOrder: MRT_ColumnOrderState;
  onColumnVisibilityChange: (
    updater: MRT_VisibilityState | ((prev: MRT_VisibilityState) => MRT_VisibilityState)
  ) => void;
  onColumnOrderChange: (
    updater: MRT_ColumnOrderState | ((prev: MRT_ColumnOrderState) => MRT_ColumnOrderState)
  ) => void;
};

export function NukeTargetsTable({
  data,
  attackerNationId,
  columnVisibility,
  columnOrder,
  onColumnVisibilityChange,
  onColumnOrderChange,
}: NukeTargetsTableProps) {
  const navigate = useNavigate();
  const [contextMenu, setContextMenu] = useState<{ nation: NukeTarget; x: number; y: number } | null>(
    null
  );

  const doc = (key: keyof typeof NUKE_TARGET_COLUMN_DOCS) =>
    headerWithTooltip(
      NUKE_TARGET_COLUMN_LABELS[key] ?? key,
      NUKE_TARGET_COLUMN_DOCS[key] ?? key
    );

  const columns = useMemo<MRT_ColumnDef<NukeTarget>[]>(
    () => [
      {
        accessorKey: 'id',
        header: NUKE_TARGET_COLUMN_LABELS.id,
        Header: () => doc('id'),
        size: 70,
        enableColumnFilter: false,
      },
      {
        accessorKey: 'nationName',
        header: NUKE_TARGET_COLUMN_LABELS.nationName,
        Header: () => doc('nationName'),
        size: 170,
        enableColumnFilter: false,
        Cell: ({ row }) => (
          <Anchor
            href={`https://politicsandwar.com/nation/id=${row.original.id}`}
            target="_blank"
            size="sm"
          >
            {row.original.nationName}
          </Anchor>
        ),
      },
      {
        accessorKey: 'leaderName',
        header: NUKE_TARGET_COLUMN_LABELS.leaderName,
        Header: () => doc('leaderName'),
        size: 130,
        enableColumnFilter: false,
      },
      {
        accessorKey: 'allianceName',
        header: NUKE_TARGET_COLUMN_LABELS.allianceName,
        Header: () => doc('allianceName'),
        size: 140,
        enableColumnFilter: false,
        Cell: ({ row }) =>
          row.original.allianceId !== '0' ? (
            <Anchor
              href={`https://politicsandwar.com/alliance/id=${row.original.allianceId}`}
              target="_blank"
              size="sm"
            >
              {row.original.allianceName}
            </Anchor>
          ) : (
            <Text size="sm" c="dimmed">
              None
            </Text>
          ),
      },
      {
        accessorKey: 'alliancePosition',
        header: NUKE_TARGET_COLUMN_LABELS.alliancePosition,
        Header: () => doc('alliancePosition'),
        size: 110,
        enableColumnFilter: false,
        Cell: ({ cell }) => {
          const value = cell.getValue<string>() || '';
          return value === 'NOALLIANCE' || value === 'Unknown' || !value
            ? 'None'
            : value.toLowerCase();
        },
      },
      {
        accessorKey: 'numCities',
        header: NUKE_TARGET_COLUMN_LABELS.numCities,
        Header: () => doc('numCities'),
        size: 90,
        filterFn: minOnlyFilter,
        Filter: NumericMinOnlyFilterInput,
      },
      {
        accessorKey: 'score',
        header: NUKE_TARGET_COLUMN_LABELS.score,
        Header: () => doc('score'),
        size: 90,
        mantineTableBodyCellProps: { align: 'right' },
        filterFn: minOnlyFilter,
        Filter: NumericMinOnlyFilterInput,
        Cell: ({ cell }) => Number(cell.getValue<number>()).toFixed(2),
      },
      {
        accessorKey: 'simNukeNet',
        header: NUKE_TARGET_COLUMN_LABELS.simNukeNet,
        Header: () => doc('simNukeNet'),
        size: 138,
        mantineTableBodyCellProps: { align: 'right' },
        filterFn: minOnlyFilter,
        Filter: NumericMinOnlyFilterInput,
        Cell: ({ cell }) => formatMoney(cell.getValue<number>()),
      },
      {
        accessorKey: 'simMissileNet',
        header: NUKE_TARGET_COLUMN_LABELS.simMissileNet,
        Header: () => doc('simMissileNet'),
        size: 138,
        mantineTableBodyCellProps: { align: 'right' },
        filterFn: minOnlyFilter,
        Filter: NumericMinOnlyFilterInput,
        Cell: ({ cell }) => formatMoney(cell.getValue<number>()),
      },
      {
        accessorKey: 'nukeDamage',
        header: NUKE_TARGET_COLUMN_LABELS.nukeDamage,
        Header: () => doc('nukeDamage'),
        size: 128,
        mantineTableBodyCellProps: { align: 'right' },
        filterFn: minOnlyFilter,
        Filter: NumericMinOnlyFilterInput,
        Cell: ({ cell }) => formatMoney(cell.getValue<number>()),
      },
      {
        accessorKey: 'nukeDamageWithoutVds',
        header: NUKE_TARGET_COLUMN_LABELS.nukeDamageWithoutVds,
        Header: () => doc('nukeDamageWithoutVds'),
        size: 150,
        mantineTableBodyCellProps: { align: 'right' },
        filterFn: minOnlyFilter,
        Filter: NumericMinOnlyFilterInput,
        Cell: ({ cell }) => formatMoney(cell.getValue<number>()),
      },
      {
        accessorKey: 'nukeNet',
        header: NUKE_TARGET_COLUMN_LABELS.nukeNet,
        Header: () => doc('nukeNet'),
        size: 138,
        mantineTableBodyCellProps: { align: 'right' },
        filterFn: minOnlyFilter,
        Filter: NumericMinOnlyFilterInput,
        Cell: ({ cell }) => formatMoney(cell.getValue<number>()),
      },
      {
        accessorKey: 'missileDamage',
        header: NUKE_TARGET_COLUMN_LABELS.missileDamage,
        Header: () => doc('missileDamage'),
        size: 132,
        mantineTableBodyCellProps: { align: 'right' },
        filterFn: minOnlyFilter,
        Filter: NumericMinOnlyFilterInput,
        Cell: ({ cell }) => formatMoney(cell.getValue<number>()),
      },
      {
        accessorKey: 'missileDamageWithoutIronDome',
        header: NUKE_TARGET_COLUMN_LABELS.missileDamageWithoutIronDome,
        Header: () => doc('missileDamageWithoutIronDome'),
        size: 158,
        mantineTableBodyCellProps: { align: 'right' },
        filterFn: minOnlyFilter,
        Filter: NumericMinOnlyFilterInput,
        Cell: ({ cell }) => formatMoney(cell.getValue<number>()),
      },
      {
        accessorKey: 'nukeInfraLost',
        header: NUKE_TARGET_COLUMN_LABELS.nukeInfraLost,
        Header: () => doc('nukeInfraLost'),
        size: 144,
        mantineTableBodyCellProps: { align: 'right' },
        filterFn: minOnlyFilter,
        Filter: NumericMinOnlyFilterInput,
        Cell: ({ cell }) => formatInfra(cell.getValue<number>()),
      },
      {
        accessorKey: 'maxInfra',
        header: NUKE_TARGET_COLUMN_LABELS.maxInfra,
        Header: () => doc('maxInfra'),
        size: 152,
        mantineTableBodyCellProps: { align: 'right' },
        filterFn: minOnlyFilter,
        Filter: NumericMinOnlyFilterInput,
        Cell: ({ cell }) => formatInfra(cell.getValue<number>()),
      },
      {
        accessorKey: 'avgInfra',
        header: NUKE_TARGET_COLUMN_LABELS.avgInfra,
        Header: () => doc('avgInfra'),
        size: 148,
        mantineTableBodyCellProps: { align: 'right' },
        filterFn: minOnlyFilter,
        Filter: NumericMinOnlyFilterInput,
        Cell: ({ cell }) => formatInfra(cell.getValue<number>()),
      },
      {
        accessorKey: 'vds',
        header: NUKE_TARGET_COLUMN_LABELS.vds,
        Header: () => doc('vds'),
        size: 82,
        enableColumnFilter: false,
        mantineTableBodyCellProps: { align: 'center' },
        Cell: ({ row }) => boolBadge(row.original.vds, 'VDS'),
      },
      {
        accessorKey: 'ironDome',
        header: NUKE_TARGET_COLUMN_LABELS.ironDome,
        Header: () => doc('ironDome'),
        size: 98,
        enableColumnFilter: false,
        mantineTableBodyCellProps: { align: 'center' },
        Cell: ({ row }) => boolBadge(row.original.ironDome, 'Dome'),
      },
      {
        accessorKey: 'falloutShelter',
        header: NUKE_TARGET_COLUMN_LABELS.falloutShelter,
        Header: () => doc('falloutShelter'),
        size: 108,
        enableColumnFilter: false,
        mantineTableBodyCellProps: { align: 'center' },
        Cell: ({ row }) => boolBadge(row.original.falloutShelter, 'Shelter'),
      },
      {
        accessorKey: 'defenderWarPolicy',
        header: NUKE_TARGET_COLUMN_LABELS.defenderWarPolicy,
        Header: () => doc('defenderWarPolicy'),
        size: 132,
        Cell: ({ row }) => defenderWarPolicyCell(row.original.defenderWarPolicy),
      },
      {
        accessorKey: 'daysInactive',
        header: NUKE_TARGET_COLUMN_LABELS.daysInactive,
        Header: () => doc('daysInactive'),
        size: 108,
        mantineTableBodyCellProps: { align: 'right' },
        filterFn: minOnlyFilter,
        Filter: NumericMinOnlyFilterInput,
      },
      {
        accessorKey: 'defSlots',
        header: NUKE_TARGET_COLUMN_LABELS.defSlots,
        Header: () => doc('defSlots'),
        size: 122,
        mantineTableBodyCellProps: { align: 'right' },
        // At most this many, like the sidebar's Defensive Wars filter.
        filterFn: maxOnlyFilter,
        filterVariant: 'select',
        mantineFilterSelectProps: {
          data: ['0', '1', '2', '3'].map((v) => ({ value: v, label: `≤ ${v}` })),
        },
      },
      {
        accessorKey: 'beigeTurns',
        header: NUKE_TARGET_COLUMN_LABELS.beigeTurns,
        Header: () => doc('beigeTurns'),
        size: 96,
        mantineTableBodyCellProps: { align: 'right' },
        filterFn: minOnlyFilter,
        Filter: NumericMinOnlyFilterInput,
      },
      {
        accessorKey: 'simNukeShots',
        header: NUKE_TARGET_COLUMN_LABELS.simNukeShots,
        Header: () => doc('simNukeShots'),
        size: 108,
        mantineTableBodyCellProps: { align: 'right' },
        enableColumnFilter: false,
      },
      {
        accessorKey: 'simMissileShots',
        header: NUKE_TARGET_COLUMN_LABELS.simMissileShots,
        Header: () => doc('simMissileShots'),
        size: 116,
        mantineTableBodyCellProps: { align: 'right' },
        enableColumnFilter: false,
      },
    ],
    []
  );

  const renderToolbarInternalActions = useCallback(
    ({ table: t }: { table: MRT_TableInstance<NukeTarget> }) => (
      <MrtTableToolbarInternalActions
        table={t}
        onExportCsv={() =>
          downloadCsv(
            nukeTargetsCsvFilename(),
            buildTableCsv(t, (column, row) => nukeCsvValue(column.id, row))
          )
        }
      />
    ),
    []
  );

  const table = useMantineReactTable({
    columns,
    data,
    enableColumnResizing: true,
    enableColumnOrdering: true,
    enableColumnDragging: false,
    enablePagination: true,
    enableStickyHeader: true,
    enableRowVirtualization: data.length > 50,
    enableColumnFilters: true,
    enableFilters: true,
    enableDensityToggle: false,
    enableFilterMatchHighlighting: false,
    globalFilterFn: 'contains',
    initialState: {
      density: 'xs',
      sorting: [{ id: 'simNukeNet', desc: true }],
      pagination: { pageSize: 25, pageIndex: 0 },
    },
    state: {
      columnVisibility,
      columnOrder,
    },
    onColumnVisibilityChange,
    onColumnOrderChange,
    mantineTableContainerProps: { style: { maxHeight: 'min(70vh, 720px)' } },
    mantineTableProps: {
      className: 'raids-table',
      style: { minWidth: '100%' },
      striped: true,
      verticalSpacing: 0,
    },
    mantineTableHeadCellProps: {
      style: { padding: '2px 4px', verticalAlign: 'bottom' },
    },
    mantineTableBodyCellProps: {
      fz: 'sm',
      style: { ...MRT_RAIDS_BODY_CELL_PAD },
    },
    mantineTableBodyRowProps: ({ row }) => ({
      onContextMenu: (event) => {
        event.preventDefault();
        setContextMenu({
          x: event.clientX,
          y: event.clientY,
          nation: row.original,
        });
      },
      style: { cursor: 'context-menu' },
    }),
    mantinePaperProps: {
      shadow: 'sm',
      radius: 'md',
      withBorder: true,
      px: { base: 'xs', sm: 'lg' },
    },
    mantineTopToolbarProps: {
      className: 'raids-mrt-top-toolbar',
    },
    mantineBottomToolbarProps: {
      className: 'raids-mrt-bottom-toolbar',
    },
    renderToolbarInternalActions,
  });

  const damageLink =
    attackerNationId && contextMenu
      ? `/damage?${new URLSearchParams({
          nation1: attackerNationId,
          nation2: String(contextMenu.nation.id),
        })}`
      : null;

  return (
    <Stack gap="md">
      <Menu
        opened={!!contextMenu}
        onClose={() => setContextMenu(null)}
        withinPortal
        position="bottom-start"
        shadow="md"
      >
        <Menu.Target>
          <Box
            style={{
              position: 'fixed',
              top: contextMenu?.y ?? -1000,
              left: contextMenu?.x ?? -1000,
              width: 1,
              height: 1,
            }}
          />
        </Menu.Target>
        <Menu.Dropdown>
          <Menu.Item
            leftSection={<IconExternalLink size={16} />}
            component="a"
            href={contextMenu ? `https://politicsandwar.com/nation/id=${contextMenu.nation.id}` : '#'}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => handleExternalMenuLinkClick(e, () => setContextMenu(null))}
            onAuxClick={(e) => handleExternalMenuLinkClick(e, () => setContextMenu(null))}
          >
            Open nation page
          </Menu.Item>
          {contextMenu && contextMenu.nation.allianceId !== '0' ? (
            <Menu.Item
              leftSection={<IconExternalLink size={16} />}
              component="a"
              href={`https://politicsandwar.com/alliance/id=${contextMenu.nation.allianceId}`}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => handleExternalMenuLinkClick(e, () => setContextMenu(null))}
            onAuxClick={(e) => handleExternalMenuLinkClick(e, () => setContextMenu(null))}
            >
              Open alliance page
            </Menu.Item>
          ) : null}
          <Menu.Item
            leftSection={<IconExternalLink size={16} />}
            component="a"
            href={
              contextMenu
                ? `https://politicsandwar.com/nation/war/declare/id=${contextMenu.nation.id}`
                : '#'
            }
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => handleExternalMenuLinkClick(e, () => setContextMenu(null))}
            onAuxClick={(e) => handleExternalMenuLinkClick(e, () => setContextMenu(null))}
          >
            Declare war (choose Attrition)
          </Menu.Item>
          {damageLink ? (
            <Menu.Item
              leftSection={<IconChartBar size={16} />}
              component="a"
              href={damageLink}
              onClick={(e) =>
                handleSpaMenuAnchorClick(e, navigate, damageLink, () => setContextMenu(null))
              }
            >
              Damage calculator vs this nation
            </Menu.Item>
          ) : null}
        </Menu.Dropdown>
      </Menu>
      <MantineReactTable table={table} />
    </Stack>
  );
}
