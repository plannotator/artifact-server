import { WorkOS } from "@workos-inc/node";
import { Effect, Redacted } from "effect";

import type {
  InteractiveAuthorization,
  InteractiveAuthorizationRequest,
  InteractiveIdentityProvider,
} from "../application/interactive-login.js";
import { IdentityProviderFailure } from "../core/errors.js";
import type { ExternalIdentity } from "../core/installation-identity.js";

type UserManagementAuthorizationUrlOptions = Parameters<
  WorkOS["userManagement"]["getAuthorizationUrlWithPKCE"]
>[0];

export interface WorkOsIdentityProviderConfig {
  readonly apiKey: Redacted.Redacted;
  readonly clientId: string;
  readonly redirectUri: string;
}

/** WorkOS AuthKit PKCE adapter for hosted Artifact Server browser login. */
export class WorkOsIdentityProvider implements InteractiveIdentityProvider {
  readonly name = "workos";
  readonly #clientId: string;
  readonly #redirectUri: string;
  readonly #workos: WorkOS;

  constructor(config: WorkOsIdentityProviderConfig) {
    this.#clientId = config.clientId;
    this.#redirectUri = config.redirectUri;
    this.#workos = new WorkOS({
      apiKey: Redacted.value(config.apiKey),
      clientId: config.clientId,
    });
  }

  start(
    request: InteractiveAuthorizationRequest,
  ): Effect.Effect<InteractiveAuthorization, IdentityProviderFailure> {
    return Effect.tryPromise({
      try: async () => {
        const options: UserManagementAuthorizationUrlOptions = {
          clientId: this.#clientId,
          provider: "authkit",
          redirectUri: this.#redirectUri,
        };
        if (request.selectAccount) {
          // AuthKit documents no `prompt` values; its documented way to stop
          // reusing the current session is `max_age=0`, which forces the
          // person to authenticate again and so to choose the account.
          options.maxAge = 0;
        }
        const authorization = await this.#workos.userManagement
          .getAuthorizationUrlWithPKCE(options);
        return {
          authorizationUrl: authorization.url,
          codeVerifier: authorization.codeVerifier,
          nonce: null,
          state: authorization.state,
        };
      },
      catch: () => providerFailure(),
    });
  }

  complete(
    code: string,
    codeVerifier: string,
    _nonce: string | null,
  ): Effect.Effect<ExternalIdentity, IdentityProviderFailure> {
    return Effect.tryPromise({
      try: async () => {
        const {user} = await this.#workos.userManagement.authenticateWithCode({
          clientId: this.#clientId,
          code,
          codeVerifier,
        });
        return {
          displayName: displayName(user),
          email: user.email,
          emailVerified: user.emailVerified,
          groups: null,
          emailVerifiedAsserted: user.emailVerified,
          provider: this.name,
          subject: user.id,
        };
      },
      catch: () => providerFailure(),
    });
  }
}

interface WorkOsUserName {
  readonly email: string;
  readonly firstName: string | null;
  readonly lastName: string | null;
  readonly name: string | null;
}

function displayName(user: WorkOsUserName): string {
  if (user.name !== null && user.name.trim() !== "") return user.name.trim();
  const parts = [user.firstName, user.lastName]
    .filter((part): part is string => part !== null && part.trim() !== "")
    .map((part) => part.trim());
  return parts.length === 0 ? user.email : parts.join(" ");
}

function providerFailure(): IdentityProviderFailure {
  return new IdentityProviderFailure({
    message: "The configured identity provider could not complete browser login.",
  });
}
