import {PageHeader} from "@/components/product";
import {ButtonLink} from "@/components/ui/button";
import {CopyField} from "./copy-field.tsx";

/** Explain the supported local and team MCP connection paths for this installation. */
export function McpScreen({administrator}: {readonly administrator: boolean}) {
  return (
    <div className="flex flex-col gap-8">
      <PageHeader
        description="Give AI clients authenticated access to projects, artifacts, versions, and comments. Choose the setup that matches where Artifact Server runs."
        eyebrow="Connections"
        title="Connect agents with MCP"
      />

      <div className="grid gap-4 xl:grid-cols-2">
        <ConnectionCard
          description="Run this on the computer where Artifact Server and your AI client are installed. It detects Codex, Claude Code, Cursor, or VS Code, updates the client configuration, and verifies the connection."
          eyebrow="Local installation"
          title="Connect automatically"
        >
          <CopyField format="code" label="local connection command" value="artifactserver connect" />
          <p className="text-xs leading-5 text-muted-foreground text-pretty">
            If more than one supported client is installed, add its name: <code>codex</code>,{" "}
            <code>claude</code>, <code>cursor</code>, or <code>vscode</code>.
          </p>
        </ConnectionCard>

        <ConnectionCard
          description="Add this exact address in your client’s MCP settings. The client should open browser sign-in when it connects."
          eyebrow="Team or remote server"
          title="Connect with the server address"
        >
          <CopyField format="code" label="MCP server address" value={`${window.location.origin}/mcp`} />
          <p className="text-xs leading-5 text-muted-foreground text-pretty">
            If the client cannot use browser authentication, ask an administrator for a scoped
            API key. Never paste a key into chat.
          </p>
          {administrator ? (
            <ButtonLink className="justify-self-start" href="/review/settings/api-keys" size="xs" variant="outline">
              Manage API keys
            </ButtonLink>
          ) : null}
        </ConnectionCard>
      </div>

      <section className="grid gap-5 border p-5 sm:p-6" aria-labelledby="mcp-after-connection">
        <header className="grid gap-1">
          <h2 className="font-heading text-lg font-semibold text-balance" id="mcp-after-connection">
            Check the connection
          </h2>
          <p className="max-w-3xl text-sm leading-6 text-muted-foreground text-pretty">
            Inspect the managed service and client registration without changing either one.
          </p>
        </header>
        <CopyField format="code" label="connection check command" value="artifactserver doctor" />
        <p className="text-xs leading-5 text-muted-foreground text-pretty">
          To remove a managed local connection, run <code>artifactserver disconnect</code>.
        </p>
      </section>

      <section className="grid gap-5 border p-5 sm:p-6" aria-labelledby="mcp-agent-skill">
        <header className="grid gap-1">
          <h2 className="font-heading text-lg font-semibold text-balance" id="mcp-agent-skill">
            Give agents the Artifact Server skill
          </h2>
          <p className="max-w-3xl text-sm leading-6 text-muted-foreground text-pretty">
            The optional skill teaches an agent to use MCP for server data and the CLI for files
            on its computer. Artifact bytes are never copied into MCP tool arguments.
          </p>
        </header>
        <CopyField format="code" label="skill installation command" value="npx skills add plannotator/artifact-server" />
      </section>
    </div>
  );
}

function ConnectionCard({
  children,
  description,
  eyebrow,
  title,
}: {
  readonly children: React.ReactNode;
  readonly description: string;
  readonly eyebrow: string;
  readonly title: string;
}) {
  return (
    <section className="flex flex-col gap-5 border p-5 sm:p-6">
      <header className="grid gap-2">
        <p className="font-mono text-xs font-semibold text-primary uppercase">{eyebrow}</p>
        <h2 className="font-heading text-xl font-semibold text-balance">{title}</h2>
        <p className="text-sm leading-6 text-muted-foreground text-pretty">{description}</p>
      </header>
      <div className="mt-auto grid gap-3">{children}</div>
    </section>
  );
}
