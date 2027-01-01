/** Core registrar collection endpoint. */
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { handleRegistry } from "~/lib/extensions-v1/registry/http.server";
export const loader = ({ request }: LoaderFunctionArgs) => handleRegistry(request);
export const action = ({ request }: ActionFunctionArgs) => handleRegistry(request);
