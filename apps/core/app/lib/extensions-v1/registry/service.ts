/** Registry lifecycle used by Core management routes. Decisions bind immutable revisions. */
import {
  RegistryStorageError,
  type RegistryRecord,
  type RegistryRepository,
} from "../storage/registry-repository";
import { isDeepStrictEqual } from "node:util";
import {
  RegistryError,
  type RegistryPolicy,
  validatePolicy,
  validateDisclosureApproval,
} from "./policy";
import { defineRoleSchema, roleIdSchema } from "./roles";

export type RegistryActor = { id: string; registrar: boolean; requestId: string };
export type RegistryAction = "submit" | "approve" | "reject" | "suspend" | "resume" | "revoke";

function fail(code: string, status: number): never {
  throw new RegistryError(code, status);
}

function visible(record: RegistryRecord | null, actor: RegistryActor): RegistryRecord {
  if (!record || (!actor.registrar && record.ownerId !== actor.id)) return fail("not_found", 404);
  return record;
}

function candidate(record: RegistryRecord) {
  return record.revisions.find((r) => r.revision === record.candidateRevision);
}

function approved(record: RegistryRecord) {
  return record.revisions.find((r) => r.revision === record.approvedRevision);
}

function audit(actor: RegistryActor, action: string, reason?: string) {
  return { actorId: actor.id, action, requestId: actor.requestId, reason };
}

/** Return only management data. No credential material is stored in policy revisions. */
export function registryView(record: RegistryRecord) {
  // Validate stored JSON before exposing either revision to the editor.
  const draft = candidate(record);
  const active = approved(record);
  return {
    extension_id: record.id,
    owner_id: record.ownerId,
    status: record.status,
    revision: record.candidateRevision ?? record.approvedRevision,
    version: record.version,
    approved_revision: record.approvedRevision,
    candidate_status: candidate(record)?.status ?? null,
    policy: draft ? validatePolicy(draft.policy) : null,
    approved_policy: active ? validatePolicy(active.policy) : null,
  };
}

