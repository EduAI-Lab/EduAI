/** Private registry operation. The shared boundary enforces session, registrar and origin. */
import type { ActionFunctionArgs } from "react-router";
import { handleRegistry } from "~/lib/extensions-v1/registry/http.server";

/** Route mutations to the exact operation, never a caller-supplied action. */
export const action = ({ request, params }: ActionFunctionArgs) =>
  handleRegistry(request, params.extensionId, "keys");
/** Inspection returns public metadata only. */
export const loader = action;
