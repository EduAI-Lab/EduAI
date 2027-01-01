/** Cookie-authenticated registrar assignment management. */
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { handleAssignments } from "~/lib/extensions-v1/registry/assignments-http.server";

/** Authorization is enforced by the shared handler on every request. */
export const loader = ({ request, params }: LoaderFunctionArgs) =>
  handleAssignments(request, params.extensionId);
export const action = ({ request, params }: ActionFunctionArgs) =>
  handleAssignments(request, params.extensionId);
