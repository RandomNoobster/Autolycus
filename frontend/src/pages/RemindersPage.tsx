import { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Badge,
  Box,
  Button,
  Card,
  Container,
  Group,
  List,
  Loader,
  Paper,
  Stack,
  Table,
  Text,
  TextInput,
  ThemeIcon,
  Title,
  Transition,
  VisuallyHidden,
  useMantineColorScheme,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  IconBell,
  IconBrandDiscord,
  IconClock,
  IconCloudOff,
  IconDeviceFloppy,
  IconPlus,
  IconSword,
} from '@tabler/icons-react';

import { addReminder, fetchReminders, removeReminder, updateReminderConfig } from '@/api';
import { isBackendUnreachableError, isTransientApiError, toApiError } from '@/api/errors';
import { getDiscordLoginUrl } from '@/api/auth';
import { NationIdField } from '@/components/common';
import { ReminderDeliveryCard } from '@/components/reminders';
import { useNow, usePushSubscription, useReminderDelivery } from '@/hooks';
import {
  REMINDERS_QUERY_KEY,
  REMINDER_CHANNELS_MUTATION_KEY,
  REMINDER_DELIVERY_QUERY_KEY,
  formatLocalDateTime,
  formatRelativeTime,
} from '@/lib/reminderDelivery';
import { normalizeNationId } from '@/utils/nationId';
import type { ApiError, ReminderDelivery, ReminderNation, RemindersResponse } from '@/types';

const REMINDER_ROW_ENTER_MS = 280;
/** Right after a change, re-check this often (for this long): the scheduler replans within seconds. */
const SCHEDULING_POLL_MS = 5_000;
const SCHEDULING_POLL_WINDOW_MS = 30_000;
/**
 * Otherwise refresh the list this often while the page is visible: planning can take up to about
 * 15 minutes after a turn change, exits pass, and the scheduler removes nations it can't remind about.
 */
const LIST_REFRESH_MS = 60_000;
/** Limits enforced by PUT /api/raids/reminders/config. */
const MAX_REMINDER_OFFSETS = 10;
const MAX_REMINDER_OFFSET_MINUTES = 10_080;

const retryTransientOnce = (failureCount: number, error: unknown) =>
  failureCount < 1 && isTransientApiError(error);

function isProtected(reminder: ReminderNation): boolean {
  return reminder.beigeTurns > 0 || reminder.vacationModeTurns > 0;
}

function TimeCell({ iso, now }: { iso: string; now: number }) {
  return (
    <Stack gap={0}>
      <Text size="sm">{formatLocalDateTime(iso) || iso}</Text>
      <Text size="xs" c="dimmed">
        {formatRelativeTime(iso, now)}
      </Text>
    </Stack>
  );
}

function ScheduleNote({ children, title }: { children: string; title?: string }) {
  return (
    <Text size="sm" c="dimmed" title={title}>
      {children}
    </Text>
  );
}

/**
 * The API leaves `nextReminderAt` empty both before the scheduler has planned a nation and once
 * nothing is left to send for its exit, so the exit time and turns tell the cases apart.
 */
function NextReminderCell({ reminder, now }: { reminder: ReminderNation; now: number }) {
  if (reminder.nextReminderAt) return <TimeCell iso={reminder.nextReminderAt} now={now} />;
  if (reminder.exitAt) {
    return (
      <ScheduleNote title="Every lead time for this exit has already passed or been sent.">
        No more reminders before exit
      </ScheduleNote>
    );
  }
  if (isProtected(reminder)) return <ScheduleNote>Scheduling…</ScheduleNote>;
  return <ScheduleNote>—</ScheduleNote>;
}

function ExitCell({ reminder, now }: { reminder: ReminderNation; now: number }) {
  if (reminder.exitAt) return <TimeCell iso={reminder.exitAt} now={now} />;
  if (isProtected(reminder)) return <ScheduleNote>Scheduling…</ScheduleNote>;
  return (
    <ScheduleNote title="There's no exit to remind you about; the reminder is removed at the next check.">
      Not in beige or vacation mode
    </ScheduleNote>
  );
}

