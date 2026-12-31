/** Opt-in campus inference for new extensions. A deployment must explicitly
 * allocate a daily request budget per extension and select a campus model.
 * Neither the browser nor the extension can set models, keys or routing hints.
 */
import { acquireAiAdmission, aiRequestTimeoutMs } from "~/lib/ai/admission.server";
import { runCompletion } from "~/lib/ai/completion.server";
import type { ConsumerProvider } from "./consumer-execution.server";

/** No configured model or budget means no new execution and no execution docs.
 * Use Core's catalog validation and shared extension lane. An ambiguous failure
 * after dispatch must be reconciled, never automatically sent to another model.
 */
export function consumerProvider() {
  const model = process.env.EXTENSION_CAMPUS_MODEL ?? "";
  const dailyLimit = Number(process.env.EXTENSION_DAILY_REQUEST_LIMIT);
  if (
    !/^vllm:[A-Za-z0-9._/-]{1,150}$/.test(model) ||
    !Number.isSafeInteger(dailyLimit) ||
    dailyLimit < 1 ||
    dailyLimit > 86400
  )
    return;
  const execute: ConsumerProvider = async ({ prompt }, transactionId) => {
    const signal = AbortSignal.timeout(Math.min(120000, aiRequestTimeoutMs()));
    const admission = await acquireAiAdmission(signal, "extension");
    try {
      const result = await runCompletion({
        model,
        signal,
        apiKeys: {},
        streaming: false,
        maxTokens: 512,
        extensionRequestId: transactionId,
        // Extension prompts are user input and cannot supply the required system message.
        systemPrompt: "You are a helpful assistant. Respond to the user's request.",
        messages: [{ role: "user", content: prompt }],
      });
      if (!result.ok || result.streaming || result.body.model !== model)
        throw Error("unconfirmed_completion");
      return {
        status: "SUCCEEDED",
        text: result.body.content,
        usage: result.body.usage.totalTokens,
      };
    } finally {
      admission.release();
    }
  };
  return { execute, dailyLimit };
}
