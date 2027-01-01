/** Common server-side login gate. Neither a role name nor a verified identity alone grants access. */
import type { Prisma } from "@prisma/client";
import { disclosurePolicy } from "./disclosure";
import { editExtensionConsent, readExtensionConsent } from "./consent.server";
import type { CurrentKey } from "./keys.server";
import type { ConsentGuard, GrantGuard } from "./login.server";
import { validatePolicy, type RegistryPolicy } from "./registry/policy";

type Tx = Prisma.TransactionClient;
type Selection = { roleId: string; resourceId: string; scopes: string[] };
type LoginFacts = Selection & {
  extensionId: string;
  actorId: string;
  revision: number;
  credentialEpoch: number;
  provider: "EDUAI" | "EXTENSION";
  consentVersion?: number;
  coreUserId?: string;
  shareProfile?: boolean;
};

/** Trusted assignment and disclosure decisions are mandatory, even in development. */
export type LoginAuthorization = (
  tx: Tx,
  facts: LoginFacts & {
    accountId: string | null;
    policy: RegistryPolicy;
    currentConsentVersion: number;
  },
) => Promise<boolean>;

/** Apply the same live application ceiling at consent, exchange and subsequent use. */
export function createLoginGuard(authorize: LoginAuthorization) {
  async function check(tx: Tx, facts: LoginFacts) {
    const app = await tx.extensionRegistry.findUnique({ where: { id: facts.extensionId } });
    if (
      !app ||
      app.status !== "ACTIVE" ||
      app.approvedRevision !== facts.revision ||
      app.credentialEpoch !== facts.credentialEpoch
    )
      return false;
    const revision = await tx.extensionRegistryRevision.findUnique({
      where: { extensionId_revision: { extensionId: app.id, revision: facts.revision } },
    });
    if (!revision || revision.status !== "APPROVED") return false;
    const policy = validatePolicy(revision.policy);
    if (policy.expires_at && Date.parse(policy.expires_at) <= Date.now()) return false;
    if (policy.login_mode !== "BOTH" && policy.login_mode !== facts.provider) return false;
    if (!Object.hasOwn(policy.roles, facts.roleId)) return false;
    const role = policy.roles[facts.roleId];
    if (
      !role.resource_ids.includes(facts.resourceId) ||
      !facts.scopes.length ||
      facts.scopes.some((scope) => !role.scopes.includes(scope))
    )
      return false;
    const subject = await tx.extensionSubject.findFirst({
      where: { id: facts.actorId, extensionId: app.id, blocked: false },
    });
    if (
      !subject ||
      (facts.consentVersion !== undefined && facts.consentVersion !== subject.consentVersion)
    )
      return false;
    if (facts.provider === "EXTENSION" && (!subject.issuer || subject.issuer !== policy.issuer))
      return false;
    if (facts.provider === "EDUAI" && !subject.coreUserId) return false;
    if (facts.coreUserId && facts.coreUserId !== subject.coreUserId) return false;
    // A known account stays restricted on the extension provider after linking.
    if (subject.coreUserId) {
      const user = await tx.user.findUnique({
        where: { id: subject.coreUserId },
        select: { isActive: true, isTestStudent: true, name: true },
      });
      if (!user?.isActive || user.isTestStudent) return false;
      if (
        facts.provider === "EDUAI" &&
        disclosurePolicy(policy, facts.roleId, "eduai_to_extension") === "REQUIRED" &&
        !user.name?.trim()
      )
        return false;
    }
    const direction = facts.provider === "EDUAI" ? "eduai_to_extension" : "extension_to_eduai";
    const requirement = disclosurePolicy(policy, facts.roleId, direction);
    const consentKey = {
      extensionId: app.id,
      actorId: facts.actorId,
      roleId: facts.roleId,
      revision: facts.revision,
      direction,
    } as const;
    if (facts.shareProfile && requirement === "PSEUDONYMOUS_ONLY") return false;
    if (facts.shareProfile && !policy.disclosure.core_to_extension.includes("display_name"))
      return false;
    if (facts.shareProfile === false && requirement === "REQUIRED") return false;
    // Never persist a consent decision for a denied role or resource. Only
    // Core confirmation carries an outbound choice. A token cannot grant one.
    const authorized = await authorize(tx, {
      ...facts,
      accountId: subject.coreUserId,
      policy,
      currentConsentVersion: subject.consentVersion,
    });
    if (!authorized) return false;
    if (facts.provider === "EDUAI" && facts.shareProfile !== undefined) {
      if (facts.consentVersion === undefined) return false;
      await editExtensionConsent(tx, {
        ...consentKey,
        expectedVersion: facts.consentVersion,
        fields: facts.shareProfile ? ["display_name"] : [],
      });
    }
    if (requirement !== "REQUIRED") return true;
    const current = await readExtensionConsent(tx, consentKey);
    return current?.fields.includes("display_name") === true;
  }
  const consent: ConsentGuard = (tx, input) =>
    check(tx, {
      extensionId: input.extensionId,
      actorId: input.actorId,
      coreUserId: input.coreUserId,
      roleId: input.roleId,
      resourceId: input.resourceId,
      scopes: input.scopes,
      revision: input.revision,
      credentialEpoch: input.credentialEpoch,
      consentVersion: input.consentVersion,
      provider: "EDUAI",
      shareProfile: input.shareProfile,
    });
  const grant: GrantGuard = (tx, input) =>
    check(tx, {
      extensionId: input.extensionId,
      actorId: input.actorId,
      roleId: input.roleId,
      resourceId: input.resourceId,
      scopes: input.scopes,
      revision: input.revision,
      credentialEpoch: input.credentialEpoch,
      consentVersion: input.consentVersion,
      provider: input.sessionId ? "EDUAI" : "EXTENSION",
    });
  async function external(tx: Tx, key: CurrentKey, subjectId: string, context: Selection) {
    return check(tx, {
      ...context,
      extensionId: key.extension_id,
      actorId: subjectId,
      revision: key.revision,
      credentialEpoch: key.credential_epoch,
      provider: "EXTENSION",
    });
  }
  return { consent, grant, external };
}
