import {Copy01Icon, Tick02Icon} from "@hugeicons/core-free-icons";
import {HugeiconsIcon} from "@hugeicons/react";
import {useEffect, useId, useRef, useState} from "react";

interface CopyFieldProps {
  readonly label: string;
  readonly value: string;
  readonly action?: string;
  readonly multiline?: boolean;
  readonly primary?: boolean;
}

/** Keep the original value available for native copy, including on denial. */
export function CopyField(props: CopyFieldProps) {
  return <CopyValue key={props.value} {...props} />;
}

function CopyValue({label, value, action, multiline = false, primary = false}: CopyFieldProps) {
  const [state, setState] = useState<"ready" | "copying" | "copied" | "blocked">("ready");
  const id = useId();
  const container = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (state !== "copied") return undefined;
    const timer = setTimeout(() => setState("ready"), 1_800);
    return () => clearTimeout(timer);
  }, [state]);

  const copy = async (): Promise<void> => {
    setState("copying");
    try {
      await navigator.clipboard.writeText(value);
      setState("copied");
    } catch {
      setState("blocked");
      const field = container.current?.querySelector<HTMLInputElement | HTMLTextAreaElement>("input, textarea");
      field?.focus();
      field?.select();
    }
  };

  const copied = state === "copied";
  const attributes = {
    "aria-describedby": state === "blocked" ? id : undefined,
    "aria-label": label,
    readOnly: true,
    spellCheck: false,
    value,
  };
  const button = action ?? `Copy ${label}`;
  const success = multiline ? "Prompt copied" : "Copied";
  return (
    <div className="as-copy" data-multiline={multiline} ref={container}>
      {multiline ? (
        <textarea {...attributes} onFocus={(event) => event.currentTarget.select()} rows={6} />
      ) : (
        <input {...attributes} onFocus={(event) => event.currentTarget.select()} type="text" />
      )}
      <button
        aria-label={action === undefined ? button : undefined}
        className={primary ? "as-button as-button--primary" : "as-icon-button"}
        disabled={state === "copying"}
        onClick={() => void copy()}
        title={copied ? success : button}
        type="button"
      >
        <HugeiconsIcon aria-hidden="true" icon={copied ? Tick02Icon : Copy01Icon} size={16} strokeWidth={1.8} />
        {action === undefined ? null : copied ? success : button}
      </button>
      <span className="as-visually-hidden" role="status">{copied ? `${label} copied` : null}</span>
      {state === "blocked" ? (
        <p className="as-copy__error" id={id} role="alert">
          Clipboard unavailable. Copy the selected text manually.
        </p>
      ) : null}
    </div>
  );
}
