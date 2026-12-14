import {Download04Icon, File01Icon, Search01Icon} from "@hugeicons/core-free-icons";
import {HugeiconsIcon} from "@hugeicons/react";
import {useRef, useState} from "react";

import {api, type ArtifactVersion} from "@/api/client";
import {formatBytes} from "@/lib/presentation";

interface ReviewDownload {
  readonly href: string;
  readonly label: string;
  readonly title: string;
}

export function reviewDownload(version: ArtifactVersion | null): ReviewDownload | null {
  if (version === null) return null;
  const {projectId, artifactId} = version.version;
  const entries = version.manifest.entries;
  const onlyEntry = entries.length === 1 ? entries[0] : undefined;
  if (onlyEntry !== undefined) {
    return {
      href: api.versionFileUrl(
        projectId,
        artifactId,
        version.version.id,
        onlyEntry.path,
      ),
      label: "Download file",
      title: `Download ${onlyEntry.path}`,
    };
  }
  return {
    href: api.versionArchiveUrl(projectId, artifactId, version.version.id),
    label: "Download version",
    title: `Download ${entries.length} files as a ZIP`,
  };
}

export function ReviewDownloadControl({
  className,
  download,
}: {
  readonly className: string;
  readonly download: ReviewDownload | null;
}) {
  if (download === null) {
    return (
      <button aria-label="Download" className={className} disabled type="button">
        <HugeiconsIcon aria-hidden="true" icon={Download04Icon} strokeWidth={1.8} />
        <span className="as-button__label">Download</span>
      </button>
    );
  }
  return (
    <a
      aria-label={download.label}
      className={className}
      download
      href={download.href}
      title={download.title}
    >
      <HugeiconsIcon aria-hidden="true" icon={Download04Icon} strokeWidth={1.8} />
      <span className="as-button__label">{download.label}</span>
    </a>
  );
}

export function FilesInspector({
  onSelect, selectedPath, version,
}: {
  readonly onSelect: (path: string) => void;
  readonly selectedPath: string;
  readonly version: ArtifactVersion;
}) {
  const [search, setSearch] = useState("");
  const searchField = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const {entries, entryPath} = version.manifest;
  const {id, projectId, artifactId, number} = version.version;
  const selected = entries.find((entry) => entry.path === selectedPath);
  const query = search.trim().toLowerCase();
  const visible = query ? entries.filter(({path}) => path.toLowerCase().includes(query)) : entries;
  const clear = (): void => {
    setSearch("");
    searchField.current?.focus();
  };
  const download = reviewDownload(version);

  return (
    <div className="as-files">
      <section aria-label="Selected file" className="as-files__selected">
        <h3>{selected === undefined ? "Missing file" : "Viewing"} · v{number}</h3>
        <code>{selectedPath}</code>
        {selected === undefined ? null : (
          <p>
            {entryPath === selectedPath ? "Entry file · " : null}
            {selected.mediaType.split(";")[0]} · {formatBytes(selected.size)}
          </p>
        )}
        <div className="as-files__downloads">
          {selected === undefined ? null : (
            <a
              className="as-button as-button--secondary"
              download
              href={api.versionFileUrl(projectId, artifactId, id, selected.path)}
              title={`Download ${selected.path}`}
            >
              <HugeiconsIcon aria-hidden="true" icon={Download04Icon} size={15} strokeWidth={1.8} />
              Download file
            </a>
          )}
          {download !== null && (entries.length > 1 || selected === undefined) ? (
            <a className="as-button" download href={download.href} title={download.title}>
              {entries.length > 1 ? "Download version (ZIP)" : "Download version"}
            </a>
          ) : null}
        </div>
      </section>
      {entries.length > 8 ? (
        <label className="as-files__search">
          <HugeiconsIcon aria-hidden="true" icon={Search01Icon} size={16} strokeWidth={1.8} />
          <input
            aria-label="Search file paths"
            onChange={(event) => setSearch(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Escape" && search !== "") {
                event.preventDefault();
                event.stopPropagation();
                clear();
              }
              if (event.key === "ArrowDown") {
                event.preventDefault();
                list.current?.querySelector("button")?.focus();
              }
            }}
            placeholder="Search file paths"
            ref={searchField}
            type="search"
            value={search}
          />
        </label>
      ) : null}
      <div className="as-files__summary">
        <span role="status">
          {query ? `${visible.length} of ${entries.length} files` : `${entries.length} ${entries.length === 1 ? "file" : "files"}`}
        </span>
        {query ? <button className="as-button" onClick={clear} type="button">Clear search</button> : null}
      </div>
      {visible.length === 0 ? <p className="as-files__empty">No paths match this search.</p> : null}
      <ol aria-label="Version files" className="as-file-list" ref={list}>
        {visible.map((entry) => (
          <li key={entry.path}>
            <button
              aria-current={selectedPath === entry.path ? "true" : undefined}
              data-selected={selectedPath === entry.path}
              onClick={() => onSelect(entry.path)}
              onKeyDown={(event) => {
                if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
                event.preventDefault();
                event.stopPropagation();
                const buttons = Array.from(list.current?.querySelectorAll("button") ?? []);
                const index = buttons.indexOf(event.currentTarget);
                if (event.key === "ArrowUp" && index === 0) searchField.current?.focus();
                else buttons[Math.max(0, Math.min(buttons.length - 1, index + (event.key === "ArrowDown" ? 1 : -1)))]?.focus();
              }}
              type="button"
            >
              <HugeiconsIcon aria-hidden="true" icon={File01Icon} size={16} strokeWidth={1.6} />
              <span className="as-file-list__identity">
                <code>{entry.path}</code>
                <small>
                  {entryPath === entry.path ? <strong>Entry file · </strong> : null}
                  {entry.mediaType.split(";")[0]}
                </small>
              </span>
              <span className="as-file-list__size">{formatBytes(entry.size)}</span>
            </button>
          </li>
        ))}
      </ol>
    </div>
  );
}
