/** HTTP adapter for extension sign-in. Core cookies remain on Core, and backend
 * credentials never enter the consent page. All decisions use live services.
 */
import { createPublicKey, createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { projectCoreProfile } from "./profile.server";
import { auth, authBaseURL } from "~/lib/auth/server";
import prisma from "~/lib/prisma.server";
import {
  createExtensionAuthorization,
  authorizeExtensionLogin,
  switchExtensionRole,
} from "./authorization.server";
import {
  startAuthorization,
  resumeAuthorization,
  confirmAuthorization,
  exchangeAuthorization,
  revokeGrant,
  validateGrantInTx,
  grantDigest,
  LoginError,
} from "./login.server";
import { verifyKey, currentKey } from "./keys.server";
import {
  beginSubjectLink,
  confirmSubjectLink,
  resolveCoreSubject,
  SubjectError,
} from "./subjects.server";
import {
  createExternalLoginService,
  createRegistryExternalTrustResolver,
  ExternalLoginError,
  type ExternalTrust,
} from "./external.server";
import { RegistryError, validatePolicy } from "./registry/policy";
import { disclosurePolicy } from "./disclosure";
import { resolveExtensionAssignment } from "./assignment.server";
import { ConsentError } from "./consent.server";

const base = "/api/extensions/v1";
const origin = new URL(authBaseURL).origin;
const guards = createExtensionAuthorization();
const secret = z.string().min(1).max(8192);
const id = z.string().min(1).max(200);
const externalInput = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("challenge"),
      role_id: id,
      resource_id: id,
      scopes: z.array(id).min(1).max(100),
    })
    .strict(),
  z.object({ action: z.literal("exchange"), nonce: secret, assertion: secret }).strict(),
  z.object({ action: z.literal("revoke"), assertion: secret }).strict(),
]);
/** Pins are deployment configuration. Missing or malformed configuration disables
 * external login; no issuer URL or key is fetched from a request.
 */
function pins(): ReadonlyMap<string, ExternalTrust> {
  const result = new Map<string, ExternalTrust>();
  try {
    const schema = z.record(
      z.string(),
      z
        .object({
          issuer: z.string().url(),
          audience: id,
          keys: z.record(
            z.string(),
            z
              .object({
                algorithm: z.enum(["RS256", "EdDSA"]),
                publicKey: z.string(),
              })
              .strict(),
          ),
        })
        .strict(),
    );
    const values = schema.parse(JSON.parse(process.env.EXTENSION_EXTERNAL_TRUST_JSON ?? "{}"));
    for (const [name, value] of Object.entries(values)) {
      const keys: Record<string, ExternalTrust["keys"][string]> = {};
      for (const [kid, pin] of Object.entries(value.keys)) {
        const publicKey = createPublicKey(pin.publicKey);
        if (
          (pin.algorithm === "RS256" && publicKey.asymmetricKeyType !== "rsa") ||
          (pin.algorithm === "EdDSA" && publicKey.asymmetricKeyType !== "ed25519")
        )
          return new Map();
        keys[kid] = { algorithm: pin.algorithm, publicKey };
      }
      result.set(name, { ...value, keys });
    }
  } catch {
    return new Map();
  }
  return result;
}

