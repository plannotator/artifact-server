import {Predicate} from "effect";
import type {JWTPayload} from "jose";

/** The claim that names a person when a deployment does not choose one. */
export const defaultOidcSubjectClaim = "sub";

const claimNamePattern = /^[A-Za-z0-9_.:-]+$/u;

// People can edit these claims, or an issuer can hand them to someone else
// later. A binding keyed on one would let a renamed or recycled account take
// over another person's membership.
const mutableProfileClaims: ReadonlySet<string> = new Set([
  "email",
  "family_name",
  "given_name",
  "login",
  "middle_name",
  "name",
  "nickname",
  "phone_number",
  "preferred_username",
  "unique_name",
  "upn",
  "username",
]);

/** Validate one configured JWT claim name, or refuse the configuration by name. */
function requireOidcClaimName(value: string, name: string): string {
  const trimmed = value.trim();
  if (!claimNamePattern.test(trimmed)) {
    throw new Error(`${name} must name one JWT claim, such as sub or oid.`);
  }
  return trimmed;
}

/**
 * Validate the claim that binds a person, refusing profile claims that change.
 *
 * Only a stable, never-reassigned identifier such as `sub`, `oid`, or `uid`
 * may bind a member; an email address or username names whoever holds it now.
 */
export function requireOidcSubjectClaim(value: string, name: string): string {
  const claim = requireOidcClaimName(value, name);
  if (mutableProfileClaims.has(claim.toLowerCase())) {
    throw new Error(
      `${name} must name a stable identifier claim, such as sub, oid, or uid. ${claim} can change or be reassigned to another person.`,
    );
  }
  return claim;
}

/**
 * Read the configured subject claim from verified token claims.
 *
 * Microsoft Entra ID issues a different `sub` to every app registration, so a
 * deployment can bind people by a claim that stays stable across them, such as
 * `oid`. The value must be a non-blank string; anything else names nobody.
 */
export function oidcSubjectOf(
  claims: JWTPayload,
  claim: string,
): string | null {
  const value = claims[claim];
  if (!Predicate.isString(value) || value.trim() === "") return null;
  return value;
}
