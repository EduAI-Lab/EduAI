import { Fragment, useState } from "react";
import { capabilityLabels } from "./model-capabilities";
import { IconEdit, IconTrash, IconChevronDown } from "@tabler/icons-react";
import { Button } from "@eduai/ui";
import { Badge } from "@eduai/ui";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@eduai/ui";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@eduai/ui";
import { Switch } from "@eduai/ui";
import { Tooltip, TooltipContent, TooltipTrigger } from "@eduai/ui";

type AIProvider = {
  id: string;
  name: string;
  displayName: string;
  description: string;
  requiresApiKey: boolean;
  defaultBaseUrl?: string;
  envVarName?: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  models?: AIModel[];
  _count?: {
    models: number;
  };
};

type AIModel = import("~/types/ai").DeploymentFields & {
  id: string;
  modelId: string;
  name: string;
  description: string;
  type: "CHAT" | "COMPLETION" | "EMBEDDING" | "IMAGE" | "AUDIO" | "VIDEO";
  maxTokens?: number;
  supportsVideoInput?: boolean | null;
  supportsImages: boolean;
  supportsTools: boolean;
  supportsStreaming: boolean;
  inputPricing?: number;
  outputPricing?: number;
  isActive: boolean;
  routerTier: "TIER_1" | "TIER_2" | "TIER_3" | null;
  createdAt: string;
  updatedAt: string;
  providerId: string;
  provider: Omit<AIProvider, "models" | "_count">;
};

export interface AIModelsTableProps {
  models: AIModel[];
  /** Absence is meaningful only after every configured server responds. */
  completeInventory?: boolean;
  fleetModelLocations?: Record<string, string[]>;
  onEdit: (model: AIModel) => void;
  onDelete: (id: string) => void;
  onToggleActive: (model: AIModel) => void;
}

const formatPrice = (price?: number) => {
  if (!price) return "Free";
  return `$${price}/1M`;
};

const formatTokens = (tokens?: number) => {
  if (!tokens) return "N/A";
  if (tokens >= 1000000) return `${(tokens / 1000000).toFixed(1)}M`;
  if (tokens >= 1000) return `${(tokens / 1000).toFixed(0)}K`;
  return tokens.toString();
};

const getTypeColor = (type: string) => {
  switch (type) {
    case "CHAT":
      return "bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/40 dark:text-blue-300 dark:border-blue-800";
    case "COMPLETION":
      return "bg-green-50 text-green-700 border-green-200 dark:bg-green-950/40 dark:text-green-300 dark:border-green-800";
    case "EMBEDDING":
      return "bg-purple-50 text-purple-700 border-purple-200 dark:bg-purple-950/40 dark:text-purple-300 dark:border-purple-800";
    case "IMAGE":
      return "bg-pink-50 text-pink-700 border-pink-200 dark:bg-pink-950/40 dark:text-pink-300 dark:border-pink-800";
    case "AUDIO":
      return "bg-orange-50 text-orange-700 border-orange-200 dark:bg-orange-950/40 dark:text-orange-300 dark:border-orange-800";
    case "VIDEO":
      return "bg-red-50 text-red-700 border-red-200 dark:bg-red-950/40 dark:text-red-300 dark:border-red-800";
    default:
      return "bg-muted text-muted-foreground border-border";
  }
};

const isLocalProvider = (provider: AIProvider) => {
  return provider.name === "ollama" || provider.name === "vllm";
};

const formatRouterTier = (tier: AIModel["routerTier"]) => {
  if (!tier) return null;
  return tier.replace("TIER_", "Tier ");
};

/**
 * Render one page of saved models. Hosting is independent of activation and
 * routing. Only label a missing location when discovery covered every server.
 */
