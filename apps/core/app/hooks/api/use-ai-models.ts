import { useCallback, useEffect, useRef, useState } from "react";

import { apiFetch } from "~/hooks/api/config";
import {
  initialPaginationState,
  paginationQuery,
  type PaginatedResponse,
  type PaginationState,
} from "~/hooks/api/pagination";
import type { ModelFormData } from "~/components/admin/model-form-dialog";
import type { AIModel } from "~/hooks/api/types";

const SEARCH_DEBOUNCE_MS = 300;

/**
 * Server-paginated AI model list (#1041).
 *
 * Search and the provider filter are query params, not client-side array
 * filters — filtering the loaded page would only ever search that page.
 */
export function useAiModels() {
  const [pagination, setPagination] = useState<PaginationState>(initialPaginationState());
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [providerId, setProviderId] = useState<string | null>(null);
  const [models, setModels] = useState<AIModel[]>([]);
  const [hostedFilter, setHostedFilter] = useState<string | null>(null);
  const latestRead = useRef(0);
  const [total, setTotal] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // A sync may finish after the inventory changes. Refresh the latest query
  // and ignore slower reads of a previous page or hosting filter.
  const query = paginationQuery(pagination, {
    search: debouncedSearch,
    providerId,
    hostedVllm: hostedFilter,
  });
  const currentQuery = useRef(query);
  const refresh = useCallback(async () => {
    const read = ++latestRead.current;
    try {
      setError(null);
      const query = currentQuery.current;
      const response = await apiFetch<PaginatedResponse<AIModel>>(`/api/ai-models?${query}`);
      if (read !== latestRead.current) return;
      setModels(response.data);
      setTotal(response.total);
    } catch (err) {
      if (read !== latestRead.current) return;
      console.error("Failed to fetch models:", err);
      setError(err instanceof Error ? err.message : "Failed to fetch models");
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [search]);

  // A new filter invalidates the current offset.
  useEffect(() => {
    setPagination((prev) => (prev.pageIndex === 0 ? prev : { ...prev, pageIndex: 0 }));
  }, [debouncedSearch, providerId, hostedFilter]);

  useEffect(() => {
    currentQuery.current = query;
    void (async () => {
      await refresh();
      setIsLoading(false);
    })();
  }, [refresh, query]);

  const createModel = useCallback(
    async (data: ModelFormData) => {
      await apiFetch<AIModel>("/api/ai-models", {
        method: "POST",
        body: JSON.stringify(data),
      });
      await refresh();
    },
    [refresh],
  );

  const updateModel = useCallback(
    async (id: string, data: Partial<ModelFormData>) => {
      await apiFetch<AIModel>(`/api/ai-models/${id}`, {
        method: "PATCH",
        body: JSON.stringify(data),
      });
      await refresh();
    },
    [refresh],
  );

  const deleteModel = useCallback(
    async (id: string) => {
      await apiFetch<void>(`/api/ai-models/${id}`, { method: "DELETE" });
      await refresh();
    },
    [refresh],
  );

  const toggleModelActive = useCallback(
    async (model: AIModel) => {
      await updateModel(model.id, { isActive: !model.isActive });
    },
    [updateModel],
  );

  return {
    models,
    total,
    pagination,
    setPagination,
    search,
    setSearch,
    providerId,
    setProviderId,
    setHostedFilter,
    isLoading,
    error,
    refresh,
    createModel,
    updateModel,
    deleteModel,
    toggleModelActive,
  };
}

/**
 * Fetch every model belonging to one provider (#1041).
 *
 * Local-model sync must dedupe against the provider's full set; the paged list
 * the table holds would make it recreate models that already exist.
 */
export async function fetchModelsByProvider(providerId: string): Promise<AIModel[]> {
  const params = new URLSearchParams({ providerId, page: "1", pageSize: "200" });
  const response = await apiFetch<PaginatedResponse<AIModel>>(`/api/ai-models?${params}`);
  return response.data;
}

/** Fetch the complete model list for the Auto configuration dialog. */
export async function fetchAllModels(): Promise<AIModel[]> {
  const models: AIModel[] = [];
  let page = 1;
  let total = 0;

  do {
    const params = new URLSearchParams({ page: String(page), pageSize: "200" });
    const response = await apiFetch<PaginatedResponse<AIModel>>(`/api/ai-models?${params}`);
    models.push(...response.data);
    total = response.total;
    page++;
    if (response.data.length === 0) break;
  } while (models.length < total);

  return models;
}
