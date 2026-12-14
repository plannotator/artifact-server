import {useEffect, useMemo, useState} from "react";
import {z} from "zod";

import type {AgentPresence} from "@/api/client";

const rememberedAgentSchema = z.object({
  displayName: z.string().min(1),
  id: z.string().min(1),
});

type RememberedAgent = z.infer<typeof rememberedAgentSchema>;

interface Preference {
  readonly agent: RememberedAgent | null;
  readonly preview: boolean;
  readonly storageKey: string;
}

function readPreference(storageKey: string): Preference {
  const empty = {agent: null, preview: false, storageKey};
  try {
    const raw = localStorage.getItem(storageKey);
    if (raw === null) return empty;
    const agent = rememberedAgentSchema.safeParse(JSON.parse(raw));
    if (agent.success) return {...empty, agent: agent.data};
  } catch {
    // A preference is optional. The server's presence list is authoritative.
  }
  return empty;
}

function savePreference(storageKey: string, value: RememberedAgent | null) {
  try {
    if (value === null) localStorage.removeItem(storageKey);
    else localStorage.setItem(storageKey, JSON.stringify(value));
  } catch {
    // A full or disabled browser store must not turn a successful send into a failure.
  }
}

function normalizedName(agent: AgentPresence) {
  return agent.displayName.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
}

/** One selection for both the version and individual threads. Only a
 * successful dispatch becomes the preferred agent for the next visit. */
export function useAgentDestination(
  agents: readonly AgentPresence[],
  principalId: string,
  projectId: string,
  loaded: boolean,
) {
  const storageKey = `dispatch-default:${principalId}:${projectId}`;
  const [preference, setPreference] = useState(() => readPreference(storageKey));
  const [busy, setBusy] = useState(false);
  const selected = preference.storageKey === storageKey ? preference.agent : null;
  const current = agents.find((agent) => agent.id === selected?.id);
  const missing = loaded && selected !== null && current === undefined && !preference.preview;
  const connected = useMemo(() => agents.filter((agent) => agent.connected), [agents]);
  const mainAgent = current?.connected ? current
    : (selected === null || missing) && connected.length === 1 ? connected[0] ?? null : null;
  const disconnectedName = selected !== null && !missing && mainAgent === null
    ? current?.displayName ?? selected.displayName : null;

  useEffect(() => {
    if (preference.storageKey !== storageKey) {
      setPreference(readPreference(storageKey));
    } else if (missing) {
      // Registration deleted. A stale but still registered agent is different.
      savePreference(storageKey, null);
      setPreference({agent: null, preview: false, storageKey});
    }
  }, [missing, preference.storageKey, storageKey]);

  const directory = (agent: AgentPresence): string => {
    const peers = agents.filter((item) => item.id !== agent.id && normalizedName(item) === normalizedName(agent));
    if (!peers.some((item) => item.workingDirectory === agent.workingDirectory)) return agent.workingDirectory;
    return `${agent.workingDirectory} · ${agent.id.slice(-8)}`;
  };
  const ambiguous = (agent: AgentPresence) => agents.some((item) =>
    item.id !== agent.id && normalizedName(item) === normalizedName(agent)
  );
  const select = (agent: AgentPresence, remember: boolean) => {
    const value = {displayName: agent.displayName, id: agent.id};
    setPreference({agent: value, preview: !remember, storageKey});
    if (remember) savePreference(storageKey, value);
  };

  return {
    agents, ambiguous, busy, connected, directory, disconnectedName, mainAgent, setBusy,
    choose: (agent: AgentPresence) => select(agent, false),
    remember: (agent: AgentPresence) => select(agent, true),
  };
}

export type AgentDestination = ReturnType<typeof useAgentDestination>;
