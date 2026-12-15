import {Duration, Effect, Redacted, Schema, type Scope} from "effect";

/** RDS accepts an IAM authentication token for 15 minutes after it is signed. */
export const rdsIamTokenLifetime: Duration.Duration = Duration.minutes(15);

/**
 * How often a fresh token is signed. One third of the token lifetime keeps the
 * token used for a new connection well inside its validity even after several
 * missed refreshes.
 */
export const rdsIamTokenRefreshInterval: Duration.Duration = Duration.minutes(5);

/** The RDS endpoint and database user that an IAM token is signed for. */
export interface RdsIamAuthenticationTarget {
  readonly hostname: string;
  readonly port: number;
  readonly region: string;
  readonly username: string;
}

/**
 * The AWS region that an Amazon RDS endpoint hostname names, or `null` when the
 * host is not an RDS endpoint that carries its region. Instance, Aurora
 * cluster, reader, and RDS Proxy endpoints put the region before
 * `rds.amazonaws.com`; the China partition writes `rds.<region>.amazonaws.com.cn`.
 * A custom DNS name such as a CNAME cannot be parsed, so it returns `null`.
 */
export function regionFromRdsHostname(hostname: string): string | null {
  const host = hostname.toLowerCase();
  const match =
    /\.([a-z]{2}(?:-[a-z]+){1,2}-[0-9]{1,2})\.rds\.amazonaws\.com(?:\.cn)?$/u
      .exec(host) ??
    /\.rds\.([a-z]{2}(?:-[a-z]+){1,2}-[0-9]{1,2})\.amazonaws\.com\.cn$/u
      .exec(host);
  return match?.[1] ?? null;
}

/** Signs one RDS IAM authentication token. */
export type RdsIamTokenGenerator = () => Promise<string>;

/**
 * Supplies the password for each new Postgres connection.
 *
 * `current` is synchronous because the connection pool reads the password while
 * it opens a connection. A source that rotates its secret refreshes it in the
 * background and returns the latest value here.
 */
export interface PostgresPasswordSource {
  readonly current: () => Redacted.Redacted;
}

/** The first RDS IAM authentication token could not be signed. */
export class RdsIamAuthenticationError extends Schema.TaggedError<RdsIamAuthenticationError>()(
  "RdsIamAuthenticationError",
  {message: Schema.String},
) {}

/**
 * Keep a current RDS IAM token for the lifetime of the surrounding scope.
 *
 * The first token is signed before this returns, so a process with no usable
 * AWS credentials fails at startup. After that, a scoped background fiber signs
 * a new token every `refreshInterval`. A failed refresh keeps the previous
 * token, which stays valid for `rdsIamTokenLifetime`, and logs a warning that
 * never contains the token.
 */
export const makeRdsIamPasswordSource = Effect.fn("makeRdsIamPasswordSource")(
  function*(input: {
    readonly generateToken: RdsIamTokenGenerator;
    readonly refreshInterval?: Duration.Input | undefined;
  }): Effect.fn.Return<
    PostgresPasswordSource,
    RdsIamAuthenticationError,
    Scope.Scope
  > {
    const signToken = Effect.tryPromise({
      try: input.generateToken,
      catch: (cause) => new RdsIamAuthenticationError({
        message: `The RDS IAM authentication token could not be signed: ${
          describeCause(cause)
        }`,
      }),
    });
    let token = yield* signToken;
    yield* signToken.pipe(
      Effect.tap((next) => Effect.sync(() => {
        token = next;
      })),
      Effect.catch((error) => Effect.logWarning(
        `${error.message} The previous token is kept until it expires.`,
      )),
      Effect.delay(input.refreshInterval ?? rdsIamTokenRefreshInterval),
      Effect.forever,
      Effect.forkScoped,
    );
    return {current: () => Redacted.make(token)};
  },
);

function describeCause(cause: unknown): string {
  return cause instanceof Error && cause.message !== ""
    ? cause.message
    : "unknown error";
}
