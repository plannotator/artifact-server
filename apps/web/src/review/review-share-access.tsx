import {useState} from "react";
import {api, ApiError, type AccessSetting, type ArtifactDetails} from "@/api/client";

interface AccessChoice {
  readonly versionId: string;
  readonly previous: AccessSetting;
  readonly selected: AccessSetting;
}

export function ShareAccess({
  details, viewing, busy, setBusy, onCancel, onRefresh, onSaved,
}: {
  readonly details: ArtifactDetails;
  readonly viewing: number;
  readonly busy: boolean;
  readonly setBusy: (busy: boolean) => void;
  readonly onCancel: () => void;
  readonly onRefresh: () => Promise<void>;
  readonly onSaved: (artifact: ArtifactDetails["artifact"], notice: string) => void;
}) {
  const {artifact, current} = details;
  const [choice, setChoice] = useState<AccessChoice | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const changed = choice !== null && (
    choice.versionId !== current.version.id || choice.previous !== artifact.accessSetting
  );
  const selection = choice === null || changed ? artifact.accessSetting : choice.selected;
  const choose = (selected: AccessSetting): void => {
    setChoice({previous: artifact.accessSetting, selected, versionId: current.version.id});
    setError(null);
  };

  const refresh = async (): Promise<void> => {
    setBusy(true);
    try {
      await onRefresh();
      setNeedsRefresh(false);
    } catch {
      setNeedsRefresh(true);
    } finally {
      setBusy(false);
    }
  };

  const save = async (): Promise<void> => {
    if (choice === null || busy || changed || needsRefresh || selection === artifact.accessSetting) return;
    setBusy(true);
    setError(null);
    try {
      const result = await api.changeAccess(
        artifact.projectId, artifact.id, choice.versionId, selection, crypto.randomUUID(),
      );
      onSaved(result.artifact, result.warning ?? (selection === "public_link"
        ? `Version ${current.version.number} is now public.`
        : `Version ${current.version.number} now requires an authorized session.`));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Access could not be changed.");
      if (caught instanceof ApiError && caught.status === 409) {
        setChoice(null);
        await refresh();
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="as-share-access-editor">
      <h3>Current release · v{current.version.number}</h3>
      <p className="as-share-path">{current.manifest.entryPath}</p>
      <p>
        {viewing === current.version.number ? null : `You’re viewing v${viewing}. `}
        Access follows the current release, including future versions.
        Earlier files, comments and history stay private.
      </p>
      <fieldset disabled={busy || needsRefresh}>
        <legend className="as-visually-hidden">Who can open the current release</legend>
        <ShareAccessOption
          checked={selection === "account_required"}
          description="Only people with access to this server can open the files."
          label="Private"
          onChange={() => choose("account_required")}
          value="account_required"
        />
        <ShareAccessOption
          checked={selection === "public_link"}
          description="Anyone with the link who can reach this server can open the files without signing in."
          label="Public link"
          onChange={() => choose("public_link")}
          value="public_link"
        />
      </fieldset>
      {selection === artifact.accessSetting ? null : (
        <p className="as-share-access-warning">
          {selection === "public_link"
            ? "Anyone can forward this link. It won’t make a local server reachable from the internet."
            : "Copies people already downloaded or cached cannot be recalled."}
        </p>
      )}
      {error !== null || changed ? (
        <div className="as-share-message" data-tone="error" role="alert">
          <p>{error ?? "The release changed."}</p>
          {needsRefresh ? (
            <>
              <p>The current release could not be refreshed.</p>
              <button className="as-button" disabled={busy} onClick={() => void refresh()} type="button">
                Refresh release
              </button>
            </>
          ) : (changed || choice === null) ? (
            <p>{busy ? "Checking the current release…" : "Check the current release and choose access again."}</p>
          ) : null}
        </div>
      ) : null}
      <div className="as-share-access-editor__actions">
        <button className="as-button" disabled={busy} onClick={onCancel} type="button">Cancel</button>
        <button
          className="as-button as-button--primary"
          disabled={busy || needsRefresh || selection === artifact.accessSetting}
          onClick={() => void save()}
          type="button"
        >
          {busy ? "Working…" : `Save access for v${current.version.number}`}
        </button>
      </div>
    </div>
  );
}

function ShareAccessOption({
  checked,
  description,
  label,
  onChange,
  value,
}: {
  readonly checked: boolean;
  readonly description: string;
  readonly label: string;
  readonly onChange: () => void;
  readonly value: AccessSetting;
}) {
  return (
    <label className="as-share-access-option" data-checked={checked}>
      <input
        checked={checked}
        name="review-artifact-access"
        onChange={onChange}
        type="radio"
        value={value}
      />
      <span aria-hidden="true" className="as-share-access-option__indicator" />
      <span>
        <strong>{label}</strong>
        <small>{description}</small>
      </span>
    </label>
  );
}
