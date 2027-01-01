/** Trusted server adapter for new extensions. No HTTP handlers are mounted here. */
import { z } from "zod";
import { verifyKey } from "./keys.server";
import { RegistryError } from "./registry/policy";
import { createExtensionAuthorization } from "./authorization.server";
import { admitCompletion, startCompletion, finishCompletion } from "./transactions.server";

type Credentials = { keyId: string; secret: string; token: string };
const requestSchema = z
  .object({
    resource_id: z.string().min(1).max(200),
    prompt: z.string().trim().min(1).max(32000),
  })
  .strict();
type Request = z.infer<typeof requestSchema>;
const usage = z.number().int().nonnegative().safe();
const providerResult = z.discriminatedUnion("status", [
  z.object({ status: z.literal("SUCCEEDED"), text: z.string(), usage }),
  z.object({ status: z.literal("FAILED"), usage }),
]);
type Execution = (
  input: Readonly<Request>,
  reference: string,
) => Promise<
  { status: "SUCCEEDED"; text: string; usage: number } | { status: "FAILED"; usage: number }
>;

/** Keep authentication and current role decisions inside the server boundary.
 * The provider never receives a token, key, claimed actor or client-supplied role.
 */
export async function executeExtensionCompletion(
  auth: Credentials,
  idempotencyKey: string,
  input: Request,
  execute: Execution,
) {
  const key = await verifyKey(auth.keyId, auth.secret);
  if (!key) throw new RegistryError("invalid_token", 401);
  const parsed = requestSchema.safeParse(input);
  if (!parsed.success) throw new RegistryError("invalid_request", 400);
  const extensionGuards = createExtensionAuthorization();
  const context = { token: auth.token, keyId: auth.keyId, guard: extensionGuards.grant };
  const request = Object.freeze(parsed.data);
  const admission = await admitCompletion({ ...context, idempotencyKey, request });
  if (admission.kind !== "accepted") return admission;
  const { transactionId } = admission;
  const start = await startCompletion({ ...context, transactionId });
  if (start.kind !== "running") return start;
  const attempt = { ...context, transactionId, attemptId: start.attemptId };
  // An exception may occur after provider work. Persist uncertainty and never
  // let a client retry trigger a second execution while that outcome is unknown.
  let result: Awaited<ReturnType<Execution>>;
  try {
    // Treat invalid provider usage as uncertain so a bad payload cannot strand the attempt.
    result = providerResult.parse(await execute(request, transactionId));
  } catch {
    return finishCompletion({ ...attempt, outcome: { status: "UNKNOWN" } });
  }
  const decision = await finishCompletion({
    ...attempt,
    outcome: { status: result.status, usage: result.usage },
  });
  if (decision.kind !== "succeeded" || result.status !== "SUCCEEDED") return decision;
  return { ...decision, text: result.text };
}
