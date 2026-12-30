/** Registrar-only policy simulation without writes or access grants. */
import type { ActionFunctionArgs } from "react-router";
import { handleRegistry } from "~/lib/extensions-v1/registry/http.server";
export const action = ({ request }: ActionFunctionArgs) =>
  handleRegistry(request, undefined, "preview");