function ReminderTableRow({
  reminder,
  now,
  animateEnter,
  removePending,
  onRemove,
  onEnterAnimationEnd,
}: {
  reminder: ReminderNation;
  now: number;
  animateEnter: boolean;
  removePending: boolean;
  onRemove: () => void;
  onEnterAnimationEnd: () => void;
}) {
  const [mounted, setMounted] = useState(!animateEnter);

  useEffect(() => {
    if (!animateEnter) return;
    const id = requestAnimationFrame(() => setMounted(true));
    return () => cancelAnimationFrame(id);
  }, [animateEnter]);

  return (
    <Transition
      keepMounted
      mounted={mounted}
      transition="fade-up"
      duration={REMINDER_ROW_ENTER_MS}
      timingFunction="cubic-bezier(0.4, 0, 0.2, 1)"
      onEntered={() => {
        if (animateEnter) onEnterAnimationEnd();
      }}
    >
      {(styles) => (
        <Table.Tr style={styles}>
          <Table.Td>
            <a href={`https://politicsandwar.com/nation/id=${reminder.nationId}`} target="_blank" rel="noreferrer">
              {reminder.nationName} ({reminder.nationId})
            </a>
          </Table.Td>
          <Table.Td>{reminder.leaderName}</Table.Td>
          <Table.Td>
            <NextReminderCell reminder={reminder} now={now} />
          </Table.Td>
          <Table.Td>
            <ExitCell reminder={reminder} now={now} />
          </Table.Td>
          <Table.Td>{reminder.beigeTurns}</Table.Td>
          <Table.Td>{reminder.vacationModeTurns}</Table.Td>
          <Table.Td>
            <Button
              size="xs"
              variant="light"
              color="red"
              loading={removePending}
              onClick={onRemove}
              aria-label={`Delete the reminder for ${reminder.nationName}`}
            >
              Delete
            </Button>
          </Table.Td>
        </Table.Tr>
      )}
    </Transition>
  );
}

function isDiscordSignInNeeded(error: ApiError): boolean {
  if (error.code === 'AUTH_REQUIRED' || error.code === 'TOKEN_MISSING') return true;
  const msg = (error.message || '').toLowerCase();
  return msg.includes('discord') && (msg.includes('sign in') || msg.includes('log in'));
}

/** Canonical display/storage order: furthest before exit → closest (descending minutes). */
function sortReminderOffsets(minutes: number[]): number[] {
  return [...minutes].sort((a, b) => b - a);
}

function formatOffsetConfig(minutes: number[]): string {
  return sortReminderOffsets(minutes).join(', ');
}

function parseOffsetList(raw: string): number[] | null {
  const tokens = raw
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);
  if (!tokens.length) return null;
  const values = tokens.map((token) => Number(token));
  if (values.some((v) => !Number.isInteger(v) || v <= 0 || v > MAX_REMINDER_OFFSET_MINUTES)) return null;
  const unique = Array.from(new Set(values));
  if (unique.length > MAX_REMINDER_OFFSETS) return null;
  return sortReminderOffsets(unique);
}

function minutePhrase(n: number): string {
  return n === 1 ? '1 minute' : `${n} minutes`;
}

/** e.g. "60 minutes and 30 minutes before exit" */
function formatOffsetsHumanReadable(minutes: number[]): string {
  const sorted = sortReminderOffsets(minutes);
  if (sorted.length === 0) return '';
  const parts = sorted.map(minutePhrase);
  if (parts.length === 1) return `${parts[0]} before exit`;
  if (parts.length === 2) return `${parts[0]} and ${parts[1]} before exit`;
  return `${parts.slice(0, -1).join(', ')}, and ${parts[parts.length - 1]} before exit`;
}

function RemindersApiUnavailable({
  message,
  onRetry,
}: {
  message: string;
  onRetry: () => void;
}) {
  return (
    <Container size="xl" py="xl">
      <Alert
        icon={<IconCloudOff size={22} />}
        title="API unavailable"
        color="red"
        variant="light"
        radius="md"
      >
        <Stack gap="md">
          <Text size="sm">
            {message}
          </Text>
          <Text size="xs" c="dimmed">
            {import.meta.env.DEV
              ? 'This is not a sign-in problem — the app cannot talk to the Autolycus server. If you run API and frontend separately, start the Flask (or Docker) backend first.'
              : "This is not a sign-in problem — the Autolycus server can't be reached right now. Try again in a minute."}
          </Text>
          <Button variant="filled" color="red" onClick={onRetry}>
            Try again
          </Button>
        </Stack>
      </Alert>
    </Container>
  );
}