function response<T extends object>(body: T, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
}
function redirect(location: string) {
  return new Response(null, {
    status: 302,
    headers: { Location: location, "Cache-Control": "private, no-store" },
  });
}
function bad(code = "invalid_request", status = 400) {
  return response({ error: code }, status);
}
// Project only after rechecking the grant. An external sign-in does not
// establish consent to send a linked Core user's name back to the issuer.
async function tokenView(token: string) {
  return prisma.$transaction(
    async (tx) => {
      const hint = await tx.extensionGrant.findUnique({
        where: { digest: grantDigest(token) },
        select: { keyId: true },
      });
      if (!hint) throw new LoginError("invalid_grant");
      const grant = await validateGrantInTx(tx, token, hint.keyId, guards.grant);
      if (!grant) throw new LoginError("invalid_grant");
      const actor = grant.sessionId
        ? await projectCoreProfile(
            tx,
            {
              keyId: grant.keyId,
              token,
              recipientFields: ["display_name"],
              purposeFields: ["display_name"],
            },
            guards.grant,
          )
        : { sub: grant.actorId };
      return {
        access_token: token,
        token_type: "Bearer",
        scope: grant.scopes.join(" "),
        role_id: grant.roleId,
        resource_id: grant.resourceId,
        expires_in: Math.max(0, Math.floor((grant.expiresAt.getTime() - Date.now()) / 1000)),
        ...actor,
      };
    },
    { isolationLevel: "Serializable" },
  );
}

