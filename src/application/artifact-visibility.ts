import {Brand, Context, Effect, Layer} from "effect";

import {
  canSeeArtifact,
  type ContentHolder,
  mayHoldContentSession,
  restrictedArtifactScope,
  type VisibilityFacts,
} from "../core/artifact-visibility.js";
import {
  ArtifactNotFound,
  type ArtifactRepositoryFailure,
  ContentSessionRequired,
  type IdempotencyConflict,
} from "../core/errors.js";
import type {Principal} from "../core/identity.js";
import {
  accessSettings,
  type ArtifactRecord,
  type ArtifactVersion,
  type PublishedVersion,
  type VersionRecord,
} from "../core/model.js";
import type {RestrictedArtifactScope} from "../core/ports.js";

/**
 * An artifact record that passed the visibility rule for the principal that
 * asked for it. Only {@link ArtifactVisibilityService} produces one, so a
 * version, binding, or comment read that takes a `VisibleArtifact` cannot be
 * reached without first passing the gate.
 */
export type VisibleArtifact = ArtifactRecord & Brand.Brand<"VisibleArtifact">;

/**
 * Brand a record as visible. Kept private to this module: callers are `admit`,
 * which has just applied canSeeArtifact to the record, and the holder read,
 * which has just applied mayHoldContentSession to it.
 */
const markVisible = Brand.nominal<VisibleArtifact>();

/** A current version whose artifact passed the visibility rule. */
export interface VisiblePublishedVersion extends PublishedVersion {
  readonly artifact: VisibleArtifact;
}

/**
 * The raw artifact reads behind the gate. Composition roots wire these to a
 * repository; no application service receives them directly.
 */
export interface ArtifactVisibilityRepository {
  readonly findArtifact: (
    projectId: string,
    artifactId: string,
  ) => Effect.Effect<ArtifactRecord | null, ArtifactRepositoryFailure>;
  /** Like findArtifact, but also returns a tombstoned artifact. */
  readonly findArtifactForAdministration: (
    projectId: string,
    artifactId: string,
  ) => Effect.Effect<ArtifactRecord | null, ArtifactRepositoryFailure>;
  readonly findCurrentVersion: (
    projectId: string | null,
    artifactId: string,
  ) => Effect.Effect<PublishedVersion | null, ArtifactRepositoryFailure>;
  readonly findIdempotentPublication: (
    projectId: string,
    idempotencyKey: string,
    inputDigest: string,
  ) => Effect.Effect<
    PublishedVersion | null,
    IdempotencyConflict | ArtifactRepositoryFailure
  >;
  readonly findVersionRecord: (
    projectId: string,
    artifactId: string,
    versionId: string,
  ) => Effect.Effect<ArtifactVersion | null, ArtifactRepositoryFailure>;
  readonly listArtifactVersions: (
    projectId: string,
    artifactId: string,
  ) => Effect.Effect<readonly VersionRecord[], ArtifactRepositoryFailure>;
}

/** The member directory facts the gate needs about a content-session holder. */
export interface ArtifactViewerDirectory {
  readonly findMembership: (
    principalId: string,
  ) => Effect.Effect<ContentHolder["membership"], ArtifactRepositoryFailure>;
}

/** Dependencies used to construct the visibility gate. */
export interface ArtifactVisibilityDependencies {
  readonly directory: ArtifactViewerDirectory;
  readonly repository: ArtifactVisibilityRepository;
}

/** One visible artifact together with one of its saved versions, if present. */
export interface VisibleArtifactVersion {
  readonly artifact: VisibleArtifact;
  /** Null when the version does not exist on this artifact. */
  readonly saved: ArtifactVersion | null;
}

/** One visible artifact together with every saved version. */
export interface VisibleArtifactVersions {
  readonly artifact: VisibleArtifact;
  readonly versions: readonly VersionRecord[];
}

type GateFailure = ArtifactNotFound | ArtifactRepositoryFailure;

