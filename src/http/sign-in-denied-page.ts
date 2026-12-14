/** What the browser that just signed in may be told about a refused login. */
export interface SignInDeniedPage {
  /** Product explanation from the admission decision. */
  readonly message: string;
  /** The email the identity provider reported to this browser; untrusted. */
  readonly providerEmail: string;
  /** Sanitized application path the person was trying to reach. */
  readonly returnTo: string;
}

/** Query value `/auth/login` accepts to ask the provider for account choice. */
export const selectAccountPrompt = "select_account";

/**
 * Self-contained styles mirroring the application's sign-in gate (`.as-gate`
 * in apps/web/src/review/review.css) with its theme tokens resolved, so the
 * page matches the "Sign in required" gate without loading application assets.
 */
const pageStyles = [
  ":root{color-scheme:dark;--canvas:oklch(0.145 0.008 326);--text:oklch(0.985 0 0);--subtle:oklch(0.711 0.019 323.02);--border:oklch(1 0 0 / 10%);--iris:color-mix(in oklab,oklch(0.585 0.233 277.117) 70%,oklch(0.985 0 0));--action:oklch(0.398 0.195 277.366);--on-action:oklch(0.962 0.018 272.314)}",
  "@media (prefers-color-scheme:light){:root{color-scheme:light;--canvas:oklch(1 0 0);--text:oklch(0.145 0.008 326);--subtle:oklch(0.542 0.034 322.5);--border:oklch(0.922 0.005 325.62);--iris:oklch(0.511 0.262 276.966);--action:oklch(0.457 0.24 277.023);--on-action:oklch(0.962 0.018 272.314)}}",
  "*{box-sizing:border-box}",
  "body{margin:0;background:var(--canvas);color:var(--text);font-family:\"Atkinson Hyperlegible Next\",ui-sans-serif,system-ui,sans-serif;-webkit-font-smoothing:antialiased}",
  "main{align-items:center;display:flex;justify-content:center;min-height:100dvh;padding:1rem}",
  "section{background:var(--canvas);border:1px solid var(--border);max-width:28rem;padding:2rem;width:100%}",
  ".mark{align-items:center;background:var(--action);color:var(--on-action);display:flex;font-family:\"Atkinson Hyperlegible Mono\",ui-monospace,monospace;font-weight:600;height:2.5rem;justify-content:center;width:2.5rem}",
  ".eyebrow{color:var(--iris);font-family:\"Atkinson Hyperlegible Mono\",ui-monospace,monospace;font-size:0.7rem;letter-spacing:0.08em;margin:1.25rem 0 0;text-transform:uppercase}",
  "h1{font-size:1.4rem;margin:0.55rem 0 0}",
  "small{color:var(--subtle);display:block;font-size:0.82rem;line-height:1.5;margin:0.55rem 0 0}",
  "small:last-of-type{margin-bottom:1.25rem}",
  "strong{color:var(--text);font-weight:600;overflow-wrap:anywhere}",
  ".button{align-items:center;background:var(--action);color:var(--on-action);display:inline-flex;font-size:0.78rem;font-weight:600;justify-content:center;min-height:2.15rem;padding:0.35rem 0.7rem;text-decoration:none}",
  ".button:focus-visible{outline:2px solid var(--iris);outline-offset:2px}",
].join("");

/** Response headers for the refused-login document; it loads nothing else. */
export const signInDeniedPageHeaders = {
  "Cache-Control": "private, no-store",
  "Content-Security-Policy":
    "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; style-src 'unsafe-inline'",
  "Content-Type": "text/html; charset=utf-8",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Robots-Tag": "noindex, nofollow",
} as const satisfies Readonly<Record<string, string>>;

/**
 * Render the page a browser sees when its provider account is not admitted.
 * The account-switch link starts a fresh login that asks the provider to let
 * the person choose another account instead of reusing the current session.
 */
export function signInDeniedPageHtml(page: SignInDeniedPage): string {
  const switchAccount = new URLSearchParams({
    prompt: selectAccountPrompt,
    returnTo: page.returnTo,
  });
  return [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="robots" content="noindex, nofollow">',
    "<title>Account not admitted · Artifact Server</title>",
    `<style>${pageStyles}</style>`,
    "</head>",
    "<body>",
    "<main>",
    '<section aria-labelledby="sign-in-denied-title">',
    '<span aria-hidden="true" class="mark">A</span>',
    '<p class="eyebrow">Artifact Server</p>',
    '<h1 id="sign-in-denied-title">This account is not admitted</h1>',
    `<small>Your sign-in provider signed you in as <strong data-provider-email>${escapeHtml(page.providerEmail)}</strong>.</small>`,
    `<small>${escapeHtml(page.message)} Ask an administrator to admit this account, or sign in with an account that has been admitted.</small>`,
    `<a class="button" href="/auth/login?${escapeHtml(switchAccount.toString())}">Sign in with a different account</a>`,
    "</section>",
    "</main>",
    "</body>",
    "</html>",
  ].join("");
}

function escapeHtml(value: string): string {
  return value.replace(/["&'<>]/gu, htmlEntity);
}

function htmlEntity(character: string): string {
  switch (character) {
    case '"':
      return "&quot;";
    case "&":
      return "&amp;";
    case "'":
      return "&#39;";
    case "<":
      return "&lt;";
    default:
      return "&gt;";
  }
}
