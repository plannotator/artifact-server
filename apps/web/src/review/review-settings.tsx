import {useState} from "react";
import {ArrowLeft01Icon, Moon02Icon, Sun03Icon} from "@hugeicons/core-free-icons";
import {HugeiconsIcon} from "@hugeicons/react";

import {api, type Project, type Session} from "@/api/client";
import {StatePanel} from "@/components/product";
import {Button, ButtonLink} from "@/components/ui/button";
import {NativeSelect, NativeSelectOptGroup, NativeSelectOption} from "@/components/ui/native-select";
import {ArtifactMark} from "./artifact-mark.tsx";
import {forgetReview, parseSettingsRoute, reviewDestination, type SettingsRoute} from "./review-routes.ts";
import {ApiKeysScreen} from "./settings-api-keys.tsx";
import {McpScreen} from "./settings-mcp.tsx";
import {MembersScreen} from "./settings-members.tsx";
import {SettingsProject, SettingsProjects} from "./settings-projects.tsx";
import {PublicLinksScreen} from "./settings-public-links.tsx";
import {WebmcpScreen} from "./settings-webmcp.tsx";
import "./review-settings.css";
import "./review-public-links.css";

interface ReviewSettingsProps {
  readonly onProjectsChanged: () => Promise<readonly Project[]>;
  readonly onThemeChange: () => void;
  readonly projects: readonly Project[];
  readonly session: Session;
  readonly theme: "dawn" | "moon";
}

/** Render project and installation administration inside the canonical application. */
export function ReviewSettings({
  onProjectsChanged,
  onThemeChange,
  projects,
  session,
  theme,
}: ReviewSettingsProps) {
  const route = parseSettingsRoute(window.location.pathname);
  const principal = session.principal;
  const directHuman = principal.kind === "human"
    && principal.authorizedByPrincipalId === null;
  const canManageProjects = directHuman
    || principal.capabilities.includes("project:manage");
  const administrator = directHuman
    && principal.membershipRole === "administrator";
  // Members rotate their own keys only from a browser session; the server
  // refuses the same request from any API key or bearer token.
  const ownApiKeys = directHuman
    && !administrator
    && session.authenticationMethod === "session";
  const {href, context} = reviewDestination(principal.id, projects);
  const [leaving, setLeaving] = useState(false);
  const [signOutError, setSignOutError] = useState(false);
  const signOut = async () => {
    if (leaving) return;
    setLeaving(true);
    setSignOutError(false);
    try {
      await api.logout();
      forgetReview();
      window.location.assign("/review");
    } catch {
      setSignOutError(true);
      setLeaving(false);
    }
  };
  const groups = settingsGroups({administrator, canManageProjects, ownApiKeys});

  return (
    <div className="as-settings">
      <header className="as-settings__header">
        <div className="as-settings__header-inner">
          <a aria-label="Artifact Server" className="as-settings__brand" href={href}>
            <span className="as-settings__brand-mark">
              <ArtifactMark className="as-settings__mark" />
            </span>
            <span className="as-settings__brand-label">Settings</span>
          </a>
          <ButtonLink
            aria-describedby={context === null ? undefined : "review-context"}
            className="as-settings__return"
            href={href}
            size="sm"
            variant="outline"
          >
            <HugeiconsIcon data-icon="inline-start" icon={ArrowLeft01Icon} strokeWidth={1.8} />
            Back to review
          </ButtonLink>
          {context === null ? null : (
            <span className="as-settings__context" id="review-context" title={context}>
              <bdi>{context}</bdi>
            </span>
          )}
          <div className="as-settings__header-actions">
            <button
              aria-label={theme === "moon" ? "Use light theme" : "Use dark theme"}
              className="as-icon-button"
              onClick={onThemeChange}
              title={theme === "moon" ? "Use light theme" : "Use dark theme"}
              type="button"
            >
              <HugeiconsIcon aria-hidden="true" icon={theme === "moon" ? Sun03Icon : Moon02Icon} size={16} strokeWidth={1.8} />
            </button>
            <Button aria-busy={leaving} disabled={leaving} onClick={() => void signOut()} size="sm" variant="ghost">
              {leaving ? "Leaving…" : "Sign out"}
            </Button>
          </div>
        </div>
        {signOutError ? (
          <p className="as-settings__sign-out-error" role="alert">Couldn’t confirm sign out. Try again.</p>
        ) : null}
      </header>
      <div className="as-settings__layout">
        <SettingsNavigation groups={groups} route={route} />
        <main className="as-settings__content" id="main-content">
          <SettingsContent
            administrator={administrator}
            canManageProjects={canManageProjects}
            onProjectsChanged={onProjectsChanged}
            ownApiKeys={ownApiKeys}
            projects={projects}
            route={route}
            session={session}
            viewerId={principal.id}
          />
        </main>
      </div>
    </div>
  );
}

