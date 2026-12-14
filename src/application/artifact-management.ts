import { createHash } from "node:crypto";

import { Context, DateTime, Effect, Layer } from "effect";

import type { ApplicationClock } from "./application-clock.js";
import {
  type AuthorizationOperations,
  AuthorizationService,
} from "./authorization.js";
import { parseIdempotencyKey } from "./idempotency-key.js";
import {
  normalizeArtifactTag,
  parseArtifactTags,
} from "./artifact-tags.js";
import {
  type ProjectManagementFailure,
  ProjectManagementService,
} from "./project-management.js";
import {
  type ArtifactViewerDirectory,
  ArtifactVisibilityService,
  type VisibleArtifact,
} from "./artifact-visibility.js";
import {
  type ArtifactNotFound,
  type ArtifactMutationConflict,
  type ArtifactRepositoryFailure,
  AuthorizationDenied,
  type IdempotencyConflict,
  IdentityNotFound,
  type InvalidArtifactTags,
  type InvalidIdempotencyKey,
  InvalidPagination,
  VersionNotFound,
} from "../core/errors.js";
import {mayChangeRestriction} from "../core/artifact-visibility.js";
import {
  isHumanAdministrator,
  type Principal,
} from "../core/identity.js";
import {memberStatuses} from "../core/installation-identity.js";
import {
  accessSettings,
  type AccessSetting,
  type ArtifactActionPage,
  type ArtifactDeletion,
  type ArtifactPage,
  type ArtifactRecord,
  type ArtifactState,
  type ArtifactVersion,
  type PageCursor,
  type ReviewMode,
  type VersionRecord,
} from "../core/model.js";
import type {
  ChangeArtifactAccessSetting,
  ChangeArtifactReviewMode,
  ChangeArtifactTags,
  DeleteArtifact,
  ListArtifactActions,
  ListArtifacts,
  RestoreArtifactVersion,
  TransferArtifactOwnership,
} from "../core/ports.js";

const maximumPageSize = 100;

/** One artifact and the complete record for its current saved version. */
export interface ArtifactDetails {
  readonly artifact: ArtifactRecord;
  readonly current: ArtifactVersion;
}

/** One artifact and one exact saved version selected for a version-level action. */
export interface ArtifactVersionDetails {
  readonly artifact: ArtifactRecord;
  readonly saved: ArtifactVersion;
}

/** Input for reading one artifact through authenticated application policy. */
export interface ReadArtifactCommand {
  readonly artifactId: string;
  readonly principal: Principal;
  readonly projectId: string | null;
}

/** Input for reading one exact saved version. */
export interface ReadArtifactVersionCommand extends ReadArtifactCommand {
  readonly versionId: string;
}

/** Input for restoring one existing saved version as the current version. */
export interface RestoreArtifactVersionCommand extends ReadArtifactVersionCommand {
  readonly expectedCurrentVersionId: string;
  readonly idempotencyKey: string;
}

/** Input for changing one artifact's read setting. */
export interface ChangeArtifactAccessCommand extends ReadArtifactCommand {
  readonly accessSetting: AccessSetting;
  /** The audience the caller saw when choosing an access change. */
  readonly expectedAccessSetting?: AccessSetting | undefined;
  readonly expectedCurrentVersionId: string;
  readonly idempotencyKey: string;
}

/** Input for handing one artifact to another active member. */
export interface TransferArtifactOwnershipCommand extends ReadArtifactCommand {
  readonly expectedCurrentVersionId: string;
  readonly idempotencyKey: string;
  /** The member who becomes the owner. */
  readonly ownerPrincipalId: string;
}

/** Input for changing the artifact's initial HTML review mode. */
export interface ChangeArtifactReviewModeCommand extends ReadArtifactCommand {
  readonly expectedCurrentVersionId: string;
  readonly idempotencyKey: string;
  readonly reviewMode: ReviewMode;
}

/** Input for replacing one artifact's complete tag set. */
export interface ChangeArtifactTagsCommand extends ReadArtifactCommand {
  readonly expectedCurrentVersionId: string;
  readonly idempotencyKey: string;
  readonly tags: readonly string[];
}

/** Input for listing active artifacts visible to one principal. */
export interface ListArtifactsCommand {
  readonly comments?: "all" | "with" | "without";
  readonly cursor: PageCursor | null;
  readonly limit: number;
  readonly principal: Principal;
  readonly projectId: string | null;
  readonly search: string | null;
  readonly sort?: "comments" | "newest";
  readonly tags: readonly string[];
}