interface ArtifactVisibilityOperations {
  /**
   * Authorize one read of bytes through a content session, preview lease, or
   * live session that was issued earlier. Fails exactly like a missing session.
   */
  readonly requireContentHolder: (
    holderPrincipalId: string,
    artifact: VisibilityFacts,
  ) => Effect.Effect<void, ContentSessionRequired | ArtifactRepositoryFailure>;
  /**
   * Read the current version of an artifact for the holder of an issued live
   * session. A holder who may no longer read it gets ContentSessionRequired.
   */
  readonly requireCurrentVersionForHolder: (
    holderPrincipalId: string,
    projectId: string,
    artifactId: string,
  ) => Effect.Effect<
    VisiblePublishedVersion,
    ArtifactNotFound | ContentSessionRequired | ArtifactRepositoryFailure
  >;
  /** Read one live artifact the principal may see. */
  readonly requireArtifact: (
    principal: Principal,
    projectId: string,
    artifactId: string,
  ) => Effect.Effect<VisibleArtifact, GateFailure>;
  /** Read one live or tombstoned artifact the principal may see. */
  readonly requireArtifactIncludingDeleted: (
    principal: Principal,
    projectId: string,
    artifactId: string,
  ) => Effect.Effect<VisibleArtifact, GateFailure>;
  /** Read the current version of one artifact the principal may see. */
  readonly requireCurrentVersion: (
    principal: Principal,
    projectId: string,
    artifactId: string,
  ) => Effect.Effect<VisiblePublishedVersion, GateFailure>;
  /**
   * Read the current version of an artifact by id alone for an anonymous
   * public-link request. Anything but a public link answers that a content
   * session is required, the same for restricted and account-required.
   */
  readonly requirePublicArtifact: (
    artifactId: string,
  ) => Effect.Effect<
    PublishedVersion,
    ArtifactNotFound | ContentSessionRequired | ArtifactRepositoryFailure
  >;
  /** Read one artifact the principal may see and one of its saved versions. */
  readonly findVersion: (
    principal: Principal,
    projectId: string,
    artifactId: string,
    versionId: string,
  ) => Effect.Effect<VisibleArtifactVersion, GateFailure>;
  /**
   * Read the publication an idempotency key already produced. The replay is
   * returned only while its artifact is still visible to the principal.
   */
  readonly findReplayedPublication: (
    principal: Principal,
    projectId: string,
    idempotencyKey: string,
    inputDigest: string,
  ) => Effect.Effect<
    VisiblePublishedVersion | null,
    GateFailure | IdempotencyConflict
  >;
  /** Read one saved version of an artifact that already passed the gate. */
  readonly findVersionOf: (
    artifact: VisibleArtifact,
    versionId: string,
  ) => Effect.Effect<ArtifactVersion | null, ArtifactRepositoryFailure>;
  /** Read one artifact the principal may see and every saved version. */
  readonly listVersions: (
    principal: Principal,
    projectId: string,
    artifactId: string,
  ) => Effect.Effect<VisibleArtifactVersions, GateFailure>;
  /** The restricted artifacts a listing or search may return to the principal. */
  readonly listingScope: (principal: Principal) => RestrictedArtifactScope;
}

/**
 * The one application-layer gate every artifact read passes through.
 *
 * Application services do not receive raw artifact reads. They ask this gate,
 * with the requesting principal, and get either a {@link VisibleArtifact} or
 * the same `ArtifactNotFound` an unknown id produces. A read path that has not
 * been taught about restricted artifacts therefore cannot obtain one: there is
 * no other way to reach artifact records, versions, or anything keyed by them.
 */
export class ArtifactVisibilityService extends Context.Service<
  ArtifactVisibilityService,
  ArtifactVisibilityOperations
>()("artifact-server/application/ArtifactVisibilityService") {
  /** Construct the gate over deployment-neutral persistence. */
  static readonly layer = (
    dependencies: ArtifactVisibilityDependencies,
  ): Layer.Layer<ArtifactVisibilityService> =>
    Layer.succeed(
      ArtifactVisibilityService,
      makeArtifactVisibilityService(dependencies),
    );
}

function notFound(): ArtifactNotFound {
  return new ArtifactNotFound({message: "The artifact does not exist."});
}

function sessionRequired(): ContentSessionRequired {
  return new ContentSessionRequired({
    message: "This artifact version requires an authorized content session.",
  });
}

