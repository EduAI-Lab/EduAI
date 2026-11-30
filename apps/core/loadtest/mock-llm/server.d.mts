import type { Server } from "node:http";
import type { JsonValue } from "@eduai/types";

export type MockScenario = {
  content: string;
  delayMs?: number;
  hang?: boolean;
  cutAfter?: number;
  errorStatus?: number;
  offtopic?: boolean;
};

export type MockLlmServerOptions = {
  tokenDelayMs?: number;
  responseWords?: number;
  embedDim?: number;
  defaultScenario?: string;
  logSize?: number;
  models?: string;
  quiet?: boolean;
};

export const SCENARIO_NAMES: string[];
export function parseScenarioSpec(spec: string | undefined): MockScenario;
export function resolveScenario(text: string, defaultSpec: string | undefined): MockScenario;
export function tokenize(text: string): string[];
export function sampleFromSchema(schema: JsonValue): JsonValue;
export function createMockLlmServer(options?: MockLlmServerOptions): Server;