function SettingsContent({
  administrator,
  canManageProjects,
  onProjectsChanged,
  ownApiKeys,
  projects,
  route,
  session,
  viewerId,
}: {
  readonly administrator: boolean;
  readonly canManageProjects: boolean;
  readonly onProjectsChanged: () => Promise<readonly Project[]>;
  readonly ownApiKeys: boolean;
  readonly projects: readonly Project[];
  readonly route: SettingsRoute;
  readonly session: Session;
  readonly viewerId: string;
}) {
  if (route.kind === "notFound") {
    return (
      <StatePanel
        action={(
          <ButtonLink href="/review/settings/projects" variant="outline">
            View settings
          </ButtonLink>
        )}
        description="This Artifact Server settings route does not exist."
        title="Page not found"
      />
    );
  }
  if (route.kind === "projects" || route.kind === "project") {
    if (!canManageProjects) return <ProjectPermissionRequired />;
    if (route.kind === "projects") {
      return (
        <SettingsProjects
          canManage={canManageProjects}
          gitHistory={session.capabilities.gitHistory}
          onProjectsChanged={onProjectsChanged}
          projects={projects}
        />
      );
    }
    return (
      <SettingsProject
        canManage={canManageProjects}
        gitHistory={session.capabilities.gitHistory}
        onProjectsChanged={onProjectsChanged}
        projectId={route.projectId}
        projects={projects}
      />
    );
  }
  if (route.kind === "mcp") return <McpScreen administrator={administrator} />;
  if (route.kind === "webmcp") return <WebmcpScreen />;
  if (route.kind === "apiKeys" && ownApiKeys) {
    return <ApiKeysScreen administrator={false} />;
  }
  if (!administrator) return <AdministratorPermissionRequired />;
  switch (route.kind) {
    case "members":
      return <MembersScreen viewerId={viewerId} />;
    case "apiKeys":
      return <ApiKeysScreen administrator />;
    case "publicLinks":
      return <PublicLinksScreen />;
  }
  return <AdministratorPermissionRequired />;
}

interface SettingsGroup {
  readonly title: string;
  readonly links: readonly {
    readonly href: string;
    readonly label: string;
    readonly route: SettingsRoute["kind"];
  }[];
}

function settingsGroups({
  administrator, canManageProjects, ownApiKeys,
}: {
  readonly administrator: boolean;
  readonly canManageProjects: boolean;
  readonly ownApiKeys: boolean;
}): readonly SettingsGroup[] {
  const groups: SettingsGroup[] = [];
  if (canManageProjects) {
    groups.push({
      title: "Workspace",
      links: [{label: "Projects", href: "/review/settings/projects", route: "projects"}],
    });
  }
  const keys = {label: "API keys", href: "/review/settings/api-keys", route: "apiKeys"} as const;
  if (administrator) {
    groups.push({
      title: "Installation",
      links: [
        {label: "Members", href: "/review/settings/members", route: "members"},
        keys,
        {label: "Public links", href: "/review/settings/public-links", route: "publicLinks"},
      ],
    });
  } else if (ownApiKeys) {
    groups.push({title: "Personal", links: [keys]});
  }
  groups.push({
    title: "Connections",
    links: [
      {label: "MCP", href: "/review/settings/mcp", route: "mcp"},
      {label: "WebMCP", href: "/review/settings/webmcp", route: "webmcp"},
    ],
  });
  return groups;
}

function SettingsNavigation({groups, route}: {
  readonly groups: readonly SettingsGroup[];
  readonly route: SettingsRoute;
}) {
  const selected = route.kind === "project" ? "projects" : route.kind;
  const links = groups.flatMap((group) => group.links);
  const active = links.find((link) => link.route === selected);
  return (
    <nav aria-label="Settings" className="as-settings__nav">
      <NativeSelect
        aria-label="Settings section"
        className="as-settings__picker"
        onChange={(event) => {
          const next = links.find((link) => link.href === event.currentTarget.value);
          if (next !== undefined) window.location.assign(next.href);
        }}
        value={route.kind === "project" ? "" : active?.href ?? ""}
      >
        {active === undefined || route.kind === "project" ? (
          <NativeSelectOption disabled value="">
            {route.kind === "project" ? "Project settings" : "Choose a section"}
          </NativeSelectOption>
        ) : null}
        {groups.map(({title, links: items}) => (
          <NativeSelectOptGroup key={title} label={title}>
            {items.map((item) => <NativeSelectOption key={item.href} value={item.href}>{item.label}</NativeSelectOption>)}
          </NativeSelectOptGroup>
        ))}
      </NativeSelect>
      {groups.map(({title, links: items}) => (
        <div className="as-settings__group" key={title}>
          <h2>{title}</h2>
          {items.map((item) => (
            <a aria-current={item === active ? "page" : undefined} href={item.href} key={item.href}>
              {item.label}
            </a>
          ))}
        </div>
      ))}
    </nav>
  );
}

function ProjectPermissionRequired() {
  return (
    <StatePanel
      description="This account cannot manage projects."
      title="Project permission required"
    />
  );
}

function AdministratorPermissionRequired() {
  return (
    <StatePanel
      description="Only an installation administrator can open this section."
      title="Administrator permission required"
    />
  );
}