function credentials(request: Request) {
  const header = request.headers.get("authorization") ?? "";
  const match = /^Basic ([A-Za-z0-9+/]+={0,2})$/i.exec(header);
  if (!match) throw new LoginError("invalid_client");
  const decoded = Buffer.from(match[1], "base64").toString("utf8");
  const separator = decoded.indexOf(":");
  if (separator < 1 || separator > 100 || decoded.length > 357)
    throw new LoginError("invalid_client");
  return { keyId: decoded.slice(0, separator), secret: decoded.slice(separator + 1) };
}
function parameters(values: URLSearchParams, allowed: string[]) {
  const result: Record<string, string> = {};
  for (const [key, value] of values.entries()) {
    if (!allowed.includes(key) || key in result || value.length > 8192)
      throw new LoginError("invalid_request");
    result[key] = value;
  }
  return result;
}
async function form(request: Request, allowed: string[]) {
  if (!request.headers.get("content-type")?.startsWith("application/x-www-form-urlencoded"))
    throw new LoginError("invalid_request");
  return parameters(new URLSearchParams(await request.text()), allowed);
}
function escape(value: string) {
  return value.replace(
    /[&<>"']/g,
    (char) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[char]!,
  );
}

// The user can compare the same account label on the extension and Core.
// A label never authorizes a link or substitutes for the two live proofs.
function externalLinkLabel(extensionId: string, actorId: string) {
  const suffix = createHash("sha256")
    .update(JSON.stringify(["link-label-v1", extensionId, actorId]))
    .digest("hex")
    .slice(0, 8);
  return "External account · " + suffix;
}

/** Local confirmation labels never disclose provider claims or raw subject references.
 * The external label is scoped to this application and stable across sessions.
 */
export function linkConfirmationLabels(
  appName: string,
  coreName: string,
  extensionId: string,
  actorId: string,
) {
  return {
    app: appName,
    core: coreName || "Your EduAI account",
    external: externalLinkLabel(extensionId, actorId),
  };
}
/** Render only currently eligible role/resource pairs for the authenticated Core
 * session. Confirmation rechecks the same policy and consumes the consent proof.
 */
async function consentPage(request: Request, continuation: string) {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) {
    const next = base + "/oauth/authorize?continuation=" + encodeURIComponent(continuation);
    return redirect("/auth/login?redirect=" + encodeURIComponent(next));
  }
  const resumed = await resumeAuthorization(continuation, request);
  const options = await prisma.$transaction(async (tx) => {
    const app = await tx.extensionRegistry.findUniqueOrThrow({
      where: { id: resumed.extensionId },
    });
    if (app.approvedRevision === null) return [];
    const rev = await tx.extensionRegistryRevision.findUniqueOrThrow({
      where: { extensionId_revision: { extensionId: app.id, revision: app.approvedRevision } },
    });
    const policy = validatePolicy(rev.policy);
    const subject = await resolveCoreSubject(tx, {
      extensionId: app.id,
      coreUserId: session.user.id,
    });
    const rows = await tx.extensionAssignment.findMany({
      where: {
        extensionId: app.id,
        actorId: subject.id,
        revision: app.approvedRevision,
        revokedAt: null,
      },
    });
    const choices: { role: string; resource: string; mode: string }[] = [];
    for (const row of rows) {
      const role = Object.hasOwn(policy.roles, row.roleId) ? policy.roles[row.roleId] : null;
      // The consent screen must offer only roles that cover the entire request.
      if (
        !role ||
        !role.resource_ids.includes(row.resourceId) ||
        resumed.scopes.some((scope) => !role.scopes.includes(scope))
      )
        continue;
      const allowed = await authorizeExtensionLogin(tx, {
        extensionId: app.id,
        actorId: subject.id,
        roleId: row.roleId,
        resourceId: row.resourceId,
        scopes: resumed.scopes,
        revision: app.approvedRevision,
        credentialEpoch: app.credentialEpoch,
        provider: "EDUAI",
        accountId: session.user.id,
        coreUserId: session.user.id,
        policy,
        currentConsentVersion: subject.consentVersion,
      });
      if (allowed && row.startsAt <= new Date() && (!row.expiresAt || row.expiresAt > new Date()))
        choices.push({
          role: row.roleId,
          resource: row.resourceId,
          mode: disclosurePolicy(policy, row.roleId, "eduai_to_extension"),
        });
    }
    return policy.disclosure.core_to_extension.includes("display_name")
      ? choices
      : choices.map((choice) => ({ ...choice, mode: "PSEUDONYMOUS_ONLY" }));
  });
  // A separate choice per role prevents disclosure consent from being inferred
  // from a role switch. REQUIRED needs an explicit checked choice too.
  const forms = options
    .map(
      (item) => `<form method="post" action="${base}/oauth/consent">
    <input type="hidden" name="consent" value="${escape(resumed.consent)}">
    <input type="hidden" name="selection" value="${escape(JSON.stringify([item.role, item.resource, item.mode]))}">
    <p>${escape(item.role + " · " + item.resource)}</p>
    ${item.mode === "PSEUDONYMOUS_ONLY" ? "<p>Share a pseudonymous ID only.</p>" : `<label><input type="checkbox" name="share_profile" value="true" ${item.mode === "REQUIRED" ? "required" : ""}> Share my display name with this extension</label>`}
    <button name="decision" value="allow">Allow</button></form>`,
    )
    .join("");
  const html = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Extension consent</title>
  <h1>Authorize extension</h1><p>${escape(resumed.extensionId)}</p><p>Requested: ${escape(resumed.scopes.join(", "))}</p>
  <p>The extension receives a pseudonymous ID in every case.</p>${forms}
  <form method="post" action="${base}/oauth/consent"><input type="hidden" name="consent" value="${escape(resumed.consent)}">
  <button name="decision" value="deny" formnovalidate>Cancel</button></form></html>`;
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "private, no-store",
      // Navigation form POSTs need a non-null Origin for the CSRF check.
      "Referrer-Policy": "strict-origin",
      "Content-Security-Policy":
        "default-src 'none'; form-action 'self' " +
        resumed.callbackOrigin +
        "; frame-ancestors 'none'; base-uri 'none'",
    },
  });
}

/** Handle only the registered lifecycle routes. Errors never include secrets or
 * raw provider exceptions. The outer route enforces transport and request IDs.
 */
export async function handleConsumerIdentity(
  request: Request,
  requestId: string,
  operation: string,
) {
  try {
    if (operation === "oauth/authorize" && request.method === "GET") {
      const p = parameters(new URL(request.url).searchParams, [
        "continuation",
        "response_type",
        "client_id",
        "redirect_uri",
        "scope",
        "state",
        "code_challenge",
        "code_challenge_method",
      ]);
      if (p.continuation) {
        if (Object.keys(p).length !== 1) return bad();
        return await consentPage(request, p.continuation);
      }
      if (p.response_type !== "code") return bad();
      const continuation = await startAuthorization({
        extensionId: p.client_id,
        redirectUri: p.redirect_uri,
        scopes: (p.scope ?? "").split(" "),
        state: p.state,
        challenge: p.code_challenge,
        challengeMethod: p.code_challenge_method,
      });
      return redirect(base + "/oauth/authorize?continuation=" + encodeURIComponent(continuation));
    }
    if (operation === "oauth/consent" && request.method === "POST") {
      const p = await form(request, ["consent", "selection", "share_profile", "decision"]);
      if (
        !["allow", "deny"].includes(p.decision) ||
        (p.share_profile && p.share_profile !== "true")
      )
        return bad();
      const parsed = z
        .tuple([id, id, z.string()])
        .safeParse(p.decision === "allow" ? JSON.parse(p.selection ?? "null") : []);
      if (p.decision === "allow" && !parsed.success) return bad();
      const values = parsed.success ? parsed.data : [];
      const location = await confirmAuthorization(
        p.consent,
        request,
        origin,
        {
          allow: p.decision === "allow",
          roleId: values[0],
          resourceId: values[1],
          shareProfile: p.share_profile === "true",
        },
        guards.consent,
      );
      return redirect(location);
    }
    if (operation === "oauth/token" && request.method === "POST") {
      const client = credentials(request);
      const p = await form(request, ["grant_type", "code", "redirect_uri", "code_verifier"]);
      if (p.grant_type !== "authorization_code") return bad("unsupported_grant_type");
      const grant = await exchangeAuthorization(
        { ...client, code: p.code, redirectUri: p.redirect_uri, verifier: p.code_verifier },
        guards.grant,
      );
      return response(await tokenView(grant.token));
    }
    if (operation === "oauth/revoke" && request.method === "POST") {
      const client = credentials(request);
      const key = await verifyKey(client.keyId, client.secret);
      if (!key) return bad("invalid_client", 401);
      const p = await form(request, ["token"]);
      await revokeGrant(key.key_id, p.token);
      return new Response(null, { status: 200 });
    }
    if (operation === "oauth/external" && request.method === "POST") {
      const client = credentials(request);
      const input = externalInput.parse(await request.json());
      const service = createExternalLoginService(prisma, {
        verifyKey,
        currentKey,
        trust: createRegistryExternalTrustResolver(pins()),
        authorize: guards.external,
      });
      if (input.action === "challenge")
        return response(
          await service.challenge(client, {
            roleId: input.role_id,
            resourceId: input.resource_id,
            scopes: input.scopes,
          }),
        );
      if (input.action === "exchange") {
        const grant = await service.exchange(client, input.nonce, input.assertion);
        return response(await tokenView(grant.access_token));
      }
      return response(await service.revoke(client, input.assertion));
    }
    if (operation === "roles/activate" && request.method === "POST") {
      const bearer = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(
        request.headers.get("authorization") ?? "",
      )?.[1];
      if (!bearer) return bad("authentication_required", 401);
      const input = z
        .object({ role_id: id, resource_id: id, proof_token: secret })
        .strict()
        .parse(await request.json());
      const result = await prisma.$transaction(async (tx) => {
        const initial = await tx.extensionGrant.findUnique({
          where: { digest: grantDigest(bearer) },
        });
        if (!initial) throw new LoginError("invalid_token");
        return switchExtensionRole(
          tx,
          bearer,
          initial.keyId,
          input.role_id,
          input.resource_id,
          async (inner, current, roleId, resourceId) => {
            // A freshly issued grant for the target role proves that the user
            // completed the provider's consent flow for the same live session.
            const proof = await validateGrantInTx(
              inner,
              input.proof_token,
              current.keyId,
              guards.grant,
            );
            const age = proof ? Date.now() - proof.createdAt.getTime() : Infinity;
            if (
              !proof ||
              proof.digest === current.digest ||
              proof.actorId !== current.actorId ||
              proof.extensionId !== current.extensionId ||
              proof.roleId !== roleId ||
              proof.resourceId !== resourceId ||
              proof.sessionId !== current.sessionId ||
              proof.sourceSession !== current.sourceSession ||
              age < 0 ||
              age > 60_000
            )
              throw new LoginError("role_denied");
            if (proof.sessionId) {
              const session = await inner.session.findUnique({ where: { id: proof.sessionId } });
              if (!session || Date.now() - session.createdAt.getTime() > 300_000)
                throw new LoginError("authentication_required");
            }
            await inner.extensionGrant.update({
              where: { digest: proof.digest },
              data: { revokedAt: new Date() },
            });
          },
        );
      });
      return response(await tokenView(result.token));
    }
    if (operation === "oauth/link") {
      const hashIntent = (value: string) =>
        createHash("sha256").update("extension-link-intent\0").update(value).digest("hex");
      if (request.method === "POST" && !request.headers.get("origin")) {
        const client = credentials(request);
        const key = await verifyKey(client.keyId, client.secret);
        if (!key) return bad("invalid_client", 401);
        const input = z
          .object({ intent: z.literal("link"), extension_id: id, token: secret })
          .strict()
          .parse(await request.json());
        if (key.extension_id !== input.extension_id) return bad("invalid_client", 401);
        const linkRequest = randomBytes(32).toString("base64url");
        const accountLabel = await prisma.$transaction(async (tx) => {
          const grant = await validateGrantInTx(tx, input.token, key.key_id, guards.grant);
          if (!grant || !grant.sourceSession || grant.extensionId !== input.extension_id)
            throw new LoginError("invalid_grant");
          await tx.extensionProof.create({
            data: {
              digest: hashIntent(linkRequest),
              extensionId: input.extension_id,
              kind: "LINK_INTENT",
              data: { grantDigest: grant.digest, keyId: key.key_id },
              expiresAt: new Date(Date.now() + 60_000),
            },
          });
          return externalLinkLabel(grant.extensionId, grant.actorId);
        });
        return response({ link_request: linkRequest, account_label: accountLabel });
      }
      if (request.method === "GET" || request.method === "POST") {
        if (request.method === "POST" && request.headers.get("origin") !== origin)
          return bad("csrf_failed", 403);
        const session = await auth.api.getSession({ headers: request.headers });
        if (
          request.method === "GET" &&
          (!session || Date.now() - new Date(session.session.createdAt).getTime() > 300_000)
        ) {
          // Linking requires a recent Core sign-in even when a long-lived cookie exists.
          const url = new URL(request.url);
          const next = base + "/oauth/link" + url.search;
          return redirect("/auth/login?force=1&redirect=" + encodeURIComponent(next));
        }
        if (!session) return bad("authentication_required", 401);
        const input =
          request.method === "GET"
            ? parameters(new URL(request.url).searchParams, ["link_request"])
            : await form(request, ["link_request", "proof", "decision"]);
        if (!/^[A-Za-z0-9_-]{43}$/.test(input.link_request ?? "")) return bad("invalid_grant");
        const result = await prisma.$transaction(
          async (tx) => {
            const intent = await tx.extensionProof.findUnique({
              where: { digest: hashIntent(input.link_request) },
            });
            if (
              !intent ||
              intent.kind !== "LINK_INTENT" ||
              intent.consumedAt ||
              intent.expiresAt <= new Date()
            )
              throw new LoginError("invalid_grant");
            const data = z
              .object({ grantDigest: z.string(), keyId: id })
              .strict()
              .parse(intent.data);
            const grant = await tx.extensionGrant.findUnique({
              where: { digest: data.grantDigest },
            });
            const key = await currentKey(tx, data.keyId);
            if (
              !grant ||
              !key ||
              grant.keyId !== key.key_id ||
              grant.extensionId !== intent.extensionId ||
              key.extension_id !== intent.extensionId ||
              !grant.sourceSession ||
              grant.revokedAt ||
              grant.expiresAt <= new Date() ||
              grant.revision !== key.revision ||
              grant.credentialEpoch !== key.credential_epoch ||
              !key.resource_ids.includes(grant.resourceId) ||
              grant.scopes.some((scope) => !key.scopes.includes(scope)) ||
              !(await guards.grant(tx, grant))
            )
              throw new LoginError("invalid_grant");
            const assignment = await resolveExtensionAssignment(
              tx,
              grant.extensionId,
              grant.actorId,
              grant.roleId,
              grant.resourceId,
            );
            if (
              !assignment ||
              assignment.id !== grant.assignmentId ||
              assignment.version !== grant.assignmentVersion
            )
              throw new LoginError("invalid_grant");
            const evidence = {
              extensionId: intent.extensionId,
              coreSessionId: session.session.id,
              externalGrantDigest: grant.digest,
            };
            if (request.method === "GET") {
              const proof = (await beginSubjectLink(tx, evidence)).proof;
              const app = await tx.extensionRegistry.findUniqueOrThrow({
                where: { id: intent.extensionId },
              });
              if (app.approvedRevision === null) throw new LoginError("invalid_grant");
              const rev = await tx.extensionRegistryRevision.findUniqueOrThrow({
                where: {
                  extensionId_revision: { extensionId: app.id, revision: app.approvedRevision },
                },
              });
              const policy = validatePolicy(rev.policy);
              return {
                proof,
                labels: linkConfirmationLabels(
                  policy.name,
                  session.user.name,
                  app.id,
                  grant.actorId,
                ),
              };
            }
            if (!["allow", "deny"].includes(input.decision) || !input.proof)
              throw new LoginError("invalid_request");
            const linked = await confirmSubjectLink(tx, {
              ...evidence,
              proof: input.proof,
              confirm: input.decision === "allow",
            });
            await tx.extensionProof.update({
              where: { digest: intent.digest },
              data: { consumedAt: new Date() },
            });
            return linked;
          },
          { isolationLevel: "Serializable" },
        );
        if (request.method === "POST") return response(result);
        if (!("proof" in result) || !result.labels) return bad("invalid_grant");
        const html = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Link accounts</title>
          <h1>Link ${escape(result.labels.app)}</h1><p>EduAI account: ${escape(result.labels.core)}</p><p>${escape(result.labels.app)}: ${escape(result.labels.external)}</p><p>Compare the account label with the one shown in the extension. Only link the accounts if the labels match and both accounts belong to you.</p>
          <form method="post" action="${base}/oauth/link">
          <input type="hidden" name="link_request" value="${escape(input.link_request)}">
          <input type="hidden" name="proof" value="${escape(result.proof)}">
          <button name="decision" value="allow">Link</button><button name="decision" value="deny">Cancel</button></form></html>`;
        return new Response(html, {
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Cache-Control": "private, no-store",
            "Referrer-Policy": "no-referrer",
            "Content-Security-Policy":
              "default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
          },
        });
      }
    }
    return bad("not_found", 404);
  } catch (error) {
    // A missing role assignment is a permission denial, not an infrastructure failure.
    if (
      operation === "roles/activate" &&
      error instanceof RegistryError &&
      error.code === "role_denied"
    )
      return response({ error: "access_denied", request_id: requestId }, 403);
    if (
      error instanceof LoginError ||
      error instanceof ExternalLoginError ||
      error instanceof SubjectError ||
      error instanceof ConsentError
    ) {
      const code = error.code;
      const status =
        code === "invalid_client" || code === "authentication_required" || code === "invalid_token"
          ? 401
          : code === "csrf_failed" || code === "access_denied" || code === "disclosure_denied"
            ? 403
            : code === "link_conflict" || code === "consent_conflict" || code === "consent_changed"
              ? 409
              : 400;
      return response({ error: code, request_id: requestId }, status);
    }
    if (error instanceof z.ZodError || error instanceof SyntaxError) return bad();
    return response({ error: "temporarily_unavailable", request_id: requestId }, 503);
  }
}
