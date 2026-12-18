import { capabilityLabels } from "./model-capabilities";
import { useState, useEffect } from "react";
import { Button } from "@eduai/ui";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@eduai/ui";
import { Input } from "@eduai/ui";
import { Label } from "@eduai/ui";
import { Textarea } from "@eduai/ui";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@eduai/ui";
import { Switch } from "@eduai/ui";
import { Alert, AlertDescription } from "@eduai/ui";
import { Loader } from "@eduai/ui";
import type { AIProvider, AIModel, RouterTier, DeploymentFields } from "~/types/ai";
import { buildVllmModelCreatePayload, type VerifiedCapabilities } from "~/lib/ai/local-model-sync";

export type OllamaModel = {
  name: string;
  model: string;
  size: number;
  digest: string;
  modified_at: string;
  details: any;
};

export type VllmModel = {
  capabilities?: VerifiedCapabilities;
  metadata?: import("~/lib/ai/local-model-sync").LiteLlmCapabilities;
  id: string;
  owned_by?: string;
  created?: number;
};

/**
 * What the model form submits — the create body for a new AI model, and the
 * patch body for an existing one. `maxTokens` and the two prices are optional
 * because the form leaves them blank to mean "unset", not zero.
 */
export type ModelFormData = DeploymentFields & {
  modelId: string;
  name: string;
  description: string;
  type: "CHAT" | "COMPLETION" | "EMBEDDING" | "IMAGE" | "AUDIO" | "VIDEO";
  maxTokens?: number | null;
  supportsVideoInput?: boolean | null;
  supportsImages: boolean;
  supportsTools: boolean;
  supportsStreaming: boolean;
  inputPricing?: number;
  outputPricing?: number;
  contextFillRatio?: number | null;
  isActive: boolean;
  // `null` (not just omitted) removes the model from Auto routing's pool —
  // the update API applies this field, so it must be sent explicitly rather
  // than left out when an admin clears a previously-set tier.
  routerTier: RouterTier | null;
  providerId: string;
};

/** Sentinel for the "not in Auto's routing pool" option in the tier <Select>. */
const NO_TIER = "__none__";

export interface ModelFormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  model?: AIModel | null;
  providers: AIProvider[];
  onSubmit: (data: ModelFormData) => void;
  ollamaModels?: OllamaModel[];
  fetchingOllamaModels?: boolean;
  ollamaError?: string | null;
  onFetchOllamaModels?: () => void;
  ollamaFetched?: boolean;
  vllmModels?: VllmModel[];
  fetchingVllmModels?: boolean;
  vllmError?: string | null;
  onFetchVllmModels?: () => void;
  vllmFetched?: boolean;
  syncMessage?: string | null;
  saveError?: string | null;
}

/**
 * Edit a registry entry without converting an unreported capability to false.
 * Optional switches look off when unknown, but their values remain absent
 * from the JSON request until the administrator changes them.
 */
