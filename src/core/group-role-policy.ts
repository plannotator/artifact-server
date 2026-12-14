import {membershipRoles, type MembershipRole} from "./identity.js";

/**
 * Issuer group names that admit people to one installation and set their role.
 * Names compare exactly and case-sensitively.
 */
export interface GroupRolePolicy {
  readonly administratorGroups: readonly string[];
  readonly memberGroups: readonly string[];
}

/** Who decides admission, role, and reactivation for one installation. */
export const membershipSources = {
  /** Administrators admit people and set roles in Settings. */
  administrators: "administrators",
  /** The identity provider's groups admit people and set roles. */
  issuerGroups: "issuer-groups",
} as const;

/** One installation's source of membership decisions. */
export type MembershipSource =
  (typeof membershipSources)[keyof typeof membershipSources];

/**
 * Return the role a person's reported issuer groups grant, or null when no
 * configured group admits them. An administrator group outranks a member
 * group. A provider that did not report groups at all is not an empty list:
 * callers must handle that case before asking for a role.
 */
export function groupMembershipRole(
  policy: GroupRolePolicy,
  groups: readonly string[],
): MembershipRole | null {
  if (groups.some((group) => policy.administratorGroups.includes(group))) {
    return membershipRoles.administrator;
  }
  if (groups.some((group) => policy.memberGroups.includes(group))) {
    return membershipRoles.member;
  }
  return null;
}
