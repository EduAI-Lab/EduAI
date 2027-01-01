/** Synthetic v1 migration rehearsal. No permission is issued by these tests. */
import { describe, expect, it } from "vitest";
import {
  extensionScopes,
  loginModes,
  identityPolicies,
  previewRegistration,
  type RegistrationPreview,
} from "../../lib/extensions-v1/catalog";

const demo: RegistrationPreview = {
  loginMode: "BOTH",
  provider: "EXTENSION",
  identityPolicy: "OPTIONAL",
  privileged: false,
  verifiedIdentity: true,
  consent: { toEduAI: false, toExtension: true },
  actorRef: "psu_demo",
  extensionId: "ext_demo",
  assignmentExtensionId: "ext_demo",
  revision: 1,
  approvedRevision: 1,
  requestedScope: "completion:execute",
  application: extensionScopes,
  key: extensionScopes,
  role: ["completion:execute"],
  resource: ["completion:execute"],
  account: { linked: false },
};

describe("phase 1 registration preview", () => {
  for (const loginMode of loginModes)
    for (const identityPolicy of identityPolicies) {
      it(loginMode + " / " + identityPolicy + " keeps disclosure directional", () => {
        const preview = previewRegistration({
          ...demo,
          loginMode,
          identityPolicy,
          provider: loginMode === "EDUAI" ? "EDUAI" : "EXTENSION",
          account: { linked: true, grants: extensionScopes },
        });
        expect(preview).toEqual({
          result: "eligible_in_preview",
          toEduAI: identityPolicy === "REQUIRED" ? "identified" : "pseudonym",
          toExtension: identityPolicy === "PSEUDONYMOUS_ONLY" ? "pseudonym" : "identified",
        });
      });
    }
  const denied: Partial<RegistrationPreview>[] = [
    { actorRef: "" },
    { assignmentExtensionId: "other" },
    { approvedRevision: 2 },
    { requestedScope: "legacy:admin" },
    { privileged: true },
    { loginMode: "EDUAI" },
    { identityPolicy: "REQUIRED", verifiedIdentity: false },
    { account: { linked: true, grants: [] } },
    { role: [] },
    { key: [] },
    { application: [] },
    { resource: [] },
  ];
  for (const change of denied) {
    it("blocks " + JSON.stringify(change), () => {
      expect(previewRegistration({ ...demo, ...change }).result).toBe("blocked");
    });
  }
});
