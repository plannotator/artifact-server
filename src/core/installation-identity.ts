import type {
  MembershipRole,
  PrincipalCapability,
  PrincipalKind,
} from "./identity.js";

/** Serialized form shared by every persisted Artifact Server managed API key. */
export const managedApiKeyCredentialPattern =
  /^as_key_(key_[0-9a-f-]+)_([A-Za-z0-9_-]{32,})$/u;

/** Installation member lifecycle states. */
export const memberStatuses = {
  active: "active",
  inactive: "inactive",
} as const;

/** One installation member lifecycle state. */
export type MemberStatus =
  (typeof memberStatuses)[keyof typeof memberStatuses];

/** A person explicitly admitted to one Artifact Server installation. */
export interface InstallationMember {
  readonly createdAt: string;
  readonly displayName: string;
  readonly email: string;
  readonly id: string;
  readonly installationId: string;
  readonly role: MembershipRole;
  readonly status: MemberStatus;
  readonly updatedAt: string;
}

/** Identity information returned by a configured interactive-login provider. */
export interface ExternalIdentity {
  readonly displayName: string;
  readonly email: string;
  /**
   * The provider did not refute the address. Generic OIDC browser login treats
   * an absent `email_verified` claim as verified (decision 0020).
   */
  readonly emailVerified: boolean;
  /** Issuer group names, or null when the provider did not report any. */
  readonly groups: readonly string[] | null;
  /**
   * The provider positively asserted the address: an OIDC `email_verified`
   * claim that is exactly boolean `true`, or the provider's own verified flag.
   * Automatic admission requires it (decision 0033); an absent claim, `false`,
   * or any non-boolean value never counts.
   */
  readonly emailVerifiedAsserted: boolean;
  readonly provider: string;
  readonly subject: string;
}

/**
 * Opt-in automatic admission for one interactive identity provider. Admission
 * grants only the member role, and an empty domain list means any domain.
 */
export interface ExternalIdentityAdmissionPolicy {
  readonly allowedEmailDomains: readonly string[];
  readonly provider: string;
}

/** One server-side browser session after its opaque credential is verified. */
export interface ApplicationSession {
  readonly createdAt: string;
  readonly csrfDigest: string;
  readonly expiresAt: string;
  readonly id: string;
  readonly installationId: string;
  readonly member: InstallationMember;
  readonly revokedAt: string | null;
  readonly tokenDigest: string;
}

/** One persisted browser-login attempt. */
export interface LoginAttempt {
  readonly codeVerifier: string;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly nonce: string | null;
  readonly provider: string;
  readonly returnTo: string;
  readonly stateDigest: string;
}

/** Metadata for a managed Artifact Server API key. */
export interface ManagedApiKey {
  readonly authorizedByPrincipalId: string;
  readonly capabilities: readonly PrincipalCapability[];
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly id: string;
  readonly installationId: string;
  readonly name: string;
  readonly prefix: string;
  readonly principalId: string;
  readonly principalKind: PrincipalKind;
  readonly revokedAt: string | null;
  readonly rotatedFromId: string | null;
}

/** Managed-key metadata plus its stored secret digest. */
export interface StoredManagedApiKey extends ManagedApiKey {
  readonly secretDigest: string;
}

/** An application session credential returned once to the browser adapter. */
export interface IssuedApplicationSession {
  readonly csrfToken: string;
  readonly session: ApplicationSession;
  readonly token: string;
}

/** A managed API key credential returned exactly once. */
export interface IssuedManagedApiKey {
  readonly apiKey: ManagedApiKey;
  readonly token: string;
}
