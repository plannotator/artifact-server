import {
  api,
  ApiError,
  type MakePublicLinkPrivateItem,
  type PublicLinkItem,
  type PublicLinkMutationResult,
} from "@/api/client";

export interface LinkChange {
  readonly item: PublicLinkItem;
  readonly command: MakePublicLinkPrivateItem;
  readonly previousVersion?: number;
}

export interface LinkFailure extends LinkChange {
  readonly result: Extract<PublicLinkMutationResult, {readonly status: "failed"}>;
}

export function linkKey(item: PublicLinkItem): string {
  return `${item.project.id}\0${item.artifact.id}`;
}

export function prepareChange(item: PublicLinkItem): LinkChange {
  return {
    item,
    command: {
      artifactId: item.artifact.id,
      expectedCurrentVersionId: item.currentVersion.id,
      idempotencyKey: crypto.randomUUID(),
      projectId: item.project.id,
    },
  };
}

/** Read the latest release without changing its access. A different version needs fresh consent. */
export async function prepareRetry(failure: LinkFailure): Promise<LinkChange | null> {
  const {command, item, result} = failure;
  if (result.retry === "same_command") return {command, item};
  let details;
  try {
    details = await api.artifact(item.project.id, item.artifact.id);
  } catch (caught) {
    if (caught instanceof ApiError && [404, 410].includes(caught.status)) return null;
    throw caught;
  }
  if (details.artifact.accessSetting !== "public_link") return null;
  const updated = {...item, artifact: details.artifact, currentVersion: details.current.version};
  const change = prepareChange(updated);
  return item.currentVersion.id === updated.currentVersion.id
    ? change
    : {...change, previousVersion: item.currentVersion.number};
}

/** Only remove rows acknowledged by the server. Reuse the original commands if a response is lost. */
export async function applyChanges(changes: readonly LinkChange[]) {
  const {results, warning} = await api.makePublicLinksPrivate(changes.map(({command}) => command));
  const requested = new Map(changes.map((change) => [linkKey(change.item), change]));
  const succeeded = new Set<string>();
  const failed: LinkFailure[] = [];
  for (const result of results) {
    const key = `${result.projectId}\0${result.artifactId}`;
    const change = requested.get(key);
    if (change === undefined) throw new Error("Unexpected public link result.");
    requested.delete(key);
    if (result.status === "made_private") succeeded.add(key);
    else failed.push({...change, result});
  }
  if (requested.size > 0) throw new Error("Incomplete public link results.");
  return {succeeded, failed, warning};
}
