/** Core registrar lifecycle decisions and owner submission. */
import type { ActionFunctionArgs } from "react-router";
import { handleRegistry } from "~/lib/extensions-v1/registry/http.server";
export const action = ({ request, params }: ActionFunctionArgs) =>
  handleRegistry(request, params.extensionId, new URL(request.url).pathname.split("/").at(-1));
