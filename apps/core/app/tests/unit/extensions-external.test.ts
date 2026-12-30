/** Protect the pinned external verifier against substitution, leakage and replay. */
import { generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  verifyExternalAssertion,
  type ExternalTrust,
} from "../../lib/extensions-v1/external.server";

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const other = generateKeyPairSync("ed25519");
const trust: ExternalTrust = {
  issuer: "https://issuer.example",
  audience: "ext_demo",
  keys: { pinned: { algorithm: "EdDSA", publicKey } },
};
const now = new Date("2027-01-01T00:00:00Z");
const seconds = now.getTime() / 1000;
const claims = {
  iss: trust.issuer,
  aud: trust.audience,
  sub: "opaque_subject",
  sid: "session_1",
  nonce: "nonce_1",
  jti: "assertion_1",
  iat: seconds,
  exp: seconds + 60,
  auth_time: seconds,
};

type JwtFields = Partial<typeof claims> & {
  profile?: unknown;
  share_profile?: boolean | string;
  consent_version?: number;
};

function signed(
  payload: JwtFields,
  header: Record<string, string> = { alg: "EdDSA", kid: "pinned", typ: "external-login+jwt" },
  wrongKey = false,
) {
  const encoded = [header, payload]
    .map((part) => Buffer.from(JSON.stringify(part)).toString("base64url"))
    .join(".");
  return `${encoded}.${sign(null, Buffer.from(encoded), wrongKey ? other.privateKey : privateKey).toString("base64url")}`;
}

describe("external assertion verification", () => {
  it("accepts a fresh assertion signed by the registered issuer key", () => {
    expect(verifyExternalAssertion(signed(claims), trust, "login", now)).toEqual(claims);
  });

  it("rejects wrong signatures, keys, algorithms and token types", () => {
    const header = { alg: "EdDSA", kid: "pinned", typ: "external-login+jwt" };
    for (const token of [
      signed(claims, header, true),
      signed(claims, { ...header, kid: "unknown" }),
      signed(claims, { ...header, alg: "RS256" }),
      signed(claims, { ...header, typ: "external-logout+jwt" }),
      signed(claims, { ...header, jku: "https://attacker.example/keys" }),
    ]) {
      expect(() => verifyExternalAssertion(token, trust, "login", now)).toThrow("invalid_grant");
    }
  });

  it("rejects expired, future, wrong-audience and identifying claims", () => {
    for (const patch of [
      { exp: seconds },
      { iat: seconds + 1 },
      { exp: seconds + 301 },
      { aud: "other" },
      { iss: "https://other.example" },
      { sub: "person@example.org" },
      { email: "person@example.org" },
      { role: "admin" },
      { sid: "" },
      { auth_time: seconds - 301 },
    ]) {
      expect(() =>
        verifyExternalAssertion(signed({ ...claims, ...patch }), trust, "login", now),
      ).toThrow("invalid_grant");
    }
  });

  it("keeps logout assertions separate from login assertions", () => {
    const { sub: _sub, nonce: _nonce, auth_time: _authTime, ...logout } = claims;
    const token = signed(logout, { alg: "EdDSA", kid: "pinned", typ: "external-logout+jwt" });
    expect(verifyExternalAssertion(token, trust, "logout", now)).toEqual(logout);
    expect(() => verifyExternalAssertion(token, trust, "login", now)).toThrow("invalid_grant");
  });

  it("accepts typed signed profile claims and rejects nested or unexpected fields", () => {
    const profile = { display_name: "Alex" };
    const shared = { ...claims, share_profile: true, consent_version: 0, profile };
    expect(verifyExternalAssertion(signed(shared), trust, "login", now)).toEqual(shared);
    for (const invalid of [
      { ...shared, profile: { ...profile, email: "alex@example.org" } },
      { ...shared, profile: { display_name: { value: "Alex" } } },
      { ...shared, share_profile: "true" },
      { ...shared, consent_version: -1 },
    ]) {
      expect(() => verifyExternalAssertion(signed(invalid), trust, "login", now)).toThrow(
        "invalid_grant",
      );
    }
  });
});