export function AIModelsTable({
  models,
  completeInventory = false,
  fleetModelLocations = {},
  onEdit,
  onDelete,
  onToggleActive,
}: AIModelsTableProps) {
  const [expanded, setExpanded] = useState<string | null>(null);
  // Size to the available panel after both navigation sidebars. A full-width
  // detail row keeps expanded values from changing the width of the columns.
  return (
    <div className="@container w-full min-w-0 rounded-md border">
      <Table className="table-fixed @max-[740px]:block">
        <TableHeader className="@max-[740px]:hidden">
          <TableRow>
            <TableHead>Model</TableHead>
            <TableHead className="w-[18%]">Provider</TableHead>
            <TableHead className="w-[112px]">Type / Tier</TableHead>
            <TableHead className="w-[144px]">Features</TableHead>
            <TableHead className="w-16 @min-[940px]:w-28">Status</TableHead>
            <TableHead className="w-[104px] text-right">Actions</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody className="@max-[740px]:block">
          {models.length === 0 && (
            <TableRow>
              <TableCell colSpan={6} className="h-24 text-center text-muted-foreground">
                No models found.
              </TableCell>
            </TableRow>
          )}
          {models.map((model) => {
            const open = expanded === model.id;
            const location =
              model.provider.name === "vllm"
                ? fleetModelLocations[`vllm:${model.modelId}`]
                : undefined;
            const count = capabilityLabels.filter(([key]) => model[key]).length;
            return (
              <Fragment key={model.id}>
                <TableRow className="@max-[740px]:grid @max-[740px]:grid-cols-[minmax(0,1fr)_auto] @max-[740px]:items-center">
                  <TableCell className="whitespace-normal [overflow-wrap:anywhere]">
                    <div className="font-medium">{model.name}</div>
                    <div className="text-xs text-muted-foreground">{model.modelId}</div>
                  </TableCell>
                  <TableCell className="whitespace-normal [overflow-wrap:anywhere] @max-[740px]:col-start-1 @max-[740px]:row-start-2">
                    <div>{model.provider.displayName}</div>
                    <div className="text-xs text-muted-foreground">
                      {location?.length ? (
                        <span>Server: {location.join(", ")}</span>
                      ) : completeInventory && model.provider.name === "vllm" ? (
                        <span className="font-medium text-amber-700 dark:text-amber-400">
                          Not hosted
                        </span>
                      ) : isLocalProvider(model.provider) ? (
                        "Local"
                      ) : (
                        "Cloud"
                      )}
                    </div>
                  </TableCell>
                  <TableCell className="whitespace-normal @max-[740px]:col-start-2 @max-[740px]:row-start-2">
                    <div className="flex flex-col items-start gap-1">
                      <Badge variant="outline" className={getTypeColor(model.type)}>
                        {model.type}
                      </Badge>
                      {formatRouterTier(model.routerTier) ? (
                        <Badge variant="outline" className="text-xs">
                          {formatRouterTier(model.routerTier)}
                        </Badge>
                      ) : (
                        <span className="text-xs text-muted-foreground">Not in pool</span>
                      )}
                    </div>
                  </TableCell>
                  <TableCell className="@max-[740px]:col-start-1 @max-[740px]:row-start-3">
                    <button
                      type="button"
                      aria-expanded={open}
                      aria-controls={open ? "features-" + model.id : undefined}
                      aria-label={"Capabilities for " + model.name}
                      onClick={() => setExpanded(open ? null : model.id)}
                      className="flex cursor-pointer items-center gap-1 rounded-md py-1 text-xs font-medium text-primary hover:underline"
                    >
                      <span>Capabilities</span>
                      <span className="rounded-full bg-primary/10 px-1.5 py-0.5 tabular-nums">
                        {count}
                      </span>
                      <IconChevronDown size={14} className={open ? "rotate-180" : ""} aria-hidden />
                    </button>
                  </TableCell>
                  <TableCell className="@max-[740px]:col-start-2 @max-[740px]:row-start-3">
                    <div className="flex items-center space-x-2">
                      <Switch
                        aria-label={`${model.isActive ? "Disable" : "Enable"} ${model.name}`}
                        checked={model.isActive}
                        onCheckedChange={() => onToggleActive(model)}
                      />
                      <span className="text-sm @min-[740px]:@max-[940px]:hidden">
                        {model.isActive ? "Active" : "Inactive"}
                      </span>
                    </div>
                  </TableCell>
                  <TableCell className="text-right @max-[740px]:col-start-2 @max-[740px]:row-start-1">
                    <div className="flex justify-end space-x-2">
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <Button
                            variant="outline"
                            size="sm"
                            aria-label={`Edit ${model.name}`}
                            onClick={() => onEdit(model)}
                          >
                            <IconEdit className="h-4 w-4" />
                          </Button>
                        </TooltipTrigger>
                        <TooltipContent>Edit model</TooltipContent>
                      </Tooltip>
                      <AlertDialog>
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <AlertDialogTrigger asChild>
                              <Button
                                variant="outline"
                                size="sm"
                                aria-label={`Delete ${model.name}`}
                              >
                                <IconTrash className="h-4 w-4" />
                              </Button>
                            </AlertDialogTrigger>
                          </TooltipTrigger>
                          <TooltipContent>Delete model</TooltipContent>
                        </Tooltip>
                        <AlertDialogContent>
                          <AlertDialogHeader>
                            <AlertDialogTitle>Delete Model</AlertDialogTitle>
                            <AlertDialogDescription>
                              Are you sure you want to delete "{model.name}"? This action cannot be
                              undone.
                            </AlertDialogDescription>
                          </AlertDialogHeader>
                          <AlertDialogFooter>
                            <AlertDialogCancel>Cancel</AlertDialogCancel>
                            <AlertDialogAction onClick={() => onDelete(model.id)}>
                              Delete
                            </AlertDialogAction>
                          </AlertDialogFooter>
                        </AlertDialogContent>
                      </AlertDialog>
                    </div>
                  </TableCell>
                </TableRow>
                {open && (
                  <TableRow id={"features-" + model.id} className="bg-muted/30 @max-[740px]:block">
                    <TableCell colSpan={6} className="whitespace-normal p-4 @max-[740px]:block">
                      <dl className="grid gap-x-6 gap-y-2 text-xs @min-[530px]:grid-cols-2 @min-[800px]:grid-cols-3">
                        {capabilityLabels.map(([key, label]) => {
                          const value = model[key];
                          return (
                            <div key={key} className="flex items-baseline justify-between gap-2">
                              <dt>{label}</dt>
                              <dd
                                className={
                                  value ? "font-medium text-primary" : "text-muted-foreground"
                                }
                              >
                                {value == null ? "Unknown" : value ? "Yes" : "No"}
                              </dd>
                            </div>
                          );
                        })}
                        <div className="flex items-baseline justify-between gap-2">
                          <dt>Context window</dt>
                          <dd className="font-medium tabular-nums">
                            {model.contextWindowTokens?.toLocaleString("en-US") ?? "Unknown"}
                          </dd>
                        </div>
                        <div className="flex items-baseline justify-between gap-2">
                          <dt>Max request tokens</dt>
                          <dd>{formatTokens(model.maxTokens)}</dd>
                        </div>
                        <div className="flex items-baseline justify-between gap-2">
                          <dt>Input price / 1M</dt>
                          <dd>{formatPrice(model.inputPricing)}</dd>
                        </div>
                        <div className="flex items-baseline justify-between gap-2">
                          <dt>Output price / 1M</dt>
                          <dd>{formatPrice(model.outputPricing)}</dd>
                        </div>
                      </dl>
                    </TableCell>
                  </TableRow>
                )}
              </Fragment>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
