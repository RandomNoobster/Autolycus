/**
 * Damage API Functions
 */

import { apiGet, apiPost, withQuery } from './client';
import type {
  DamageCalculationInput,
  DamageLinkedActiveWarsResponse,
  DamageResponse,
} from '@/types';

/**
 * Fetch damage calculator data.
 *
 * @param nation1Id - First nation ID
 * @param nation2Id - Second nation ID
 * @returns DamageResponse with attack analysis
 */
export function fetchDamage(
  nation1Id: number,
  nation2Id: number,
  signal?: AbortSignal
): Promise<DamageResponse> {
  return apiGet<DamageResponse>(
    withQuery('/api/damage/', { nation1: nation1Id, nation2: nation2Id }),
    signal
  );
}

/**
 * Calculate damage using custom inputs.
 */
export function calculateDamage(
  input: DamageCalculationInput
): Promise<DamageResponse> {
  return apiPost<DamageResponse, DamageCalculationInput>('/api/damage/calculate', input);
}

/** Active wars for the Discord-linked nation (session cookie). */
export function fetchLinkedActiveWars(): Promise<DamageLinkedActiveWarsResponse> {
  return apiGet<DamageLinkedActiveWarsResponse>('/api/damage/linked-active-wars');
}

export interface NationSearchResult {
  value: string;
  label: string;
  id: string;
  nationName: string;
  leaderName: string;
}

export function searchNations(
  query: string,
  limit: number = 10,
  signal?: AbortSignal
): Promise<NationSearchResult[]> {
  return apiGet<NationSearchResult[]>(
    withQuery('/api/damage/nations/search', { q: query, limit }),
    signal
  );
}
