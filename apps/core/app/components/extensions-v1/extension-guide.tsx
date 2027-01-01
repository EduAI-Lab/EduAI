/** Provide task-specific instructions beside the extension management controls. */
const guidance = {
  list: {
    title: "Manage extensions",
    steps: [
      "Search or filter the list, then open a registration to review its status and available controls.",
      "Registrars can register a new application. Owners can edit and submit their own drafts.",
      "After approval, a registrar can issue a backend credential and review activity in the registration.",
    ],
  },
  new: {
    title: "Register an application",
    steps: [
      "Enter the application URL and exact HTTPS origins. Add callback and logout URLs used by the application.",
      "Choose the login mode, identity policy, scopes and resources. Define roles within those limits and require identity for privileged roles.",
      "Save the draft and submit it for review. A registrar verifies each origin and approves the revision before issuing a key.",
    ],
  },
  registration: {
    title: "Review the registration",
    steps: [
      "Check the application URLs, login mode and identity-sharing rules in the policy.",
      "Review each role’s scopes and resources against the application limits. Save changes as a new draft and submit it for review.",
      "A registrar verifies origins and approves or rejects the submitted revision. Approval alone does not issue a credential.",
    ],
  },
  assignments: {
    title: "Assign roles to users",
    steps: [
      "Choose the identity provider, approved role and resource. Search for an eligible EduAI account by name or email, or enter the extension’s verified subject reference.",
      "Grant the role after confirming the account. Privileged roles require a linked EduAI identity.",
      "Revoke assignments when access ends. Existing grants are invalidated when assignments change.",
    ],
  },
  credentials: {
    title: "Manage backend credentials",
    steps: [
      "Use HTTPS and confirm the registration has an active approved revision before issuing or rotating a key.",
      "Copy the secret when it appears and store it in the application’s server-side secret store. The secret is shown only once.",
      "Check expiry and permissions in the key list. Rotate when needed and revoke compromised or retired keys.",
    ],
  },
  reports: {
    title: "Inspect activity and documentation",
    steps: [
      "Filter the redacted activity by transaction, key, role or resource to investigate requests.",
      "Select an active key, role and resource to preview the documentation available to that combination.",
      "The preview is read-only. Use the backend request template with a valid grant to download the permitted document.",
    ],
  },
  rehearsal: {
    title: "Use the registration rehearsal",
    steps: [
      "Choose example settings and run the simulation to explore how policy decisions work.",
      "Review the result before creating a real registration. Simulation does not issue keys or grant access.",
    ],
  },
};
/** Keep instructions visible and navigable for keyboard and screen-reader users. */
export function ExtensionGuide({ page }: { page: string }) {
  const guide = Object.hasOwn(guidance, page)
    ? guidance[page as keyof typeof guidance]
    : guidance.list;
  return (
    <section
      aria-labelledby="extension-guide-heading"
      className="rounded-xl border bg-card p-5 shadow-sm"
    >
      <h2 id="extension-guide-heading" className="font-semibold">
        {guide.title}
      </h2>
      <ol className="mt-3 list-decimal space-y-2 pl-5 text-sm text-muted-foreground">
        {guide.steps.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
    </section>
  );
}
