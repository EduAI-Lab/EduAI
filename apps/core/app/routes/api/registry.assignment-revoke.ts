/** Registrar-only assignment withdrawal. */
import type { ActionFunctionArgs } from "react-router";
import { handleAssignments } from "~/lib/extensions-v1/registry/assignments-http.server";

/** Revocation invalidates outstanding grants for the subject. */
export const action = ({ request, params }: ActionFunctionArgs) =>
  handleAssignments(request, params.extensionId, params.assignmentId);