function RemindersSignInPromo() {
  const { colorScheme } = useMantineColorScheme();
  const isLight = colorScheme === 'light';
  const loginUrl = getDiscordLoginUrl('/reminders');

  return (
    <Container size="md" py="xl">
      <Card
        padding={0}
        radius="lg"
        withBorder
        style={{
          overflow: 'hidden',
          borderColor: isLight ? 'var(--mantine-color-indigo-2)' : 'var(--mantine-color-dark-4)',
          background: isLight
            ? 'linear-gradient(145deg, rgba(99, 102, 241, 0.06) 0%, rgba(249, 115, 22, 0.08) 50%, rgba(255, 255, 255, 0.95) 100%)'
            : 'linear-gradient(145deg, rgba(88, 101, 242, 0.12) 0%, rgba(249, 115, 22, 0.1) 45%, var(--mantine-color-dark-7) 100%)',
          boxShadow: isLight
            ? '0 20px 50px rgba(15, 23, 42, 0.08)'
            : '0 24px 60px rgba(0, 0, 0, 0.45)',
        }}
      >
        <Stack gap={0}>
          <Box
            px="xl"
            pt="xl"
            pb="md"
            style={{
              borderBottom: `1px solid ${isLight ? 'var(--mantine-color-gray-2)' : 'var(--mantine-color-dark-5)'}`,
            }}
          >
            <Group justify="space-between" align="flex-start" wrap="nowrap" gap="md">
              <Stack gap="xs" style={{ flex: 1, minWidth: 0 }}>
                <Group gap="sm">
                  <ThemeIcon
                    size={52}
                    radius="md"
                    variant="gradient"
                    gradient={{ from: 'indigo', to: 'orange', deg: 125 }}
                  >
                    <IconBell size={28} stroke={1.5} />
                  </ThemeIcon>
                  <div>
                    <Text size="xs" tt="uppercase" fw={700} c="dimmed" lts={1.2}>
                      Discord perk
                    </Text>
                    <Title order={2} style={{ lineHeight: 1.2 }}>
                      Beige exit reminders
                    </Title>
                  </div>
                </Group>
                <Text size="md" c="dimmed" maw={480}>
                  Get a Discord DM or browser notification before nations leave beige or vacation mode. Pick your lead
                  times, manage targets from here or the raids table — same settings as the bot.
                </Text>
              </Stack>
            </Group>
          </Box>

          <Stack px="xl" py="lg" gap="lg">
            <List spacing="sm" size="sm" center>
              <List.Item
                icon={
                  <ThemeIcon color="indigo" variant="light" size={28} radius="md">
                    <IconClock size={16} />
                  </ThemeIcon>
                }
              >
                Choose multiple alert offsets (minutes before exit)
              </List.Item>
              <List.Item
                icon={
                  <ThemeIcon color="indigo" variant="light" size={28} radius="md">
                    <IconBell size={16} />
                  </ThemeIcon>
                }
              >
                Add or remove nations from one place
              </List.Item>
              <List.Item
                icon={
                  <ThemeIcon color="indigo" variant="light" size={28} radius="md">
                    <IconSword size={16} />
                  </ThemeIcon>
                }
              >
                Toggle reminders from the Raid Targets table too
              </List.Item>
            </List>

            <Button
              component="a"
              href={loginUrl}
              size="md"
              fullWidth
              color="indigo"
              variant="filled"
              leftSection={<IconBrandDiscord size={20} />}
            >
              Continue with Discord
            </Button>
            <Text size="xs" c="dimmed">
              We use Discord only to know which account owns your reminders.
            </Text>
          </Stack>
        </Stack>
      </Card>
    </Container>
  );
}

