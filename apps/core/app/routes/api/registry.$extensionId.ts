/** Core registrar application detail endpoint. */
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { handleRegistry } from "~/lib/extensions-v1/registry/http.server";
export const loader = ({ request, params }: LoaderFunctionArgs) =>
  handleRegistry(request, params.extensionId);
export const action = ({ request, params }: ActionFunctionArgs) =>
  handleRegistry(request, params.extensionId);
