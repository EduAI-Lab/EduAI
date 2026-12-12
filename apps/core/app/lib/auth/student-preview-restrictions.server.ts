/** Authorization for personal-account actions on a course-owned preview identity. */
export const PREVIEW_ACCOUNT_DENIED = "Account changes are unavailable in student preview";

/** Return the same non-cacheable denial for forms and resource APIs, without echoing input. */
export function previewAccountDenied() {
  return Response.json(
    { error: PREVIEW_ACCOUNT_DENIED },
    {
      status: 403,
      headers: { "Cache-Control": "no-store" },
    },
  );
}