export function ModelFormDialog({
  open,
  onOpenChange,
  model,
  providers,
  onSubmit,
  saveError,
  ollamaModels = [],
  fetchingOllamaModels = false,
  ollamaError = null,
  onFetchOllamaModels,
  ollamaFetched = false,
  vllmModels = [],
  fetchingVllmModels = false,
  vllmError = null,
  onFetchVllmModels,
  vllmFetched = false,
  syncMessage = null,
}: ModelFormDialogProps) {
  const [formData, setFormData] = useState<{
    modelId: string;
    name: string;
    description: string;
    type: "CHAT" | "COMPLETION" | "EMBEDDING" | "IMAGE" | "AUDIO" | "VIDEO";
    maxTokens: string;
    contextWindowTokens: string;
    supportsVideoInput?: boolean;
    supportsParallelTools?: boolean;
    supportsStructuredOutput?: boolean;
    supportsReasoning?: boolean;
    supportsAudioInput?: boolean;
    supportsImages: boolean;
    supportsTools: boolean;
    supportsStreaming: boolean;
    inputPricing: string;
    outputPricing: string;
    contextFillRatio: string;
    isActive: boolean;
    routerTier: RouterTier | null;
    providerId: string;
  }>({
    modelId: "",
    name: "",
    description: "",
    type: "CHAT",
    maxTokens: "",
    contextWindowTokens: "",
    supportsImages: false,
    supportsTools: false,
    supportsStreaming: true,
    inputPricing: "",
    outputPricing: "",
    contextFillRatio: "",
    isActive: true,
    routerTier: null,
    providerId: "",
  });

  const [selectedOllamaModel, setSelectedOllamaModel] = useState<string>("");
  const [selectedVllmModel, setSelectedVllmModel] = useState<string>("");

  useEffect(() => {
    if (model) {
      setFormData({
        modelId: model.modelId,
        name: model.name,
        description: model.description,
        type: model.type,
        maxTokens: model.maxTokens?.toString() || "",
        contextWindowTokens: model.contextWindowTokens?.toString() ?? "",
        // Undefined is omitted by JSON serialization. Untouched switches must
        // preserve the difference between unknown and explicitly disabled.
        supportsVideoInput: model.supportsVideoInput ?? undefined,
        supportsParallelTools: model.supportsParallelTools ?? undefined,
        supportsStructuredOutput: model.supportsStructuredOutput ?? undefined,
        supportsReasoning: model.supportsReasoning ?? undefined,
        supportsAudioInput: model.supportsAudioInput ?? undefined,
        supportsImages: model.supportsImages,
        supportsTools: model.supportsTools,
        supportsStreaming: model.supportsStreaming,
        inputPricing: model.inputPricing?.toString() || "",
        outputPricing: model.outputPricing?.toString() || "",
        contextFillRatio: model.contextFillRatio?.toString() || "",
        isActive: model.isActive,
        routerTier: model.routerTier,
        providerId: model.providerId,
      });
    } else {
      setFormData({
        modelId: "",
        name: "",
        description: "",
        type: "CHAT",
        maxTokens: "",
        contextWindowTokens: "",
        supportsImages: false,
        supportsTools: false,
        supportsStreaming: true,
        inputPricing: "",
        outputPricing: "",
        contextFillRatio: "",
        isActive: true,
        routerTier: null,
        providerId: "",
      });
    }
  }, [model, open]);

  useEffect(() => {
    setSelectedOllamaModel("");
    setSelectedVllmModel("");
  }, [formData.providerId]);

  const selectedProvider = providers.find((p) => p.id === formData.providerId);
  const providerName = selectedProvider?.name?.toLowerCase() ?? "";
  const isOllamaProvider = providerName === "ollama";
  const isVllmProvider = providerName === "vllm";

  useEffect(() => {
    if (!open || !isVllmProvider || !onFetchVllmModels || vllmFetched) return;
    if (fetchingVllmModels || vllmModels.length > 0) return;
    onFetchVllmModels();
  }, [
    open,
    isVllmProvider,
    formData.providerId,
    onFetchVllmModels,
    fetchingVllmModels,
    vllmModels.length,
    vllmFetched,
  ]);

  useEffect(() => {
    if (!open || !isOllamaProvider || !onFetchOllamaModels || ollamaFetched) return;
    if (fetchingOllamaModels || ollamaModels.length > 0) return;
    onFetchOllamaModels();
  }, [
    open,
    isOllamaProvider,
    formData.providerId,
    onFetchOllamaModels,
    fetchingOllamaModels,
    ollamaModels.length,
    ollamaFetched,
  ]);

  const handleOllamaModelSelect = (modelName: string) => {
    setSelectedOllamaModel(modelName);
    const selected = ollamaModels.find((m) => m.name === modelName);
    if (selected) {
      setFormData((prev) => ({
        ...prev,
        modelId: selected.name,
        name: selected.name.charAt(0).toUpperCase() + selected.name.slice(1),
        description: `Local Ollama model: ${selected.name}`,
        type: "CHAT",
        maxTokens: "",
        contextWindowTokens: "",
        supportsVideoInput: undefined,
        supportsParallelTools: undefined,
        supportsStructuredOutput: undefined,
        supportsReasoning: undefined,
        supportsAudioInput: undefined,
        supportsImages:
          selected.name.toLowerCase().includes("vision") ||
          selected.name.toLowerCase().includes("llava"),
        supportsTools: true,
        supportsStreaming: true,
        inputPricing: "0",
        outputPricing: "0",
      }));
    }
  };

  const handleVllmModelSelect = (modelId: string) => {
    setSelectedVllmModel(modelId);
    const selected = vllmModels.find((m) => m.id === modelId);
    if (selected) {
      const payload = buildVllmModelCreatePayload(selected);
      const displayName = selected.id
        .split(/[-_]/)
        .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
        .join(" ");
      setFormData((prev) => ({
        ...prev,
        modelId: selected.id,
        name: displayName,
        description: `Local vLLM model: ${selected.id}`,
        type: payload.type,
        maxTokens: "",
        contextWindowTokens: "",
        supportsVideoInput: payload.supportsVideoInput,
        supportsParallelTools: payload.supportsParallelTools,
        supportsStructuredOutput: payload.supportsStructuredOutput,
        supportsReasoning: payload.supportsReasoning,
        supportsAudioInput: payload.supportsAudioInput,
        supportsImages: payload.supportsImages,
        supportsTools: payload.supportsTools,
        supportsStreaming: payload.supportsStreaming,
        routerTier: payload.type === "EMBEDDING" ? null : prev.routerTier,
        inputPricing: "0",
        outputPricing: "0",
      }));
    }
  };

  // Recheck both directions so reducing the window never silently truncates an existing limit.
  // Native number validation does not cover programmatic form submission.
  // Blank fields clear overrides. Mirror the API's positive PostgreSQL Int range.
  const validLimit = (raw: string) =>
    raw === "" || (Number.isInteger(Number(raw)) && Number(raw) >= 1 && Number(raw) <= 2147483647);
  const invalidWindow = !validLimit(formData.contextWindowTokens);
  const requestError = !validLimit(formData.maxTokens)
    ? "Max Request Tokens must be a whole number from 1 to 2,147,483,647."
    : !invalidWindow &&
        formData.contextWindowTokens &&
        Number(formData.maxTokens) > Number(formData.contextWindowTokens)
      ? `Max Request Tokens cannot exceed the context window (${formData.contextWindowTokens} tokens).`
      : null;
  const invalidLimits = invalidWindow || Boolean(requestError);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (invalidLimits) return;
    onSubmit({
      ...formData,
      contextWindowTokens: formData.contextWindowTokens
        ? Number(formData.contextWindowTokens)
        : model?.contextWindowTokens != null
          ? null
          : undefined,
      // PATCH preserves omitted fields. Send null when clearing a saved limit.
      maxTokens: formData.maxTokens
        ? Number(formData.maxTokens)
        : model?.maxTokens != null
          ? null
          : undefined,
      inputPricing: formData.inputPricing ? Number(formData.inputPricing) : undefined,
      outputPricing: formData.outputPricing ? Number(formData.outputPricing) : undefined,
      // Empty clears the per-model override (null) so the model falls back to
      // the env/default fill ratio; a value is sent for Zod to bound (#1639).
      contextFillRatio: formData.contextFillRatio ? Number(formData.contextFillRatio) : null,
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[92dvh] flex-col gap-0 overflow-hidden p-0 sm:max-w-[700px]">
        <DialogHeader className="border-b px-6 py-4 pr-12">
          <DialogTitle>{model ? "Edit Model" : "Create Model"}</DialogTitle>
          <DialogDescription>
            {model ? "Update the model configuration." : "Add a new AI model to your platform."}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="flex min-h-0 flex-col overflow-hidden">
          <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4 sm:px-6">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="providerId">Provider</Label>
                <Select
                  value={formData.providerId}
                  onValueChange={(value) => setFormData({ ...formData, providerId: value })}
                  required
                >
                  <SelectTrigger id="providerId">
                    <SelectValue placeholder="Select provider" />
                  </SelectTrigger>
                  <SelectContent>
                    {providers
                      .filter((p) => p.isActive)
                      .map((provider) => (
                        <SelectItem key={provider.id} value={provider.id}>
                          {provider.displayName}
                        </SelectItem>
                      ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-2">
                <Label htmlFor="type">Type</Label>
                <Select
                  value={formData.type}
                  onValueChange={(value: ModelFormData["type"]) =>
                    setFormData({
                      ...formData,
                      type: value,
                      routerTier: value === "CHAT" ? formData.routerTier : null,
                      supportsTools: value === "CHAT" && formData.supportsTools,
                      supportsParallelTools:
                        value === "CHAT" ? formData.supportsParallelTools : false,
                    })
                  }
                  required
                >
                  <SelectTrigger id="type">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="CHAT">Chat</SelectItem>
                    <SelectItem value="COMPLETION">Completion</SelectItem>
                    <SelectItem value="EMBEDDING">Embedding</SelectItem>
                    <SelectItem value="IMAGE">Image</SelectItem>
                    <SelectItem value="AUDIO">Audio</SelectItem>
                    <SelectItem value="VIDEO">Video</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            {isOllamaProvider && (
              <div className="space-y-4 p-4 border rounded-lg bg-muted/50">
                <div className="flex items-center justify-between gap-2">
                  <Label>Ollama models</Label>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => onFetchOllamaModels?.()}
                    disabled={fetchingOllamaModels || !onFetchOllamaModels}
                  >
                    {fetchingOllamaModels ? (
                      <>
                        <Loader className="w-4 h-4 mr-2" />
                        Syncing...
                      </>
                    ) : (
                      "Sync models"
                    )}
                  </Button>
                </div>

                <p className="text-xs text-muted-foreground">
                  Discovered models are registered automatically in AI Management. Use the dropdown
                  below only if you want to pre-fill this form for a single model.
                </p>

                {syncMessage && (
                  <Alert>
                    <AlertDescription>{syncMessage}</AlertDescription>
                  </Alert>
                )}

                {ollamaError && (
                  <Alert variant="destructive">
                    <AlertDescription>{ollamaError}</AlertDescription>
                  </Alert>
                )}

                {ollamaModels.length > 0 && (
                  <div className="space-y-2">
                    <Label htmlFor="ollamaModelSelect">Select Model</Label>
                    <Select value={selectedOllamaModel} onValueChange={handleOllamaModelSelect}>
                      <SelectTrigger id="ollamaModelSelect">
                        <SelectValue placeholder="Choose an Ollama model" />
                      </SelectTrigger>
                      <SelectContent className="z-[100]">
                        {ollamaModels.map((m) => (
                          <SelectItem key={m.name} value={m.name}>
                            <div className="flex flex-col">
                              <span>{m.name}</span>
                              <span className="text-xs text-muted-foreground">
                                Size: {Math.round((m.size / 1024 / 1024 / 1024) * 100) / 100} GB
                              </span>
                            </div>
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                )}
              </div>
            )}

            {isVllmProvider && (
              <div className="space-y-4 p-4 border rounded-lg bg-muted/50">
                <div className="flex items-center justify-between gap-2">
                  <Label>vLLM models</Label>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => onFetchVllmModels?.()}
                    disabled={fetchingVllmModels || !onFetchVllmModels}
                  >
                    {fetchingVllmModels ? (
                      <>
                        <Loader className="w-4 h-4 mr-2" />
                        Syncing...
                      </>
                    ) : (
                      "Sync models"
                    )}
                  </Button>
                </div>

                <p className="text-xs text-muted-foreground">
                  Loaded from server <code className="text-xs">VLLM_BASE_URL</code> and registered
                  automatically. Pick a model below only to pre-fill this form.
                </p>
                {!model && (
                  <Alert>
                    <AlertDescription>
                      Qwen 7B and 32B are usually pre-seeded via{" "}
                      <code className="text-xs">npm run db:sync-ai-providers</code>. If Create
                      returns 409 Conflict, the model already exists — check Admin → Models and
                      ensure it is Active.
                    </AlertDescription>
                  </Alert>
                )}

                {syncMessage && (
                  <Alert>
                    <AlertDescription>{syncMessage}</AlertDescription>
                  </Alert>
                )}

                {vllmError && (
                  <Alert variant="destructive">
                    <AlertDescription>{vllmError}</AlertDescription>
                  </Alert>
                )}

                {fetchingVllmModels && (
                  <p className="text-sm text-muted-foreground">Syncing models from vLLM proxy…</p>
                )}

                {vllmFetched && !fetchingVllmModels && !vllmError && vllmModels.length === 0 && (
                  <Alert>
                    <AlertDescription>
                      No models returned. Ops: verify LiteLLM on cmps01 and{" "}
                      <code>VLLM_BASE_URL</code> in EduAI <code>.env</code> (
                      <code>http://cmps01.ok.ubc.ca:8001</code>).
                    </AlertDescription>
                  </Alert>
                )}

                <div className="space-y-2">
                  <Label htmlFor="vllmModelSelect">Select Model</Label>
                  <Select
                    value={selectedVllmModel}
                    onValueChange={handleVllmModelSelect}
                    disabled={vllmModels.length === 0}
                  >
                    <SelectTrigger id="vllmModelSelect" className="w-full">
                      <SelectValue
                        placeholder={
                          fetchingVllmModels
                            ? "Syncing…"
                            : vllmModels.length === 0
                              ? "Sync models first"
                              : "Choose a vLLM model"
                        }
                      />
                    </SelectTrigger>
                    <SelectContent className="z-[100]">
                      {vllmModels.map((m) => (
                        <SelectItem key={m.id} value={m.id}>
                          <div className="flex flex-col">
                            <span>{m.id}</span>
                            {m.owned_by && (
                              <span className="text-xs text-muted-foreground">{m.owned_by}</span>
                            )}
                          </div>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="modelId">Model ID</Label>
                <Input
                  id="modelId"
                  value={formData.modelId}
                  onChange={(e) => setFormData({ ...formData, modelId: e.target.value })}
                  placeholder="gpt-4o"
                  required
                />
              </div>

              <div className="space-y-2">
                <Label htmlFor="name">Display Name</Label>
                <Input
                  id="name"
                  value={formData.name}
                  onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                  placeholder="GPT-4o"
                  required
                />
              </div>
            </div>

            <div className="space-y-2">
              <Label htmlFor="description">Description</Label>
              <Textarea
                id="description"
                value={formData.description}
                onChange={(e) => setFormData({ ...formData, description: e.target.value })}
                placeholder="Advanced multimodal model..."
                required
              />
            </div>

            <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
              <div className="space-y-2">
                <Label htmlFor="maxTokens">Max Request Tokens</Label>
                <Input
                  id="maxTokens"
                  type="number"
                  min={1}
                  max={formData.contextWindowTokens || 2147483647}
                  aria-invalid={Boolean(requestError)}
                  aria-describedby={requestError ? "request-limit-error" : undefined}
                  value={formData.maxTokens}
                  onChange={(e) => setFormData({ ...formData, maxTokens: e.target.value })}
                  placeholder="Optional"
                />
                {requestError && (
                  <p id="request-limit-error" role="alert" className="text-xs text-destructive">
                    {requestError}
                  </p>
                )}
              </div>

              <div className="space-y-2">
                <Label htmlFor="inputPricing">Input Price ($/1M)</Label>
                <Input
                  id="inputPricing"
                  type="number"
                  step="0.01"
                  value={formData.inputPricing}
                  onChange={(e) => setFormData({ ...formData, inputPricing: e.target.value })}
                  placeholder="2.50"
                />
              </div>

              <div className="space-y-2">
                <Label htmlFor="outputPricing">Output Price ($/1M)</Label>
                <Input
                  id="outputPricing"
                  type="number"
                  step="0.01"
                  value={formData.outputPricing}
                  onChange={(e) => setFormData({ ...formData, outputPricing: e.target.value })}
                  placeholder="10.00"
                />
              </div>

              <div className="space-y-2">
                <Label htmlFor="contextWindowTokens">Context window (tokens)</Label>
                <Input
                  id="contextWindowTokens"
                  type="number"
                  min={1}
                  max={2147483647}
                  step={1}
                  aria-invalid={invalidWindow}
                  aria-describedby={invalidWindow ? "window-error" : undefined}
                  value={formData.contextWindowTokens}
                  placeholder="Unknown"
                  onChange={(e) =>
                    setFormData({ ...formData, contextWindowTokens: e.target.value })
                  }
                />
                {invalidWindow && (
                  <p id="window-error" role="alert" className="text-xs text-destructive">
                    Context window must be a whole number from 1 to 2,147,483,647.
                  </p>
                )}
              </div>
              <div className="col-span-2 space-y-2">
                <Label htmlFor="contextFillRatio">Context Fill Ratio</Label>
                <Input
                  id="contextFillRatio"
                  type="number"
                  step="0.01"
                  min="0.5"
                  max="0.98"
                  value={formData.contextFillRatio}
                  onChange={(e) => setFormData({ ...formData, contextFillRatio: e.target.value })}
                  placeholder="0.90"
                />
                <p className="text-xs text-muted-foreground">
                  Fraction of the context window filled before older chat turns are digested. Blank
                  uses the platform default (0.5–0.98).
                </p>
              </div>
            </div>

            <div className="space-y-2">
              <Label htmlFor="routerTier">Auto Routing Tier</Label>
              <Select
                disabled={formData.type !== "CHAT"}
                value={formData.routerTier ?? NO_TIER}
                onValueChange={(value) =>
                  setFormData({
                    ...formData,
                    // SAFETY: the SelectItems below are hardcoded to exactly
                    // NO_TIER | "TIER_1" | "TIER_2" | "TIER_3" — once NO_TIER is
                    // ruled out, `value` can only be a valid RouterTier.
                    routerTier: value === NO_TIER ? null : (value as RouterTier),
                  })
                }
              >
                <SelectTrigger id="routerTier">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NO_TIER}>Not in Auto pool</SelectItem>
                  <SelectItem value="TIER_1">Tier 1 (fast/cheap)</SelectItem>
                  <SelectItem value="TIER_2">Tier 2 (cloud overflow — unused here)</SelectItem>
                  <SelectItem value="TIER_3">Tier 3 (escalation/capable)</SelectItem>
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                A model must have a tier AND be Active to be eligible for Auto routing. Tier 2 is
                not selected by any routing rule and is remapped to Tier 3 when a local vLLM host is
                configured — it has no effect in that setup. Only CHAT models can have a tier.
              </p>
            </div>

            <fieldset className="min-w-0">
              <legend className="mb-2 text-sm font-semibold">Capabilities</legend>
              <div className="grid gap-x-5 rounded-lg border px-3 sm:grid-cols-2">
                {capabilityLabels.map(([key, label]) => {
                  const value = formData[key];
                  const disabled =
                    (key === "supportsTools" && formData.type !== "CHAT") ||
                    (key === "supportsParallelTools" &&
                      (!formData.supportsTools || formData.type !== "CHAT"));
                  return (
                    <div key={key} className="flex min-h-11 items-center gap-2 py-1">
                      <Label htmlFor={key} className="flex-1 leading-snug">
                        {label}
                      </Label>
                      {value == null && (
                        <span id={key + "-unknown"} className="text-xs text-muted-foreground">
                          Unknown
                        </span>
                      )}
                      <Switch
                        id={key}
                        checked={value ?? false}
                        disabled={disabled}
                        aria-describedby={value == null ? key + "-unknown" : undefined}
                        onCheckedChange={(checked) =>
                          setFormData((prev) => {
                            const next = { ...prev, [key]: checked };
                            if (key === "supportsTools" && !checked)
                              next.supportsParallelTools = false;
                            return next;
                          })
                        }
                      />
                    </div>
                  );
                })}
              </div>
              <p className="mt-2 text-xs text-muted-foreground">
                Parallel tool calling requires function calling. Unknown settings stay unset until
                changed.
              </p>
            </fieldset>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2 border-t bg-background px-3 py-3 sm:px-6">
            {saveError && (
              <p role="alert" className="w-full text-sm text-destructive">
                {saveError}
              </p>
            )}
            <Switch
              id="isActive"
              checked={formData.isActive}
              onCheckedChange={(checked) => setFormData({ ...formData, isActive: checked })}
            />
            <Label htmlFor="isActive" className="mr-auto">
              Active
            </Label>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={invalidLimits}>
              {model ? "Update" : "Create"} Model
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
