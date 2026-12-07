/**
 * Tier pool & model selection from the database (routerTier enum).
 */

import type { RouterTier } from "@prisma/client";
import prisma from "~/lib/prisma.server";
import { parseModelIdentifier } from "~/lib/ai/provider-types";
import { isLocalVllmRouting, isVllmRegistryId } from "./local-vllm";
import { areCloudProvidersEnabled } from "~/lib/ai/cloud-providers.server";
import { isCloudModelIdentifier } from "~/lib/ai/provider-types";

export type TierModelRow = {
  registryId: string;
  tier: 1 | 2 | 3;
  routerTier: RouterTier;
  estEnergyJoulesPerToken: number | null;
  averageCarbonGramsPerToken: number | null;
  supportsImages: boolean;
  supportsTools: boolean;
};

export type PickSpec =
  | {
      kind: "minTier";
      minTier: 2 | 3;
      requireTools?: boolean;
      requireImages?: boolean;
      tieBreak: "energy" | "carbon";
    }
  | {
      kind: "exactTier";
      tier: 1 | 2 | 3;
      requireTools?: boolean;
      requireImages?: boolean;
      tieBreak: "energy" | "carbon";
    };

const CACHE_TTL_MS = 10 * 1000;

type TierModelLoad = {
  generation: number;
  promise: Promise<TierModelRow[]>;
};

let cache: { rows: TierModelRow[]; expiresAt: number } | null = null;
let cacheGeneration = 0;
let loading: TierModelLoad | null = null;

export function routerTierToNum(t: RouterTier): 1 | 2 | 3 {
  if (t === "TIER_1") return 1;
  if (t === "TIER_2") return 2;
  return 3;
}

export function numToRouterTier(n: number): RouterTier | null {
  if (n === 1) return "TIER_1";
  if (n === 2) return "TIER_2";
  if (n === 3) return "TIER_3";
  return null;
}
async function loadTierRows(options?: { localVllmOnly?: boolean }): Promise<TierModelRow[]> {
  const rows = await prisma.aIModel.findMany({
    where: {
      isActive: true,
      routerTier: { not: null },
      type: "CHAT",
      provider: { isActive: true },
    },
    include: { provider: { select: { name: true } } },
  });

  const localVllmOnly = options?.localVllmOnly ?? isLocalVllmRouting();

  return rows
    .filter((r) => r.type === "CHAT")
    .map((r) => ({
      registryId: `${r.provider.name}:${r.modelId}`,
      tier: routerTierToNum(r.routerTier!),
      routerTier: r.routerTier!,
      estEnergyJoulesPerToken: r.estEnergyJoulesPerToken,
      averageCarbonGramsPerToken: r.averageCarbonGramsPerToken,
      supportsImages: r.supportsImages,
      supportsTools: r.supportsTools,
    }))
    .filter((row) => !localVllmOnly || isVllmRegistryId(row.registryId));
}

export async function getCachedTierModels(): Promise<TierModelRow[]> {
  if (cache && Date.now() < cache.expiresAt) {
    return cache.rows;
  }

  const generation = cacheGeneration;
  if (!loading || loading.generation !== generation) {
    const promise = loadTierRows()
      .then((rows) => {
        if (generation === cacheGeneration && loading?.generation === generation) {
          cache = { rows, expiresAt: Date.now() + CACHE_TTL_MS };
          loading = null;
        }
        return rows;
      })
      .catch((cause: unknown) => {
        if (generation === cacheGeneration && loading?.generation === generation) {
          loading = null;
        }
        throw cause;
      });
    loading = { generation, promise };
  }
  return loading.promise;
}

export function invalidateTierModelCache(): void {
  cacheGeneration += 1;
  cache = null;
  loading = null;
  activeChatModelCache.clear();
}

function sortKey(row: TierModelRow, tieBreak: "energy" | "carbon"): number {
  if (tieBreak === "carbon") {
    return row.averageCarbonGramsPerToken ?? Number.POSITIVE_INFINITY;
  }
  return row.estEnergyJoulesPerToken ?? Number.POSITIVE_INFINITY;
}

export function pickFromCandidates(rows: TierModelRow[], spec: PickSpec): TierModelRow | null {
  let filtered: TierModelRow[];

  if (spec.kind === "exactTier") {
    filtered = rows.filter((r) => r.tier === spec.tier);
  } else {
    filtered = rows.filter((r) => r.tier >= spec.minTier);
  }

  if (spec.requireTools) {
    filtered = filtered.filter((r) => r.supportsTools);
  }

  if (spec.requireImages) {
    filtered = filtered.filter((r) => r.supportsImages);
  }

  if (filtered.length === 0) {
    return null;
  }

  const ranked = [...filtered].sort((a, b) => {
    const ka = sortKey(a, spec.tieBreak);
    const kb = sortKey(b, spec.tieBreak);
    if (ka !== kb) {
      return ka - kb;
    }
    return a.registryId.localeCompare(b.registryId);
  });

  return ranked[0] ?? null;
}

export async function pickModelForSpec(spec: PickSpec): Promise<TierModelRow | null> {
  const [rows, cloudAllowed] = await Promise.all([
    getCachedTierModels(),
    areCloudProvidersEnabled(),
  ]);
  // #2275: Auto never routes to a cloud model while the admin switch is off.
  const allowed = cloudAllowed
    ? rows
    : rows.filter((row) => !isCloudModelIdentifier(row.registryId));
  return pickFromCandidates(allowed, spec);
}

// Holds the pending lookup too, so concurrent misses share one query.
const activeChatModelCache = new Map<string, { active: Promise<boolean>; expiresAt: number }>();

/**
 * True when `provider:modelId` is an active chat model on an active provider, tiered or not.
 * Follows the local-vLLM-only rule and the cloud switch like the tier pool, and caches
 * the database lookup for the same TTL.
 */
export async function isActiveChatModel(registryId: string): Promise<boolean> {
  if (isLocalVllmRouting() && !isVllmRegistryId(registryId)) return false;
  // #2275: a cloud model with cloud off would 403 every coding question; let the tiers answer.
  if (isCloudModelIdentifier(registryId) && !(await areCloudProvidersEnabled())) return false;
  const cached = activeChatModelCache.get(registryId);
  if (cached && Date.now() < cached.expiresAt) return cached.active;
  const parsed = parseModelIdentifier(registryId);
  if (!parsed) return false;
  const active = prisma.aIModel
    .findFirst({
      where: {
        modelId: parsed.modelId,
        isActive: true,
        type: "CHAT",
        provider: { name: parsed.providerId, isActive: true },
      },
      select: { id: true },
    })
    .then((row) => row !== null);
  activeChatModelCache.set(registryId, { active, expiresAt: Date.now() + CACHE_TTL_MS });
  // A failed lookup isn't cached, so the next call tries again.
  active.catch(() => activeChatModelCache.delete(registryId));
  return active;
}