/** Input for listing one artifact's attributed mutation history. */
export interface ListArtifactActionsCommand extends ReadArtifactCommand {
  readonly cursor: PageCursor | null;
  readonly limit: number;
}

/** Input for atomically tombstoning one artifact. */
export interface DeleteArtifactCommand extends ReadArtifactCommand {
  readonly expectedCurrentVersionId: string;
  readonly idempotencyKey: string;
}

/**
 * Repository capabilities required by artifact management. Artifact reads are
 * not here: they come from {@link ArtifactVisibilityService}.
 */
export interface ArtifactManagementRepository {
  readonly changeReviewMode: (
    command: ChangeArtifactReviewMode,
  ) => Effect.Effect<
    ArtifactState,
    | ArtifactMutationConflict
    | ArtifactNotFound
    | IdempotencyConflict
    | ArtifactRepositoryFailure
  >;
  readonly changeAccessSetting: (
    command: ChangeArtifactAccessSetting,
  ) => Effect.Effect<
    ArtifactState,
    | ArtifactMutationConflict
    | ArtifactNotFound
    | IdempotencyConflict
    | ArtifactRepositoryFailure
  >;
  readonly changeTags: (
    command: ChangeArtifactTags,
  ) => Effect.Effect<
    ArtifactState,
    | ArtifactMutationConflict
    | ArtifactNotFound
    | IdempotencyConflict
    | ArtifactRepositoryFailure
  >;
  readonly deleteArtifact: (
    command: DeleteArtifact,
  ) => Effect.Effect<
    ArtifactDeletion,
    | ArtifactMutationConflict
    | ArtifactNotFound
    | IdempotencyConflict
    | ArtifactRepositoryFailure
  >;
  /** History is read only for an artifact that passed the visibility gate. */
  readonly listArtifactActions: (
    artifact: VisibleArtifact,
    command: Omit<ListArtifactActions, "artifactId" | "projectId">,
  ) => Effect.Effect<ArtifactActionPage, ArtifactRepositoryFailure>;
  readonly listArtifacts: (
    command: ListArtifacts,
  ) => Effect.Effect<ArtifactPage, ArtifactRepositoryFailure>;
  readonly restoreVersion: (
    command: RestoreArtifactVersion,
  ) => Effect.Effect<
    ArtifactState,
    | ArtifactMutationConflict
    | ArtifactNotFound
    | IdempotencyConflict
    | VersionNotFound
    | ArtifactRepositoryFailure
  >;
  readonly transferOwnership: (
    command: TransferArtifactOwnership,
  ) => Effect.Effect<
    ArtifactState,
    | ArtifactMutationConflict
    | ArtifactNotFound
    | IdempotencyConflict
    | ArtifactRepositoryFailure
  >;
}

/** Dependencies used to construct artifact management operations. */
export interface ArtifactManagementDependencies {
  readonly clock: ApplicationClock;
  /** Who may receive an artifact: only an active member can own one. */
  readonly members: ArtifactViewerDirectory;
  readonly repository: ArtifactManagementRepository;
}

/** Expected failures produced by artifact management. */
export type ArtifactManagementFailure =
  | ArtifactNotFound
  | VersionNotFound
  | ArtifactMutationConflict
  | IdempotencyConflict
  | InvalidIdempotencyKey
  | InvalidArtifactTags
  | InvalidPagination
  | AuthorizationDenied
  | IdentityNotFound
  | ArtifactRepositoryFailure
  | ProjectManagementFailure;