function makeArtifactVisibilityService(
  dependencies: ArtifactVisibilityDependencies,
): ArtifactVisibilityOperations {
  const {repository} = dependencies;

  const admit = Effect.fnUntraced(function*(
    principal: Principal,
    artifact: ArtifactRecord | null,
  ): Effect.fn.Return<VisibleArtifact, ArtifactNotFound> {
    if (artifact === null || !canSeeArtifact(principal, artifact)) {
      // Hidden and missing answer the same, so nothing reveals existence.
      return yield* notFound();
    }
    return markVisible(artifact);
  });

  const requireArtifact = Effect.fn("ArtifactVisibilityService.requireArtifact")(
    function*(principal: Principal, projectId: string, artifactId: string) {
      return yield* admit(
        principal,
        yield* repository.findArtifact(projectId, artifactId),
      );
    },
  );

  const requireArtifactIncludingDeleted = Effect.fn(
    "ArtifactVisibilityService.requireArtifactIncludingDeleted",
  )(function*(principal: Principal, projectId: string, artifactId: string) {
    return yield* admit(
      principal,
      yield* repository.findArtifactForAdministration(projectId, artifactId),
    );
  });

  const requireCurrentVersion = Effect.fn(
    "ArtifactVisibilityService.requireCurrentVersion",
  )(function*(principal: Principal, projectId: string, artifactId: string) {
    const current = yield* repository.findCurrentVersion(projectId, artifactId);
    const artifact = yield* admit(principal, current?.artifact ?? null);
    if (current === null) return yield* notFound();
    return {...current, artifact};
  });

  const requirePublicArtifact = Effect.fn(
    "ArtifactVisibilityService.requirePublicArtifact",
  )(function*(artifactId: string) {
    const current = yield* repository.findCurrentVersion(null, artifactId);
    if (current === null) return yield* notFound();
    yield* Effect.annotateCurrentSpan({
      "artifact.project.id": current.artifact.projectId,
    });
    if (current.artifact.accessSetting !== accessSettings.publicLink) {
      return yield* sessionRequired();
    }
    return current;
  });

  const findVersion = Effect.fn("ArtifactVisibilityService.findVersion")(
    function*(
      principal: Principal,
      projectId: string,
      artifactId: string,
      versionId: string,
    ) {
      // The two reads are independent, so they share one round trip; the
      // version is discarded unless the artifact passes the rule.
      const [artifact, saved] = yield* Effect.all([
        repository.findArtifact(projectId, artifactId),
        repository.findVersionRecord(projectId, artifactId, versionId),
      ], {concurrency: 2});
      return {artifact: yield* admit(principal, artifact), saved};
    },
  );

  const findReplayedPublication = Effect.fn(
    "ArtifactVisibilityService.findReplayedPublication",
  )(function*(
    principal: Principal,
    projectId: string,
    idempotencyKey: string,
    inputDigest: string,
  ) {
    const replayed = yield* repository.findIdempotentPublication(
      projectId,
      idempotencyKey,
      inputDigest,
    );
    if (replayed === null) return null;
    return {...replayed, artifact: yield* admit(principal, replayed.artifact)};
  });

  const findVersionOf = (artifact: VisibleArtifact, versionId: string) =>
    repository.findVersionRecord(artifact.projectId, artifact.id, versionId);

  const listVersions = Effect.fn("ArtifactVisibilityService.listVersions")(
    function*(principal: Principal, projectId: string, artifactId: string) {
      const [artifact, versions] = yield* Effect.all([
        repository.findArtifact(projectId, artifactId),
        repository.listArtifactVersions(projectId, artifactId),
      ], {concurrency: 2});
      return {artifact: yield* admit(principal, artifact), versions};
    },
  );

  const requireContentHolder = Effect.fn(
    "ArtifactVisibilityService.requireContentHolder",
  )(function*(
    holderPrincipalId: string,
    artifact: VisibilityFacts,
  ): Effect.fn.Return<void, ContentSessionRequired | ArtifactRepositoryFailure> {
    // Only restricted artifacts depend on who holds the session.
    if (artifact.accessSetting === accessSettings.restricted) {
      const membership = yield* dependencies.directory.findMembership(
        holderPrincipalId,
      );
      const holder = {membership, principalId: holderPrincipalId};
      if (!mayHoldContentSession(holder, artifact)) {
        yield* Effect.fail(sessionRequired());
      }
    }
  });

  const requireCurrentVersionForHolder = Effect.fn(
    "ArtifactVisibilityService.requireCurrentVersionForHolder",
  )(function*(holderPrincipalId: string, projectId: string, artifactId: string) {
    const current = yield* repository.findCurrentVersion(projectId, artifactId);
    if (current === null) return yield* notFound();
    yield* requireContentHolder(holderPrincipalId, current.artifact);
    return {...current, artifact: markVisible(current.artifact)};
  });

  return ArtifactVisibilityService.of({
    findReplayedPublication,
    findVersion,
    findVersionOf,
    listVersions,
    listingScope: restrictedArtifactScope,
    requireArtifact,
    requireArtifactIncludingDeleted,
    requireContentHolder,
    requireCurrentVersion,
    requireCurrentVersionForHolder,
    requirePublicArtifact,
  });
}
