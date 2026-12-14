import {
  isHumanAdministrator,
  membershipRoles,
  principalKinds,
  type MembershipRole,
  type Principal,
} from "./identity.js";
import {
  memberStatuses,
  type MemberStatus,
} from "./installation-identity.js";
import {accessSettings, type ArtifactRecord} from "./model.js";
import type {RestrictedArtifactScope} from "./ports.js";

/**
 * The artifact visibility rule (decision 0035).
 *
 * Only `restricted` narrows who sees an artifact. A restricted artifact is
 * visible to its owner, through any of the owner's own credentials, and to
 * installation administrators acting directly. Nobody else sees it: not other
 * members, not service principals, not anonymous readers, and not derived
 * copies such as the Git history mirror. Every other access setting leaves the
 * decision to the ordinary capability checks.
 *
 * These functions are the only place the rule is written down. The application
 * gate in `src/application/artifact-visibility.ts` applies them to every
 * artifact read; storage applies {@link restrictedArtifactScope} to listings.
 */
export type VisibilityFacts = Pick<ArtifactRecord, "accessSetting" | "ownerPrincipalId">;

/** Report whether one authenticated principal may see an artifact at all. */
export function canSeeArtifact(
  principal: Principal,
  artifact: VisibilityFacts,
): boolean {
  if (artifact.accessSetting !== accessSettings.restricted) return true;
  return isHumanAdministrator(principal) || ownsArtifact(principal, artifact);
}

/** Report whether a principal may move an artifact to or from `restricted`. */
export function mayChangeRestriction(
  principal: Principal,
  artifact: Pick<ArtifactRecord, "ownerPrincipalId">,
): boolean {
  return isHumanAdministrator(principal) || ownsArtifact(principal, artifact);
}

/** The restricted artifacts one principal may list. */
export function restrictedArtifactScope(
  principal: Principal,
): RestrictedArtifactScope {
  if (isHumanAdministrator(principal)) return {kind: "all"};
  if (principal.kind === principalKinds.human) {
    return {kind: "owned", principalId: principal.id};
  }
  return {kind: "none"};
}

/** What the member directory knows about the holder of a content session. */
export interface ContentHolder {
  readonly principalId: string;
  /** The holder's current membership, or null when it is not a member. */
  readonly membership: {
    readonly role: MembershipRole;
    readonly status: MemberStatus;
  } | null;
}

/**
 * Report whether the holder of an already-issued content session, preview
 * lease, or live session may still read an artifact's bytes.
 *
 * A session outlives the request that created it, so a restricted artifact is
 * re-checked against the holder's current membership on every read: the owner
 * while still an active member, or a currently active administrator. Sessions
 * held by anyone else, including a deactivated owner, stop serving.
 */
export function mayHoldContentSession(
  holder: ContentHolder,
  artifact: VisibilityFacts,
): boolean {
  if (artifact.accessSetting !== accessSettings.restricted) return true;
  // Service principals and installation tokens have no membership and never
  // see a restricted artifact, matching canSeeArtifact.
  if (holder.membership === null) return false;
  if (holder.membership.status !== memberStatuses.active) return false;
  return artifact.ownerPrincipalId === holder.principalId ||
    holder.membership.role === membershipRoles.administrator;
}

/**
 * Report whether a derived copy outside Artifact Server, such as the Git
 * history mirror, may hold an artifact's bytes. A restricted artifact never
 * leaves the server through a derived copy.
 */
export function mayLeaveServer(artifact: VisibilityFacts): boolean {
  return artifact.accessSetting !== accessSettings.restricted;
}

function ownsArtifact(
  principal: Principal,
  artifact: Pick<ArtifactRecord, "ownerPrincipalId">,
): boolean {
  // A member-bound API key carries the member's id, so it counts as the owner.
  return principal.kind === principalKinds.human &&
    artifact.ownerPrincipalId !== null &&
    artifact.ownerPrincipalId === principal.id;
}