export function RemindersPage() {
  const queryClient = useQueryClient();
  /** Lead times as typed; null shows the saved ones. */
  const [offsetDraft, setOffsetDraft] = useState<string | null>(null);
  const [addError, setAddError] = useState<string | null>(null);
  /** Bumped after a successful add, so the nation field starts empty again. */
  const [addFieldKey, setAddFieldKey] = useState(0);
  const [lastAddedNationId, setLastAddedNationId] = useState<number | null>(null);
  /** When the user last added a nation or saved timing: the scheduler replans right after. */
  const [lastChangeAt, setLastChangeAt] = useState<number | null>(null);
  const now = useNow();

  const remindersQuery = useQuery({
    queryKey: REMINDERS_QUERY_KEY,
    queryFn: async (): Promise<RemindersResponse> => {
      const startedAt = Date.now();
      const res = await fetchReminders();
      // Each list carries the newest delivery status, e.g. the problem for a reminder the
      // scheduler just removed. It doesn't replace one that arrived later, or a channel change
      // that is still saving.
      const deliveryState = queryClient.getQueryState(REMINDER_DELIVERY_QUERY_KEY);
      const channelsSaving = queryClient.isMutating({ mutationKey: REMINDER_CHANNELS_MUTATION_KEY }) > 0;
      if (res.delivery && !channelsSaving && (deliveryState?.dataUpdatedAt ?? 0) <= startedAt) {
        queryClient.setQueryData<ReminderDelivery>(REMINDER_DELIVERY_QUERY_KEY, res.delivery);
      }
      return res;
    },
    retry: retryTransientOnce,
    staleTime: 30_000,
    refetchOnWindowFocus: true,
    refetchInterval: () =>
      lastChangeAt !== null && Date.now() - lastChangeAt < SCHEDULING_POLL_WINDOW_MS
        ? SCHEDULING_POLL_MS
        : LIST_REFRESH_MS,
  });

  const remindersError = remindersQuery.error ? toApiError(remindersQuery.error) : null;
  const signInNeeded = remindersError !== null && isDiscordSignInNeeded(remindersError);
  // Signed in once the list loaded; a failed refresh keeps the page (and these hooks) running.
  const signedIn = Boolean(remindersQuery.data) && !signInNeeded;
  const deliveryQuery = useReminderDelivery({ enabled: signedIn });
  const push = usePushSubscription({ enabled: signedIn });

  const syncRaidsAndReminders = async () => {
    await Promise.all([
      // Exact: the delivery status comes with the list (and was just set from the response).
      queryClient.invalidateQueries({ queryKey: REMINDERS_QUERY_KEY, exact: true }),
      queryClient.invalidateQueries({ queryKey: ['raids'] }),
    ]);
  };

  const applyDelivery = (delivery: ReminderDelivery | undefined) => {
    if (delivery) queryClient.setQueryData<ReminderDelivery>(REMINDER_DELIVERY_QUERY_KEY, delivery);
  };

  const addMutation = useMutation({
    mutationFn: (nationId: number) => addReminder({ nationId }),
    onMutate: (nationId: number) => ({
      alreadyListed: Boolean(remindersQuery.data?.reminders.some((r) => r.nationId === nationId)),
    }),
    onSuccess: async (data, nationId, context) => {
      if (context?.alreadyListed) {
        notifications.show({ title: 'Already on your list', message: data.message, color: 'blue' });
      } else {
        notifications.show({ title: 'Reminder added', message: 'Target was added to beige reminders.', color: 'green' });
        setLastAddedNationId(nationId);
      }
      if (data.testDm) {
        notifications.show({
          title: 'Sending you a test DM to check delivery',
          message: 'Click Got it in the DM from Autolycus when it arrives.',
          color: 'blue',
        });
      }
      applyDelivery(data.delivery);
      setAddFieldKey((key) => key + 1);
      setLastChangeAt(Date.now());
      await syncRaidsAndReminders();
    },
    onError: (error: ApiError) => {
      notifications.show({ title: 'Add failed', message: error.message, color: 'red' });
    },
  });

  const removeMutation = useMutation({
    mutationFn: (nationId: number) => removeReminder(nationId),
    onSuccess: async (data) => {
      notifications.show({ title: 'Reminder removed', message: 'Target was removed from beige reminders.', color: 'blue' });
      applyDelivery(data.delivery);
      await syncRaidsAndReminders();
    },
    onError: (error: ApiError) => {
      notifications.show({ title: 'Delete failed', message: error.message, color: 'red' });
    },
  });

  const updateConfigMutation = useMutation({
    mutationFn: (beigeAlertConfig: number[]) => updateReminderConfig({ beigeAlertConfig }),
    onSuccess: async (res) => {
      const ordered = sortReminderOffsets(res.beigeAlertConfig);
      // Back to showing the saved list.
      setOffsetDraft(null);
      notifications.show({
        title: 'Timing saved',
        message: `Reminders will trigger ${ordered.join(', ')} minutes before beige/VM exit.`,
        color: 'green',
      });
      setLastChangeAt(Date.now());
      await syncRaidsAndReminders();
    },
    onError: (error: ApiError) => {
      notifications.show({ title: 'Save failed', message: error.message, color: 'red' });
    },
  });

  const savedOffsets = useMemo(
    () => sortReminderOffsets(remindersQuery.data?.beigeAlertConfig ?? [15]),
    [remindersQuery.data?.beigeAlertConfig],
  );
  const savedOffsetsText = formatOffsetConfig(savedOffsets);
  const offsetValue = offsetDraft ?? savedOffsetsText;

  const timingPreview = useMemo(() => {
    const draft = parseOffsetList(offsetValue);
    if (draft && formatOffsetConfig(draft) !== savedOffsetsText) {
      return { label: 'Preview' as const, human: formatOffsetsHumanReadable(draft) };
    }
    return { label: 'Saved' as const, human: formatOffsetsHumanReadable(savedOffsets) };
  }, [offsetValue, savedOffsets, savedOffsetsText]);

  if (remindersQuery.isPending) {
    return (
      <Container size="xl" py="xl">
        <Stack align="center" gap="xs">
          {remindersQuery.fetchStatus === 'paused' ? (
            <Text size="sm" c="dimmed">
              You&apos;re offline. Your reminders load when you&apos;re back online.
            </Text>
          ) : (
            <Loader />
          )}
        </Stack>
      </Container>
    );
  }

  if (signInNeeded) {
    return <RemindersSignInPromo />;
  }

  if (!remindersQuery.data) {
    const error = remindersError ?? toApiError(new Error('Something went wrong.'));
    if (isBackendUnreachableError(error)) {
      return (
        <RemindersApiUnavailable
          message={error.message}
          onRetry={() => void remindersQuery.refetch()}
        />
      );
    }
    return (
      <Container size="xl" py="xl">
        <Alert icon={<IconBell size={20} />} title="Could not load reminders" color="orange" variant="light" radius="md">
          <Stack gap="sm">
            <Text size="sm" c="dimmed">
              Something went wrong on our side or your session expired.
            </Text>
            <Text size="sm">{error.message}</Text>
            <Group>
              <Button variant="light" color="orange" onClick={() => void remindersQuery.refetch()}>
                Try again
              </Button>
              <Button
                component="a"
                href={getDiscordLoginUrl('/reminders')}
                variant="subtle"
                leftSection={<IconBrandDiscord size={18} />}
              >
                Sign in with Discord
              </Button>
            </Group>
          </Stack>
        </Alert>
      </Container>
    );
  }

  const reminders = remindersQuery.data.reminders;
  const delivery = deliveryQuery.data ?? remindersQuery.data.delivery;

  return (
    <Container size="xl" py="xl">
      <Stack gap="xl">
        <Group justify="space-between" align="flex-start" wrap="wrap" gap="md">
          <div>
            <Title order={1}>Beige Reminders</Title>
            <Text c="dimmed" mt="xs" maw={720}>
              Get a Discord DM or browser notification before targets leave beige or vacation mode. Choose how reminders
              reach you and set lead times below; manage nations here or from the raid targets table.
            </Text>
          </div>
          <Badge variant="light" size="lg">
            {reminders.length} active
          </Badge>
        </Group>

        {remindersError ? (
          <Alert color="orange" variant="light" radius="md" title="Couldn't refresh your reminders">
            <Group gap="sm" wrap="wrap">
              <Text size="sm">
                {remindersError.message} Showing the last loaded list.
              </Text>
              <Button size="xs" variant="light" color="orange" onClick={() => void remindersQuery.refetch()}>
                Try again
              </Button>
            </Group>
          </Alert>
        ) : null}

        <ReminderDeliveryCard
          delivery={delivery}
          loading={deliveryQuery.isLoading}
          error={deliveryQuery.error ?? null}
          onRetry={() => void deliveryQuery.refetch()}
          push={push}
        />

        <Paper p="lg" withBorder radius="md">
          <Stack gap="lg">
            <div>
              <Title order={3}>Timing</Title>
              <Text size="sm" c="dimmed" mt="xs">
                For each nation on your active reminders list, you get a reminder at the times you set below, by Discord
                DM, browser notification, or both (see Delivery above).
              </Text>
            </div>
            <Stack gap="xs">
              <Text size="sm" c="dimmed">
                You can enter a{' '}
                <Text component="span" fw={600} c="var(--mantine-color-text)">
                  comma-separated list
                </Text>{' '}
                of integers. Each value in the list is how many minutes{' '}
                <Text component="span" fw={600} c="var(--mantine-color-text)">
                  before a nation is expected to leave beige or vacation mode
                </Text>{' '}
                you want a reminder. Example{' '}
                <Text component="span" ff="monospace" size="sm">
                  60, 30, 15
                </Text>{' '}
                → means you get three reminders: one hour, 30 minutes, and 15 minutes before exit.{' '}
                <Text component="span" fw={600} c="var(--mantine-color-text)">
                  One number is enough,
                </Text>{' '}
                 e.g.{' '}
                <Text component="span" ff="monospace" size="sm">
                  15
                </Text>{' '}
                for a single 15-minute warning.
              </Text>
            </Stack>
            <TextInput
              label="Reminder lead times"
              description="Up to 10 values, each from 1 to 10080 minutes (7 days). Spaces around commas are fine."
              placeholder="e.g. 60, 30, 15"
              value={offsetValue}
              onChange={(e) => setOffsetDraft(e.currentTarget.value)}
            />
            <Group>
              <Button
                loading={updateConfigMutation.isPending}
                leftSection={<IconDeviceFloppy size={18} stroke={1.5} />}
                onClick={() => {
                  const parsed = parseOffsetList(offsetValue);
                  if (!parsed) {
                    notifications.show({
                      title: 'Invalid timing',
                      message: 'Enter up to 10 whole numbers of minutes, each from 1 to 10080, separated by commas.',
                      color: 'red',
                    });
                    return;
                  }
                  updateConfigMutation.mutate(parsed);
                }}
              >
                Save timing
              </Button>
              <Text size="sm" c="dimmed">
                {timingPreview.label}: {timingPreview.human}
              </Text>
            </Group>
          </Stack>
        </Paper>

        <Paper p="lg" withBorder radius="md">
          <Stack gap="lg">
            <Title order={3}>Add reminder</Title>
            <NationIdField
              key={addFieldKey}
              label="Nation"
              placeholder="Nation ID or link to a nation"
              value=""
              onEdit={() => setAddError(null)}
              onSubmit={(raw) => {
                const nationId = normalizeNationId(raw);
                if (!nationId) {
                  setAddError('Enter a nation ID or a link to a nation.');
                  return;
                }
                setAddError(null);
                addMutation.mutate(Number(nationId));
              }}
              buttonLabel="Add"
              buttonIcon={<IconPlus size={18} stroke={1.5} />}
              loading={addMutation.isPending}
              errorMessage={addError}
            />
          </Stack>
        </Paper>

        <Paper p="lg" withBorder radius="md">
          <Stack gap="lg">
            <Title order={3}>Active reminders</Title>
            {reminders.length === 0 ? (
              <Text c="dimmed" size="sm">No active reminders yet. Add one above or from the raids page.</Text>
            ) : (
              <Box maw="100%" style={{ overflowX: 'auto', WebkitOverflowScrolling: 'touch' }}>
                <Table striped highlightOnHover withTableBorder style={{ minWidth: 'max-content' }}>
                  <Table.Thead>
                    <Table.Tr>
                      <Table.Th>Nation</Table.Th>
                      <Table.Th>Leader</Table.Th>
                      <Table.Th>Next reminder</Table.Th>
                      <Table.Th>Leaves beige/VM</Table.Th>
                      <Table.Th>Beige turns</Table.Th>
                      <Table.Th>VM turns</Table.Th>
                      <Table.Th>
                        <VisuallyHidden>Actions</VisuallyHidden>
                      </Table.Th>
                    </Table.Tr>
                  </Table.Thead>
                  <Table.Tbody>
                    {reminders.map((reminder) => (
                      <ReminderTableRow
                        key={reminder.nationId}
                        reminder={reminder}
                        now={now}
                        animateEnter={reminder.nationId === lastAddedNationId}
                        removePending={removeMutation.isPending && removeMutation.variables === reminder.nationId}
                        onRemove={() => removeMutation.mutate(reminder.nationId)}
                        onEnterAnimationEnd={() => {
                          setLastAddedNationId((id) => (id === reminder.nationId ? null : id));
                        }}
                      />
                    ))}
                  </Table.Tbody>
                </Table>
              </Box>
            )}
          </Stack>
        </Paper>
      </Stack>
    </Container>
  );
}