interface ArtifactManagementOperations {
  readonly changeReviewMode: (
    command: ChangeArtifactReviewModeCommand,
  ) => Effect.Effect<ArtifactState, ArtifactManagementFailure>;
  readonly changeAccess: (
    command: ChangeArtifactAccessCommand,
  ) => Effect.Effect<ArtifactState, ArtifactManagementFailure>;
  readonly makePublicLinkPrivate: (
    command: Omit<ChangeArtifactAccessCommand, "accessSetting" | "expectedAccessSetting">,
  ) => Effect.Effect<ArtifactState, ArtifactManagementFailure>;
  readonly changeTags: (
    command: ChangeArtifactTagsCommand,
  ) => Effect.Effect<ArtifactState, ArtifactManagementFailure>;
  readonly deleteArtifact: (
    command: DeleteArtifactCommand,
  ) => Effect.Effect<ArtifactDeletion, ArtifactManagementFailure>;
  readonly getArtifact: (
    command: ReadArtifactCommand,
  ) => Effect.Effect<ArtifactDetails, ArtifactManagementFailure>;
  readonly getVersion: (
    command: ReadArtifactVersionCommand,
  ) => Effect.Effect<ArtifactVersion, ArtifactManagementFailure>;
  readonly getVersionDetails: (
    command: ReadArtifactVersionCommand,
  ) => Effect.Effect<ArtifactVersionDetails, ArtifactManagementFailure>;
  readonly listVersions: (
    command: ReadArtifactCommand,
  ) => Effect.Effect<readonly VersionRecord[], ArtifactManagementFailure>;
  readonly listArtifactActions: (
    command: ListArtifactActionsCommand,
  ) => Effect.Effect<ArtifactActionPage, ArtifactManagementFailure>;
  readonly listArtifacts: (
    command: ListArtifactsCommand,
  ) => Effect.Effect<ArtifactPage, ArtifactManagementFailure>;
  readonly restoreVersion: (
    command: RestoreArtifactVersionCommand,
  ) => Effect.Effect<ArtifactState, ArtifactManagementFailure>;
  readonly transferOwnership: (
    command: TransferArtifactOwnershipCommand,
  ) => Effect.Effect<ArtifactState, ArtifactManagementFailure>;
}

/** Reads and mutates artifact metadata without changing committed versions. */
export class ArtifactManagementService extends Context.Service<
  ArtifactManagementService,
  ArtifactManagementOperations
>()("artifact-server/application/ArtifactManagementService") {
  /** Construct artifact management from deployment-neutral persistence. */
  static readonly layer = (
    dependencies: ArtifactManagementDependencies,
  ): Layer.Layer<
    ArtifactManagementService,
    never,
    ArtifactVisibilityService | AuthorizationService | ProjectManagementService
  > =>
    Layer.effect(
      ArtifactManagementService,
      Effect.gen(function*() {
        const authorization = yield* AuthorizationService;
        const projects = yield* ProjectManagementService;
        const visibility = yield* ArtifactVisibilityService;
        return makeArtifactManagementService(
          dependencies,
          authorization,
          projects,
          visibility,
        );
      }),
    );
}

function normalizeArtifactSearch(candidate: string | null): string | null {
  if (candidate === null) return null;
  const normalized = normalizeArtifactTag(candidate);
  return normalized === "" ? null : normalized;
}

