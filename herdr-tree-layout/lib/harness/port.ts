// The port between the tree and the agent harness that runs a session. The tree (who may start and
// message whom, naming, spaces and tabs, labels, records) is neutral; what a harness decides is how
// its CLI is launched, how a session is identified and resumed, how the role prompt gets in, what its
// end of a turn looks like, and what it offers a worker (an advisor). One adapter per harness.

import type { Copy, Found } from "../transcripts";
import type { Role } from "../tree";

export interface Model {
  model: string;
  effort: string;
  permissionMode: string;
}

// One end of a turn, as the stop guard reads it, whatever transcript it came from
export interface Turn {
  text: string;
  tools: { name: string; input: any }[];
}

export interface LaunchSpec {
  name: string;
  role: Role;
  project: string;
  parent: string;
  cwd: string;
  model: Model;
  // The session id, chosen up front, and whether the launch resumes it
  sid: string;
  resume: boolean;
  // The role prompt, rendered
  prompt: string;
  // The herdr-tree CLI the session's hooks call
  cli: string;
  // The advisor the session consults, already checked against its model (see `advisor`)
  advisor?: string;
  // The brief: the session's first prompt
  brief?: string;
  // What reaches the session as events (lib/events.ts, lib/messages.ts), the server that offers them
  // (the session's own herdr-tree MCP server) and where its files go
  events: string[];
  server: { command: string; args: string[] };
  stateDir: string;
  // The session's history is in a store that predates its own data dir: resume it where it is
  shared?: boolean;
  // Plugin folders to load (config `pluginDirs`), and whether the session's events client already
  // watches these events (lib/watches.ts)
  pluginDirs: string[];
  isWatching?: (state: string, cwd: string, events: string[]) => boolean;
}

// What a launch comes to: the program and its arguments, the environment it needs, and the files to
// write first
export interface Launch {
  argv: string[];
  env: { [key: string]: string };
  files: { path: string; content: string }[];
  // Symlinks to make first (never replacing what is there), skipped when the target is missing
  links?: { path: string; target: string }[];
}

export interface Advice {
  advisor?: string;
  // What the person should know, such as an advisor left off
  notes: string[];
}

export interface Harness {
  id: string;
  // A new session's id, in the form this harness accepts
  newSessionId(uuid: () => string): string;
  // What starts (or resumes) the session
  launch(spec: LaunchSpec): Launch;
  // The advisor a worker consults and the notes about it, from the config value and the worker's model
  advisor(configured: string | null | false | undefined, model: string): Advice;
  // Where this harness keeps a session's transcripts
  transcripts: string;
  // Whether a session can be resumed: the transcripts that hold its id
  findTranscripts(sid: string): Promise<Found[]>;
  // Resume prep: puts the newest transcript where the harness looks for it, as the copies made
  placeTranscript(sid: string, cwd: string, stamp: string): Promise<{ found: Found[]; copies: Copy[] }>;
  // The turn that just ended, from the input the end-of-turn hook was given
  endOfTurn(input: any): Promise<Turn>;
}