/** Only the authenticated management layer may supply actor and ownership facts. */
export function createRegistryService(
  repo: RegistryRepository,
  newId: () => string,
  now = () => new Date(),
) {
  async function get(id: string, actor: RegistryActor) {
    return visible(await repo.get(id), actor);
  }
  // Every policy change creates an immutable candidate, preserving the current approval.
  async function saveDraft(
    current: RegistryRecord,
    policy: RegistryPolicy,
    actor: RegistryActor,
    action: string,
  ) {
    return repo.update(
      current.id,
      current.version,
      (r) => {
        const next = Math.max(...r.revisions.map((v) => v.revision)) + 1;
        if (r.candidateRevision !== null) {
          const old = candidate(r);
          if (old) old.status = "SUPERSEDED";
        }
        r.revisions.push({
          revision: next,
          status: "DRAFT",
          policy,
          decidedBy: null,
          decidedAt: null,
        });
        r.candidateRevision = next;
        if (!r.approvedRevision) r.status = "DRAFT";
      },
      audit(actor, action),
    );
  }
  return {
    async list(actor: RegistryActor, status?: string) {
      return (await repo.list())
        .filter(
          (r) => (actor.registrar || r.ownerId === actor.id) && (!status || r.status === status),
        )
        .map(registryView);
    },
    async get(id: string, actor: RegistryActor) {
      return registryView(await get(id, actor));
    },
    async create(
      input: Partial<Record<keyof RegistryPolicy, RegistryPolicy[keyof RegistryPolicy] | string>>,
      actor: RegistryActor,
      ownerId = actor.id,
      clientReference?: string,
    ) {
      if (!actor.registrar) return fail("access_denied", 403);
      // Role settings require their own registrar-only command, even during creation.
      if (Object.hasOwn(input, "roles")) return fail("invalid_policy", 422);
      const policy = validatePolicy(input);
      const existing = async () => {
        if (!clientReference) return null;
        const found = await repo.getByClientReference(ownerId, clientReference);
        // PostgreSQL JSONB may reorder object keys when reading an earlier request.
        if (found && !isDeepStrictEqual(validatePolicy(found.revisions[0]?.policy), policy)) {
          return fail("revision_conflict", 409);
        }
        return found;
      };
      const found = await existing();
      if (found) return found;
      const record: RegistryRecord = {
        id: newId(),
        ownerId,
        clientReference,
        status: "DRAFT",
        version: 1,
        approvedRevision: null,
        candidateRevision: 1,
        revisions: [{ revision: 1, status: "DRAFT", policy, decidedBy: null, decidedAt: null }],
      };
      try {
        return await repo.create(record, audit(actor, "create"));
      } catch (error) {
        if (
          clientReference &&
          error instanceof RegistryStorageError &&
          error.code === "revision_conflict"
        ) {
          const concurrent = await existing();
          if (concurrent) return concurrent;
        }
        throw error;
      }
    },
    async edit(
      id: string,
      input: Partial<
        Record<
          Exclude<keyof RegistryPolicy, "expires_at">,
          RegistryPolicy[keyof RegistryPolicy] | string
        >
      > & { expires_at?: string | null },
      revision: number,
      actor: RegistryActor,
    ) {
      if (Object.hasOwn(input, "roles")) return fail("invalid_policy", 422);
      const current = await get(id, actor);
      if (current.status === "REVOKED") return fail("invalid_transition", 409);
      if ((current.candidateRevision ?? current.approvedRevision) !== revision)
        return fail("revision_conflict", 409);
      const base = candidate(current) ?? approved(current);
      if (!base) return fail("invalid_transition", 409);
      const { expires_at: expiryChange, ...changes } = input;
      const proposed = { ...validatePolicy(base.policy), ...changes };
      // An explicit null clears the optional expiry. Omission keeps the
      // previous value, preserving existing partial-edit callers.
      if (expiryChange === null) delete proposed.expires_at;
      else if (expiryChange !== undefined) proposed.expires_at = expiryChange;
      const policy = validatePolicy(proposed);
      return saveDraft(current, policy, actor, "edit");
    },
    /** Define a role in a new draft. Only a verified registrar may change role grants. */
    async defineRole(
      id: string,
      roleId: string,
      input: Parameters<typeof defineRoleSchema.safeParse>[0],
      actor: RegistryActor,
    ) {
      if (!actor.registrar) return fail("access_denied", 403);
      const parsed = defineRoleSchema.safeParse(input);
      if (!parsed.success || !roleIdSchema.safeParse(roleId).success)
        return fail("invalid_policy", 422);
      const { revision, ...role } = parsed.data;
      const current = await get(id, actor);
      if (current.status === "REVOKED") return fail("invalid_transition", 409);
      if ((current.candidateRevision ?? current.approvedRevision) !== revision)
        return fail("revision_conflict", 409);
      const base = candidate(current) ?? approved(current);
      if (!base) return fail("invalid_transition", 409);
      const policy = validatePolicy(base.policy);
      // Computed properties preserve role IDs without mutating the approved revision.
      const updated = validatePolicy({ ...policy, roles: { ...policy.roles, [roleId]: role } });
      const saved = await saveDraft(current, updated, actor, "define_role");
      return { role_id: roleId, revision: saved.candidateRevision!, status: "DRAFT" as const };
    },
    async transition(
      id: string,
      action: RegistryAction,
      input: {
        revision: number;
        version: number;
        reason?: string;
        verified_origins?: string[];
      },
      actor: RegistryActor,
    ) {
      if (action !== "submit" && !actor.registrar) return fail("access_denied", 403);
      const current = await get(id, actor);
      if (current.version !== input.version) return fail("revision_conflict", 409);
      if (current.status === "REVOKED") return fail("invalid_transition", 409);
      const isCandidate = action === "submit" || action === "approve" || action === "reject";
      const target = isCandidate ? candidate(current) : approved(current);
      if (!target || target.revision !== input.revision) return fail("revision_conflict", 409);
      if (
        (action === "submit" && target.status !== "DRAFT") ||
        ((action === "approve" || action === "reject") && target.status !== "PENDING") ||
        (action === "suspend" && current.status !== "ACTIVE") ||
        (action === "resume" && current.status !== "SUSPENDED") ||
        (action === "revoke" && !["ACTIVE", "SUSPENDED"].includes(current.status))
      ) {
        return fail("invalid_transition", 409);
      }
      if (action === "approve" || action === "resume" || action === "submit") {
        const policy = validatePolicy(target.policy);
        if (action === "approve") validateDisclosureApproval(policy);
        if (policy.expires_at && new Date(policy.expires_at) <= now())
          return fail("access_denied", 403);
        // Registrar attestation covers each exact origin independently of the homepage.
        if (
          action === "approve" &&
          (input.verified_origins?.length !== policy.allowed_origins.length ||
            policy.allowed_origins.some((o) => !input.verified_origins?.includes(o)) ||
            input.verified_origins?.some((o) => !policy.allowed_origins.includes(o)))
        ) {
          return fail("invalid_policy", 422);
        }
      }
      if (["reject", "suspend", "revoke"].includes(action) && !input.reason)
        return fail("invalid_policy", 422);
      return repo.update(
        id,
        current.version,
        (r) => {
          const rev = isCandidate ? candidate(r)! : approved(r)!;
          if (action === "submit") {
            rev.status = "PENDING";
            if (!r.approvedRevision) r.status = "PENDING";
          } else if (action === "approve" || action === "reject") {
            rev.status = action === "approve" ? "APPROVED" : "REJECTED";
            rev.decidedBy = actor.id;
            rev.decidedAt = now().toISOString();
            if (action === "approve") {
              r.approvedRevision = rev.revision;
              r.candidateRevision = null;
              if (r.status !== "SUSPENDED") r.status = "ACTIVE";
            } else if (!r.approvedRevision) r.status = "REJECTED";
          } else {
            r.status =
              action === "suspend" ? "SUSPENDED" : action === "resume" ? "ACTIVE" : "REVOKED";
          }
        },
        audit(actor, action, input.reason),
      );
    },
    /** Only a current, unexpired approval is eligible for downstream authorization checks. */
    async approvedPolicy(id: string): Promise<RegistryPolicy | null> {
      const record = await repo.get(id);
      if (!record || record.status !== "ACTIVE") return null;
      const rev = approved(record);
      if (!rev || rev.status !== "APPROVED") return null;
      const policy = validatePolicy(rev.policy);
      return policy.expires_at && new Date(policy.expires_at) <= now() ? null : policy;
    },
  };
}
