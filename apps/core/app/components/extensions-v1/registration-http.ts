/** Registry writes use the same-origin cookie session and the server's revision fences. */
import { z } from "zod";

export const registryUrl = "/api/extensions/v1/registry";

/** A completed HTTP rejection can be distinguished from a lost mutation response. */
export class RegistryWriteError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

/** Requests contain policy fields or lifecycle/role command fields, never credentials. */
export type RegistryWriteBody = {
  name?: string;
  app_url?: string;
  allowed_origins?: string[];
  callback_urls?: string[];
  logout_urls?: string[];
  login_mode?: string;
  identity_policy?: string;
  scopes?: string[];
  resource_ids?: string[];
  quota?: {
    requests_per_minute: number;
    requests_per_key_per_minute: number;
    requests_per_actor_per_minute: number;
  };
  disclosure?: { core_to_extension: string[]; extension_to_core: string[] };
  issuer?: string;
  audience?: string;
  verifier?: string;
  expires_at?: string | null;
  revision?: number | null;
  version?: number;
  owner_id?: string;
  client_reference?: string;
  verified_origins?: string[];
  reason?: string;
  privileged?: boolean;
  core_permissions?: string[];
  eduai_to_extension?: string;
  extension_to_eduai?: string;
};
export async function registryWrite(path: string, method: string, body: RegistryWriteBody) {
  const response = await fetch(registryUrl + path, {
    method,
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const code = data?.error;
    throw new RegistryWriteError(
      response.status === 409
        ? "This application changed in another session. Refresh and compare before trying again."
        : response.status === 401
          ? "Sign in again to continue."
          : response.status === 403
            ? "You no longer have permission for this action."
            : response.status === 429
              ? "Too many requests. Try again after " +
                (response.headers.get("Retry-After") ?? "a short delay") +
                "."
              : code === "invalid_callback"
                ? "A callback must be an exact HTTPS URL on a registered origin."
                : code === "invalid_origin"
                  ? "Enter exact HTTPS origins without paths."
                  : response.status === 422
                    ? "Check the required fields, URLs and policy settings."
                    : "The request could not be completed. Refresh the application before retrying.",
      response.status,
    );
  }
  // Role commands return a role ID instead of an extension ID.
  const parsed = z
    .union([
      z.object({ extension_id: z.string(), revision: z.number().nullable().optional() }),
      z.object({ role_id: z.string(), revision: z.number().optional() }),
    ])
    .safeParse(data);
  if (!parsed.success) throw new Error("The response was incomplete. Refresh before retrying.");
  const extension = z.object({ extension_id: z.string() }).safeParse(parsed.data);
  return {
    extension_id: extension.success ? extension.data.extension_id : undefined,
    revision: parsed.data.revision,
  };
}
