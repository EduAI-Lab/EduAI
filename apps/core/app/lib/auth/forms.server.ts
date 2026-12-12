import { getRequestSession } from "./request-session.server";
import { previewAccountDenied } from "./student-preview-restrictions.server";
import {
  MultipartBodyInvalidError,
  MultipartBodyTooLargeError,
  readBoundedFormData,
} from "~/lib/multipart.server";

export const AUTH_FORM_BODY_MAX_BYTES = 64 * 1024;

/** Check the original caller before public account forms construct cookie-less auth subrequests.
 * Logout and preview exit do not use this reader. Signed-out visitors can still submit these forms.
 */
export async function readAuthFormData(request: Request): Promise<FormData> {
  if (request.headers.has("cookie") && (await getRequestSession(request))?.user?.isTestStudent) {
    throw previewAccountDenied();
  }
  return readBoundedFormData(request, AUTH_FORM_BODY_MAX_BYTES);
}

export function formBodyErrorResponse(cause: unknown): Response | null {
  if (cause instanceof MultipartBodyTooLargeError) {
    return new Response(JSON.stringify({ error: "PAYLOAD_TOO_LARGE" }), {
      status: 413,
      headers: { "Content-Type": "application/json" },
    });
  }
  if (cause instanceof MultipartBodyInvalidError) {
    return new Response(JSON.stringify({ error: cause.message }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }
  return null;
}
