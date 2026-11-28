/**
 * Builds Grid Component
 *
 * Shows the best net-income build from a builds response.
 */

import type { BuildData } from '@/types';
import { BuildCard } from './BuildCard';

interface BuildsGridProps {
  builds: Record<string, BuildData>;
  showDualIncome?: boolean;
}

export function BuildsGrid({ builds, showDualIncome = false }: BuildsGridProps) {
  const netIncomeBuild = builds['net income'];
  if (!netIncomeBuild) return null;
  return <BuildCard build={netIncomeBuild} showDualIncome={showDualIncome} />;
}
