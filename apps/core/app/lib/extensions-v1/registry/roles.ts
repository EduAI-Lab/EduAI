/** Role schemas for registrar commands and immutable application policy revisions. */
import { z } from "zod";
import { identityPolicies } from "../catalog";

const roleValues = z.array(z.string().min(1).max(2048)).max(100);

/** Live Core permissions required in addition to an explicit extension assignment. */
export const corePermissions = ["developer", "admin"] as const;

/** Role IDs are application-local and cannot encode paths or reserved object properties. */
export const roleIdSchema = z
  .string()
  .regex(/^[a-z][a-z0-9_-]{0,63}$/)
  .refine((id) => !["constructor", "prototype", "__proto__"].includes(id));

export const rolePolicySchema = z
  .object({
    scopes: roleValues,
    resource_ids: roleValues,
    identity_policy: z.enum(identityPolicies),
    privileged: z.boolean().optional(),
    core_permissions: z.array(z.enum(corePermissions)).max(corePermissions.length).optional(),
    eduai_to_extension: z.enum(identityPolicies).optional(),
    extension_to_eduai: z.enum(identityPolicies).optional(),
  })
  .strict();

/** Management input includes the revision fence and an explicit identity policy. */
export const defineRoleSchema = rolePolicySchema.extend({
  revision: z.number().int().positive(),
  resource_ids: roleValues.default([]),
});
export type RolePolicy = z.infer<typeof rolePolicySchema>;