function makeArtifactManagementService(
  dependencies: ArtifactManagementDependencies,
  authorization: AuthorizationOperations,
  projects: ProjectManagementService["Service"],
  visibility: ArtifactVisibilityService["Service"],
): ArtifactManagementOperations {
  const resolveProjectForRead = Effect.fn(
    "ArtifactManagementService.resolveProjectForRead",
  )(function*(principal: Principal, projectId: string | null) {
    return projectId === null
      ? yield* projects.resolveActiveProject({principal, projectId})
      : yield* projects.getProject({principal, projectId});
  });

  const requirePageSize = Effect.fn("ArtifactManagementService.requirePageSize")(
    function*(limit: number) {
      if (Number.isInteger(limit) && limit >= 1 && limit <= maximumPageSize) {
        return limit;
      }
      return yield* new InvalidPagination({
        message: `A page must contain between 1 and ${maximumPageSize} records.`,
      });
    },
  );

  const requireVersion = Effect.fn("ArtifactManagementService.requireVersion")(
    function*(
      artifact: VisibleArtifact,
      versionId: string,
    ): Effect.fn.Return<ArtifactVersion, VersionNotFound | ArtifactRepositoryFailure> {
      const version = yield* visibility.findVersionOf(artifact, versionId);
      if (version !== null) return version;
      return yield* new VersionNotFound({
        message: "The saved version does not exist on this artifact.",
      });
    },
  );

  const getArtifact = Effect.fn("ArtifactManagementService.getArtifact")(
    function*(command: ReadArtifactCommand) {
      const project = yield* resolveProjectForRead(
        command.principal,
        command.projectId,
      );
      const artifact = yield* visibility.requireArtifact(
        command.principal,
        project.id,
        command.artifactId,
      );
      yield* authorization.requireArtifactRead(command.principal);
      const current = yield* requireVersion(artifact, artifact.currentVersionId);
      return {artifact, current};
    },
  );

  const getVersionDetails = Effect.fn("ArtifactManagementService.getVersionDetails")(
    function*(command: ReadArtifactVersionCommand) {
      const project = yield* resolveProjectForRead(
        command.principal,
        command.projectId,
      );
      const {artifact, saved: version} = yield* visibility.findVersion(
        command.principal,
        project.id,
        command.artifactId,
        command.versionId,
      );
      yield* authorization.requireArtifactRead(command.principal);
      if (version === null) {
        return yield* new VersionNotFound({
          message: "The saved version does not exist on this artifact.",
        });
      }
      return {artifact, saved: version};
    },
  );

  const getVersion = Effect.fn("ArtifactManagementService.getVersion")(
    function*(command: ReadArtifactVersionCommand) {
      const details = yield* getVersionDetails(command);
      return details.saved;
    },
  );

  const listVersions = Effect.fn("ArtifactManagementService.listVersions")(
    function*(command: ReadArtifactCommand) {
      const project = yield* resolveProjectForRead(
        command.principal,
        command.projectId,
      );
      const {versions} = yield* visibility.listVersions(
        command.principal,
        project.id,
        command.artifactId,
      );
      yield* authorization.requireArtifactRead(command.principal);
      return versions;
    },
  );

  const listArtifacts = Effect.fn("ArtifactManagementService.listArtifacts")(
    function*(command: ListArtifactsCommand) {
      const limit = yield* requirePageSize(command.limit);
      const comments = command.comments ?? "all";
      const sort = command.sort ?? "newest";
      if (sort === "comments" && command.cursor !== null && command.cursor.rank === undefined) {
        return yield* new InvalidPagination({
          message: "The artifact page cursor does not match the selected sort.",
        });
      }
      yield* authorization.requireArtifactListing(command.principal);
      const tags = yield* parseArtifactTags(command.tags);
      const search = normalizeArtifactSearch(command.search);
      const project = yield* resolveProjectForRead(
        command.principal,
        command.projectId,
      );
      return yield* dependencies.repository.listArtifacts({
        comments,
        cursor: command.cursor,
        limit,
        projectId: project.id,
        restrictedScope: visibility.listingScope(command.principal),
        search,
        sort,
        tags,
      });
    },
  );

  const listArtifactActions = Effect.fn(
    "ArtifactManagementService.listArtifactActions",
  )(function*(command: ListArtifactActionsCommand) {
    const limit = yield* requirePageSize(command.limit);
    const project = yield* resolveProjectForRead(
      command.principal,
      command.projectId,
    );
    const artifact = yield* visibility.requireArtifactIncludingDeleted(
      command.principal,
      project.id,
      command.artifactId,
    );
    yield* authorization.requireArtifactManagement(command.principal);
    return yield* dependencies.repository.listArtifactActions(artifact, {
      cursor: command.cursor,
      limit,
    });
  });

  const restoreVersion = Effect.fn("ArtifactManagementService.restoreVersion")(
    function*(command: RestoreArtifactVersionCommand) {
      const project = yield* resolveProjectForRead(
        command.principal,
        command.projectId,
      );
      const artifact = yield* visibility.requireArtifact(
        command.principal,
        project.id,
        command.artifactId,
      );
      yield* authorization.requireArtifactManagement(command.principal);
      yield* requireVersion(artifact, command.versionId);
      const idempotencyKey = yield* parseIdempotencyKey(command.idempotencyKey);
      const createdAt = DateTime.formatIso(yield* dependencies.clock.now);
      return yield* dependencies.repository.restoreVersion({
        artifactId: artifact.id,
        authorizedByPrincipalId: command.principal.authorizedByPrincipalId,
        createdAt,
        expectedCurrentVersionId: command.expectedCurrentVersionId,
        idempotencyKey,
        inputDigest: managementInputDigest({
          artifactId: artifact.id,
          expectedCurrentVersionId: command.expectedCurrentVersionId,
          operation: "restore",
          principalId: command.principal.id,
          projectId: project.id,
          value: command.versionId,
        }),
        principalId: command.principal.id,
        projectId: project.id,
        versionId: command.versionId,
      });
    },
  );

  const changeAccess = Effect.fn("ArtifactManagementService.changeAccess")(
    function*(
      command: ChangeArtifactAccessCommand,
      requiredAccessSetting = command.expectedAccessSetting,
    ) {
      const project = yield* resolveProjectForRead(
        command.principal,
        command.projectId,
      );
      const artifact = yield* visibility.requireArtifact(
        command.principal,
        project.id,
        command.artifactId,
      );
      yield* authorization.requireArtifactManagement(command.principal);
      // Only the owner or an administrator moves an artifact to or from restricted.
      if (
        (artifact.accessSetting === accessSettings.restricted ||
          command.expectedAccessSetting === accessSettings.restricted ||
          command.accessSetting === accessSettings.restricted) &&
        !mayChangeRestriction(command.principal, artifact)
      ) {
        return yield* new AuthorizationDenied({
          message: "Only the owner or an administrator can change who sees this artifact.",
        });
      }
      const idempotencyKey = yield* parseIdempotencyKey(command.idempotencyKey);
      const createdAt = DateTime.formatIso(yield* dependencies.clock.now);
      return yield* dependencies.repository.changeAccessSetting({
        accessSetting: command.accessSetting,
        expectedAccessSetting: requiredAccessSetting ?? artifact.accessSetting,
        artifactId: artifact.id,
        authorizedByPrincipalId: command.principal.authorizedByPrincipalId,
        createdAt,
        expectedCurrentVersionId: command.expectedCurrentVersionId,
        idempotencyKey,
        inputDigest: managementInputDigest({
          artifactId: artifact.id,
          expectedCurrentVersionId: command.expectedCurrentVersionId,
          operation: "change_access",
          expectedAccessSetting: command.expectedAccessSetting,
          principalId: command.principal.id,
          projectId: project.id,
          value: command.accessSetting,
        }),
        principalId: command.principal.id,
        projectId: project.id,
      });
    },
  );

  const changeReviewMode = Effect.fn("ArtifactManagementService.changeReviewMode")(
    function*(command: ChangeArtifactReviewModeCommand) {
      const project = yield* resolveProjectForRead(command.principal, command.projectId);
      const artifact = yield* visibility.requireArtifact(
        command.principal,
        project.id,
        command.artifactId,
      );
      yield* authorization.requireArtifactManagement(command.principal);
      const idempotencyKey = yield* parseIdempotencyKey(command.idempotencyKey);
      const createdAt = DateTime.formatIso(yield* dependencies.clock.now);
      return yield* dependencies.repository.changeReviewMode({
        artifactId: artifact.id,
        authorizedByPrincipalId: command.principal.authorizedByPrincipalId,
        createdAt,
        expectedCurrentVersionId: command.expectedCurrentVersionId,
        idempotencyKey,
        inputDigest: managementInputDigest({
          artifactId: artifact.id,
          expectedCurrentVersionId: command.expectedCurrentVersionId,
          operation: "change_review_mode",
          principalId: command.principal.id,
          projectId: project.id,
          value: command.reviewMode,
        }),
        principalId: command.principal.id,
        projectId: project.id,
        reviewMode: command.reviewMode,
      });
    },
  );

  const changeTags = Effect.fn("ArtifactManagementService.changeTags")(
    function*(command: ChangeArtifactTagsCommand) {
      const project = yield* resolveProjectForRead(
        command.principal,
        command.projectId,
      );
      const artifact = yield* visibility.requireArtifact(
        command.principal,
        project.id,
        command.artifactId,
      );
      yield* authorization.requireArtifactManagement(command.principal);
      const idempotencyKey = yield* parseIdempotencyKey(command.idempotencyKey);
      const tags = yield* parseArtifactTags(command.tags);
      const createdAt = DateTime.formatIso(yield* dependencies.clock.now);
      return yield* dependencies.repository.changeTags({
        artifactId: artifact.id,
        authorizedByPrincipalId: command.principal.authorizedByPrincipalId,
        createdAt,
        expectedCurrentVersionId: command.expectedCurrentVersionId,
        idempotencyKey,
        inputDigest: managementInputDigest({
          artifactId: artifact.id,
          expectedCurrentVersionId: command.expectedCurrentVersionId,
          operation: "change_tags",
          principalId: command.principal.id,
          projectId: project.id,
          value: JSON.stringify(tags),
        }),
        principalId: command.principal.id,
        projectId: project.id,
        tags,
      });
    },
  );

  const deleteArtifact = Effect.fn("ArtifactManagementService.deleteArtifact")(
    function*(command: DeleteArtifactCommand) {
      const project = yield* resolveProjectForRead(
        command.principal,
        command.projectId,
      );
      const artifact = yield* visibility.requireArtifactIncludingDeleted(
        command.principal,
        project.id,
        command.artifactId,
      );
      yield* authorization.requireArtifactManagement(command.principal);
      const idempotencyKey = yield* parseIdempotencyKey(command.idempotencyKey);
      const createdAt = DateTime.formatIso(yield* dependencies.clock.now);
      return yield* dependencies.repository.deleteArtifact({
        artifactId: artifact.id,
        authorizedByPrincipalId: command.principal.authorizedByPrincipalId,
        createdAt,
        expectedCurrentVersionId: command.expectedCurrentVersionId,
        idempotencyKey,
        inputDigest: managementInputDigest({
          artifactId: artifact.id,
          expectedCurrentVersionId: command.expectedCurrentVersionId,
          operation: "delete",
          principalId: command.principal.id,
          projectId: project.id,
          value: artifact.id,
        }),
        principalId: command.principal.id,
        projectId: project.id,
      });
    },
  );

  const transferOwnership = Effect.fn(
    "ArtifactManagementService.transferOwnership",
  )(function*(command: TransferArtifactOwnershipCommand) {
    const project = yield* resolveProjectForRead(
      command.principal,
      command.projectId,
    );
    const artifact = yield* visibility.requireArtifact(
      command.principal,
      project.id,
      command.artifactId,
    );
    // Ownership decides who sees a restricted artifact, so only an
    // administrator moves it, for example when the owner leaves.
    if (!isHumanAdministrator(command.principal)) {
      return yield* new AuthorizationDenied({
        message: "Only an administrator can change who owns an artifact.",
      });
    }
    const membership = yield* dependencies.members.findMembership(
      command.ownerPrincipalId,
    );
    if (membership === null || membership.status !== memberStatuses.active) {
      return yield* new IdentityNotFound({
        message: "The new owner must be an active member of this installation.",
      });
    }
    const idempotencyKey = yield* parseIdempotencyKey(command.idempotencyKey);
    const createdAt = DateTime.formatIso(yield* dependencies.clock.now);
    return yield* dependencies.repository.transferOwnership({
      artifactId: artifact.id,
      authorizedByPrincipalId: command.principal.authorizedByPrincipalId,
      createdAt,
      expectedCurrentVersionId: command.expectedCurrentVersionId,
      idempotencyKey,
      inputDigest: managementInputDigest({
        artifactId: artifact.id,
        expectedCurrentVersionId: command.expectedCurrentVersionId,
        operation: "transfer_ownership",
        principalId: command.principal.id,
        projectId: project.id,
        value: command.ownerPrincipalId,
      }),
      ownerPrincipalId: command.ownerPrincipalId,
      principalId: command.principal.id,
      projectId: project.id,
    });
  });

  return ArtifactManagementService.of({
    changeAccess,
    changeReviewMode,
    changeTags,
    deleteArtifact,
    getArtifact,
    getVersion,
    getVersionDetails,
    listArtifactActions,
    listArtifacts,
    listVersions,
    // Require a public link at write time. Keep that policy separate from the
    // caller’s input so a retry still matches its recorded digest after an upgrade.
    makePublicLinkPrivate: (command) => changeAccess(
      {...command, accessSetting: accessSettings.accountRequired},
      accessSettings.publicLink,
    ),
    restoreVersion,
    transferOwnership,
  });
}

interface ManagementInputDigest {
  readonly artifactId: string;
  readonly expectedAccessSetting?: AccessSetting | undefined;
  readonly expectedCurrentVersionId: string;
  readonly operation:
    | "change_access"
    | "change_review_mode"
    | "change_tags"
    | "delete"
    | "restore"
    | "transfer_ownership";
  readonly principalId: string;
  readonly projectId: string;
  readonly value: string;
}

function managementInputDigest(input: ManagementInputDigest): string {
  return createHash("sha256").update(JSON.stringify(input)).digest("hex");
}
