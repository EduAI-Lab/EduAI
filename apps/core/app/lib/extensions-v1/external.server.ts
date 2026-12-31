/** Internal external-identity exchange for authenticated extension backends. */
import { createHash, createPublicKey, randomBytes, verify, type KeyObject } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import { z } from "zod";
import { createGrant } from "./login.server";
import { resolveExternalSubject } from "./subjects.server";
import type { verifyKey } from "./keys.server";
import { validatePolicy } from "./registry/policy";
import { projectProfile, disclosurePolicy, DisclosureError } from "./disclosure";
import { editExtensionConsent, lockExtensionConsentSubject } from "./consent.server";

type Key = NonNullable<Awaited<ReturnType<typeof verifyKey>>>;
type Tx = Prisma.TransactionClient;
type Context = { roleId: string; resourceId: string; scopes: string[] };

/** Server-owned, reviewed configuration. Keys are pinned locally and never selected by URL. */
export type ExternalTrust = {
  issuer: string;
  audience: string;
  keys: Readonly<Record<string, { algorithm: "RS256" | "EdDSA"; publicKey: KeyObject }>>;
  /** Receiver and purpose approval from server configuration. Missing approval denies sharing. */
  inboundDisclosure?: { recipientFields: readonly string[]; purposeFields: readonly string[] };
};

/** Return trust only for currently approved external login modes. Authorization must recheck
 * the live role, resource, scopes and linked-account restrictions within the transaction. */
type Dependencies = {
  verifyKey: typeof verifyKey;
  currentKey: (tx: Tx, keyId: string) => Promise<Key | null>;
  trust: (tx: Tx, key: Key) => Promise<ExternalTrust | null>;
  authorize: (tx: Tx, key: Key, subjectId: string, context: Context) => Promise<boolean>;
};

/** Resolve only approved issuer metadata against deployment-pinned public keys. The
 * registry verifier is a local configuration identifier, never a URL to fetch. */
export function createRegistryExternalTrustResolver(pins: ReadonlyMap<string, ExternalTrust>) {
  return async (tx: Tx, key: Key): Promise<ExternalTrust | null> => {
    const revision = await tx.extensionRegistryRevision.findUnique({
      where: { extensionId_revision: { extensionId: key.extension_id, revision: key.revision } },
    });
    if (!revision || revision.status !== "APPROVED") return null;
    const policy = validatePolicy(revision.policy);
    if (policy.login_mode === "EDUAI" || !policy.verifier || !policy.issuer || !policy.audience)
      return null;
    const pin = pins.get(policy.verifier);
    if (!pin || pin.issuer !== policy.issuer || pin.audience !== policy.audience) return null;
    return pin;
  };
}

export class ExternalLoginError extends Error {
  constructor(
    public readonly code:
      | "invalid_client"
      | "unauthorized_client"
      | "invalid_grant"
      | "invalid_scope",
  ) {
    super(code);
  }
}

function reject(code: ExternalLoginError["code"] = "invalid_grant"): never {
  throw new ExternalLoginError(code);
}

function hash(...parts: string[]) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

