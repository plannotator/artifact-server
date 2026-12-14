import {useEffect, useRef, useState} from "react";

import {api, type ArtifactComparison, type Version} from "@/api/client";

interface Pair {
  readonly from: string;
  readonly to: string;
}

type Result =
  | {readonly status: "idle" | "pending"}
  | {readonly status: "failed"; readonly message: string}
  | {readonly status: "ready"; readonly comparison: ArtifactComparison};

interface Comparison {
  readonly pair: Pair;
  readonly result: Result;
  readonly select: (pair: Pair) => void;
  readonly compare: () => Promise<void>;
}

/** Keep the pair while visiting a file. Invalidate both successes and errors
 * on every new selection, including a quick switch back to the same pair. */
export function useVersionComparison(
  projectId: string,
  artifactId: string | null,
  versions: readonly {readonly version: Version}[],
  currentId: string | undefined,
): Comparison {
  const [choice, setChoice] = useState<Pair | null>(null);
  const [result, setResult] = useState<Result>({status: "idle"});
  const generation = useRef(0);
  useEffect(() => {
    generation.current += 1;
    setChoice(null);
    setResult({status: "idle"});
  }, [projectId, artifactId]);

  const pair = choice ?? {
    from: versions.findLast(({version}) => version.id !== currentId)?.version.id ?? "",
    to: currentId ?? "",
  };

  const select = (next: Pair): void => {
    generation.current += 1;
    setChoice(next);
    setResult({status: "idle"});
  };

  const compare = async (): Promise<void> => {
    if (artifactId === null || pair.from === pair.to || result.status === "pending") return;
    const request = ++generation.current;
    setChoice(pair);
    setResult({status: "pending"});
    try {
      const comparison = await api.comparison(projectId, artifactId, pair.from, pair.to);
      if (request === generation.current) setResult({status: "ready", comparison});
    } catch (caught) {
      if (request === generation.current) {
        setResult({
          message: caught instanceof Error ? caught.message : "Could not compare these versions.",
          status: "failed",
        });
      }
    }
  };
  return {compare, pair, result, select};
}

export function CompareVersions({
  comparison: {compare, pair, result, select},
  onOpen,
  versions,
}: {
  readonly comparison: Comparison;
  readonly onOpen: (versionId: string, path: string) => void;
  readonly versions: readonly {readonly version: Version}[];
}) {
  const pending = result.status === "pending";
  const identical = pair.from === pair.to;
  return (
    <section aria-label="Compare versions" className="as-inspector-section">
      <header><h2>Compare versions</h2></header>
      <form
        className="as-compare-form"
        onSubmit={(event) => {
          event.preventDefault();
          void compare();
        }}
      >
        {(["from", "to"] as const).map((side) => (
          <label key={side}>
            <span>{side === "from" ? "From" : "To"}</span>
            <select
              onChange={(event) => select({...pair, [side]: event.currentTarget.value})}
              value={pair[side]}
            >
              {versions.map(({version}) => (
                <option key={version.id} value={version.id}>Version {version.number}</option>
              ))}
            </select>
          </label>
        ))}
        {result.status === "failed" ? (
          <p className="as-inspector-error" role="alert">{result.message}</p>
        ) : null}
        <button className="as-button as-button--secondary" disabled={pending || identical} type="submit">
          {pending ? "Comparing…" : result.status === "failed" ? "Retry comparison" : "Compare"}
        </button>
      </form>
      <span className="as-visually-hidden" role="status">
        {pending ? "Comparing versions" : result.status === "ready" ? "Comparison ready" : ""}
      </span>
      {identical ? <p className="as-inspector-empty">Choose two different versions.</p> : null}
      {result.status === "ready"
        ? <ComparisonResults comparison={result.comparison} onOpen={onOpen} />
        : null}
    </section>
  );
}

function ComparisonResults({
  comparison,
  onOpen,
}: {
  readonly comparison: ArtifactComparison;
  readonly onOpen: (versionId: string, path: string) => void;
}) {
  const {added, changed, from, removed, renamed, to, unchangedCount} = comparison;
  const files = [
    ...added.map((entry) => ({kind: "Added", path: entry.path, version: to})),
    ...changed.map((entry) => ({kind: "Changed", path: entry.after.path, version: to})),
    ...removed.map((entry) => ({kind: "Removed", path: entry.path, version: from})),
    ...renamed.flatMap((entry) => [
      {kind: "Renamed from", path: entry.from.path, version: from},
      {kind: "Renamed to", path: entry.to.path, version: to},
    ]),
  ];
  return (
    <div className="as-compare-result">
      <h3>Version {from.number} → {to.number}</h3>
      <div className="as-comparison-summary">
        <span>{added.length} added</span>
        <span>{changed.length} changed</span>
        <span>{removed.length} removed</span>
        <span>{renamed.length} renamed</span>
        <span>{unchangedCount} unchanged</span>
      </div>
      <h3>Changed files</h3>
      {files.length === 0 ? (
        <p className="as-inspector-empty">These versions have the same files.</p>
      ) : (
        <ol className="as-comparison-list">
          {files.map(({kind, path, version}) => (
            <li key={`${kind}-${path}`}>
              <button onClick={() => onOpen(version.id, path)} type="button">
                <span>{kind} · v{version.number}</span>
                <code>{path}</code>
              </button>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
