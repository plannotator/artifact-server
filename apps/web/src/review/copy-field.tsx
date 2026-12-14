import {Copy01Icon, Tick02Icon} from "@hugeicons/core-free-icons";
import {HugeiconsIcon} from "@hugeicons/react";
import {useEffect, useId, useRef, useState} from "react";

interface CopyFieldProps {
  readonly label: string;
  readonly value: string;
  readonly action?: string;
  readonly format?: "line" | "prompt" | "code";
  readonly primary?: boolean;
}

/** Keep the original value available for native copy, including on denial. */
export function CopyField(props: CopyFieldProps) {
  return <CopyValue key={props.value} {...props} />;
}

function CopyValue({label, value, action, format = "line", primary = false}: CopyFieldProps) {
  const [state, setState] = useState<"ready" | "copying" | "copied" | "blocked">("ready");
  const id = useId();
  const container = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (state !== "copied") return undefined;
    const timer = setTimeout(() => setState("ready"), 1_800);
    return () => clearTimeout(timer);
  }, [state]);

  const copy = async (): Promise<void> => {
    if (state === "copying") return;
    setState("copying");
    try {
      await navigator.clipboard.writeText(value);
      setState("copied");
    } catch {
      setState("blocked");
      const field = container.current?.querySelector("input, textarea, code");
      if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
        field.focus();
        field.select();
      } else if (field instanceof HTMLElement) {
        window.getSelection()?.selectAllChildren(field);
      }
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
  const verb = format === "code" && copied ? "Copied" : "Copy";
  const button = action ?? `${verb} ${label}`;
  const success = format === "prompt" ? "Prompt copied" : "Copied";
  const text = format === "code" ? "Copy" : action;
  const buttonClass = primary ? "as-button as-button--primary"
    : format === "code" ? "as-button as-button--secondary" : "as-icon-button";
  return (
    <div className="as-copy" data-format={format} ref={container}>
      {format === "code" ? (
        <code>{value}</code>
      ) : format === "prompt" ? (
        <textarea {...attributes} onFocus={(event) => event.currentTarget.select()} rows={6} />
      ) : (
        <input {...attributes} onFocus={(event) => event.currentTarget.select()} type="text" />
      )}
      <button
        aria-disabled={state === "copying" || undefined}
        aria-label={action === undefined ? button : undefined}
        className={buttonClass}
        onClick={() => void copy()}
        title={copied ? success : button}
        type="button"
      >
        <HugeiconsIcon aria-hidden="true" icon={copied ? Tick02Icon : Copy01Icon} size={16} strokeWidth={1.8} />
        {text === undefined ? null : copied ? success : text}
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