/** Serialize logout with exchange for the same issuer session, including first use. */
async function lockSourceSession(tx: Tx, sourceSession: string) {
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${sourceSession}, 0))`;
}

const identifier = z.string().regex(/^[A-Za-z0-9_-]{1,200}$/);
// Only resource identifiers may carry the external namespace. Both challenge
// creation and proof consumption must match the authorization boundary.
const resourceIdentifier = z
  .string()
  .max(200)
  .regex(/^(?:external:)?[A-Za-z0-9_-]+$/);
const contextSchema = z
  .object({
    roleId: identifier,
    resourceId: resourceIdentifier,
    scopes: z.array(z.string().min(1).max(100)).min(1).max(50),
  })
  .strict();
const common = {
  iss: z.string().min(1).max(2048),
  aud: z.string().min(1).max(200),
  jti: identifier,
  iat: z.number().int().nonnegative(),
  exp: z.number().int().positive(),
  sid: identifier,
};
const assertionSchema = z
  .object({
    ...common,
    sub: identifier,
    nonce: identifier,
    auth_time: z.number().int().nonnegative(),
    share_profile: z.boolean().optional(),
    consent_version: z.number().int().nonnegative().optional(),
    profile: z
      .object({ display_name: z.string().trim().min(1).max(120).optional() })
      .strict()
      .optional(),
  })
  .strict();
const logoutSchema = z.object(common).strict();
const headerSchema = z
  .object({ alg: z.enum(["RS256", "EdDSA"]), kid: identifier, typ: z.string() })
  .strict();

function decode<T>(part: string, schema: z.ZodType<T>): T {
  if (!/^[A-Za-z0-9_-]+$/.test(part)) return reject();
  const bytes = Buffer.from(part, "base64url");
  if (bytes.toString("base64url") !== part) return reject();
  try {
    const parsed = schema.safeParse(JSON.parse(bytes.toString("utf8")));
    if (!parsed.success) return reject();
    return parsed.data;
  } catch {
    return reject();
  }
}

/** Verify the original signed bytes against the pinned key and reject unexpected claims
 * before any data reaches storage or logs. Distinct types prevent logout token substitution. */
export function verifyExternalAssertion(
  token: string,
  trust: ExternalTrust,
  kind: "login" | "logout",
  now: Date,
) {
  if (!z.string().min(1).max(16384).safeParse(token).success) return reject();
  const parts = token.split(".");
  if (parts.length !== 3) return reject();
  const [head, body, signature] = parts;
  const header = decode(head, headerSchema);
  if (header.typ !== (kind === "login" ? "external-login+jwt" : "external-logout+jwt"))
    return reject();
  const pinned = Object.hasOwn(trust.keys, header.kid) ? trust.keys[header.kid] : undefined;
  if (!pinned || pinned.algorithm !== header.alg || !/^[A-Za-z0-9_-]+$/.test(signature))
    return reject();
  const key = pinned.publicKey;
  if (
    pinned.algorithm === "EdDSA"
      ? key.asymmetricKeyType !== "ed25519"
      : key.asymmetricKeyType !== "rsa" || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048
  )
    return reject();
  const sig = Buffer.from(signature, "base64url");
  if (sig.toString("base64url") !== signature) return reject();
  try {
    if (
      !verify(
        pinned.algorithm === "RS256" ? "RSA-SHA256" : null,
        Buffer.from(`${head}.${body}`),
        key,
        sig,
      )
    )
      return reject();
  } catch {
    return reject();
  }
  const claims = kind === "login" ? decode(body, assertionSchema) : decode(body, logoutSchema);
  const seconds = Math.floor(now.getTime() / 1000);
  if (
    claims.iss !== trust.issuer ||
    claims.aud !== trust.audience ||
    claims.iat > seconds ||
    claims.exp <= seconds ||
    claims.exp <= claims.iat ||
    claims.exp - claims.iat > 300
  )
    return reject();
  // A newly signed assertion cannot make an old provider session freshly authenticated.
  if (kind === "login") {
    const login = assertionSchema.safeParse(claims);
    if (!login.success || login.data.auth_time > claims.iat || seconds - login.data.auth_time > 300)
      return reject();
  }
  return claims;
}

/** Construct the internal adapter. Both steps authenticate the backend and lock its current
 * registration before consulting trust. All proof consumption and grant writes commit together. */
export function createExternalLoginService(
  db: PrismaClient,
  deps: Dependencies,
  clock = () => new Date(),
) {
  async function authenticated<T>(
    credentials: { keyId: string; secret: string },
    run: (tx: Tx, key: Key, trust: ExternalTrust, now: Date) => Promise<T>,
  ) {
    const verified = await deps.verifyKey(credentials.keyId, credentials.secret);
    if (!verified) return reject("invalid_client");
    return db.$transaction(async (tx) => {
      const key = await deps.currentKey(tx, verified.key_id);
      if (
        !key ||
        key.extension_id !== verified.extension_id ||
        key.revision !== verified.revision ||
        key.credential_epoch !== verified.credential_epoch
      )
        return reject("invalid_client");
      const trust = await deps.trust(tx, key);
      if (!trust || !trust.issuer || !trust.audience || !Object.keys(trust.keys).length)
        return reject("unauthorized_client");
      return run(tx, key, trust, clock());
    });
  }

  return {
    /** Create a short-lived challenge bound to this key and requested capability. */
    challenge(credentials: { keyId: string; secret: string }, input: Context) {
      return authenticated(credentials, async (tx, key, _trust, now) => {
        const parsed = contextSchema.safeParse(input);
        if (!parsed.success) return reject();
        const context = parsed.data;
        if (
          new Set(context.scopes).size !== context.scopes.length ||
          context.scopes.some((s) => !key.scopes.includes(s))
        )
          return reject("invalid_scope");
        if (!key.resource_ids.includes(context.resourceId)) return reject("invalid_scope");
        const nonce = randomBytes(32).toString("base64url");
        await tx.extensionProof.create({
          data: {
            digest: hash("external-nonce", nonce),
            extensionId: key.extension_id,
            kind: "EXTERNAL_NONCE",
            data: {
              ...context,
              keyId: key.key_id,
              revision: key.revision,
              credentialEpoch: key.credential_epoch,
            },
            expiresAt: new Date(now.getTime() + 60_000),
            createdAt: now,
          },
        });
        return { nonce, expires_in: 60 };
      });
    },

    /** Consume nonce and issuer assertion ID once, resolve the scoped subject, then authorize. */
    async exchange(
      credentials: { keyId: string; secret: string },
      nonce: string,
      assertion: string,
    ) {
      if (!identifier.safeParse(nonce).success) return reject();
      try {
        return await authenticated(credentials, async (tx, key, trust, now) => {
          const verified = verifyExternalAssertion(assertion, trust, "login", now);
          const parsed = assertionSchema.safeParse(verified);
          if (!parsed.success || parsed.data.nonce !== nonce) return reject();
          const claims = parsed.data;
          // A profile requires an explicit signed choice and a current consent fence.
          if (
            (claims.share_profile === undefined) !== (claims.consent_version === undefined) ||
            (claims.profile !== undefined && !claims.share_profile) ||
            (claims.share_profile === true && !claims.profile?.display_name)
          )
            return reject();
          const digest = hash("external-nonce", nonce);
          const proof = await tx.extensionProof.findUnique({ where: { digest } });
          if (
            !proof ||
            proof.extensionId !== key.extension_id ||
            proof.kind !== "EXTERNAL_NONCE" ||
            proof.consumedAt ||
            proof.expiresAt <= now
          )
            return reject();
          const data = z
            .object({
              roleId: identifier,
              resourceId: resourceIdentifier,
              scopes: z.array(z.string()),
              keyId: z.string(),
              revision: z.number(),
              credentialEpoch: z.number(),
            })
            .strict()
            .safeParse(proof.data);
          if (
            !data.success ||
            data.data.keyId !== key.key_id ||
            data.data.revision !== key.revision ||
            data.data.credentialEpoch !== key.credential_epoch
          )
            return reject();
          const { roleId, resourceId, scopes } = data.data;
          if (scopes.some((s) => !key.scopes.includes(s)) || !key.resource_ids.includes(resourceId))
            return reject("invalid_scope");
          const sourceSession = hash(
            "external-session",
            key.extension_id,
            trust.issuer,
            claims.sid,
          );
          await lockSourceSession(tx, sourceSession);
          // A logout can precede exchange of an otherwise valid signed assertion.
          if (await tx.extensionProof.findUnique({ where: { digest: sourceSession } }))
            return reject();
          const consumed = await tx.extensionProof.updateMany({
            where: { digest, consumedAt: null, expiresAt: { gt: now } },
            data: { consumedAt: now },
          });
          if (consumed.count !== 1) return reject();
          // The unique digest also prevents the same assertion ID being used with another nonce.
          await tx.extensionProof.create({
            data: {
              digest: hash("external-jti", key.extension_id, trust.issuer, claims.jti),
              extensionId: key.extension_id,
              kind: "EXTERNAL_JTI",
              data: {},
              expiresAt: new Date(claims.exp * 1000),
              consumedAt: now,
              createdAt: now,
            },
          });
          const subject = await resolveExternalSubject(tx, {
            extensionId: key.extension_id,
            issuer: trust.issuer,
            externalRef: claims.sub,
          });
          if (subject.blocked) return reject();
          const context = { roleId, resourceId, scopes };
          const revision = await tx.extensionRegistryRevision.findUnique({
            where: {
              extensionId_revision: { extensionId: key.extension_id, revision: key.revision },
            },
          });
          if (!revision || revision.status !== "APPROVED") return reject();
          const policy = validatePolicy(revision.policy);
          const role = Object.hasOwn(policy.roles, roleId) ? policy.roles[roleId] : undefined;
          if (!role || ((role.privileged || roleId === "admin") && !subject.coreUserId))
            return reject("invalid_scope");
          const locked = await lockExtensionConsentSubject(tx, {
            extensionId: key.extension_id,
            actorId: subject.id,
          });
          if (
            !locked ||
            (claims.consent_version !== undefined &&
              claims.consent_version !== locked.consentVersion)
          )
            return reject();
          const direction = "extension_to_eduai" as const;
          const mode = disclosurePolicy(policy, roleId, direction);
          const fields = claims.share_profile ? Object.keys(claims.profile ?? {}) : [];
          if (mode === "PSEUDONYMOUS_ONLY" && (claims.share_profile || claims.profile))
            throw new DisclosureError("disclosure_denied");
          // Project before writing anything. Strict signed schemas reject nested or unsolicited fields.
          const projected = projectProfile({
            policy,
            roleId,
            direction,
            subject: subject.id,
            verified: true,
            consentFields: fields,
            recipientFields: trust.inboundDisclosure?.recipientFields ?? [],
            purposeFields: trust.inboundDisclosure?.purposeFields ?? [],
            profile: claims.profile ?? {},
            requestedFields: fields,
          });
          if (fields.some((field) => field !== "display_name" || !projected.display_name))
            throw new DisclosureError("disclosure_denied");
          if (claims.share_profile !== undefined) {
            await editExtensionConsent(tx, {
              extensionId: key.extension_id,
              actorId: subject.id,
              roleId,
              direction,
              revision: key.revision,
              expectedVersion: locked.consentVersion,
              fields,
            });
          }
          const current = await tx.extensionSubject.findFirst({
            where: { id: subject.id, extensionId: key.extension_id, blocked: false },
          });
          if (!current) return reject();
          if (!(await deps.authorize(tx, key, subject.id, context))) return reject("invalid_scope");
          const grant = await createGrant(
            tx,
            {
              extensionId: key.extension_id,
              actorId: subject.id,
              keyId: key.key_id,
              revision: key.revision,
              credentialEpoch: key.credential_epoch,
              consentVersion: current.consentVersion,
              ...context,
              sourceSession,
            },
            async (inner) => deps.authorize(inner, key, subject.id, context),
          );
          return {
            access_token: grant.token,
            token_type: "Bearer" as const,
            scope: scopes.join(" "),
            expires_in: Math.max(0, Math.floor((grant.expiresAt.getTime() - now.getTime()) / 1000)),
          };
        });
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")
          return reject();
        throw error;
      }
    },

    /** Revoke only the verified issuer's session. Repeated logout events are harmless. */
    revoke(credentials: { keyId: string; secret: string }, assertion: string) {
      return authenticated(credentials, async (tx, key, trust, now) => {
        const claims = verifyExternalAssertion(assertion, trust, "logout", now);
        const sourceSession = hash("external-session", key.extension_id, trust.issuer, claims.sid);
        await lockSourceSession(tx, sourceSession);
        // Keep a tombstone so an outstanding assertion cannot recreate a logged-out session.
        await tx.extensionProof.upsert({
          where: { digest: sourceSession },
          update: {},
          create: {
            digest: sourceSession,
            extensionId: key.extension_id,
            kind: "EXTERNAL_LOGOUT",
            data: {},
            expiresAt: new Date("9999-12-31T23:59:59.999Z"),
            consumedAt: now,
            createdAt: now,
          },
        });
        await tx.extensionGrant.updateMany({
          where: { extensionId: key.extension_id, sourceSession, revokedAt: null },
          data: { revokedAt: now },
        });
        return {};
      });
    },
  };
}
