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
  // Launch arguments the delivery adapter adds (an MCP config, plugin folders)
  extraArgs: string[];
  // The first prompt: the brief, or what a session with nothing to do yet starts on
  firstPrompt?: string;
}

export interface Advice {
  advisor?: string;
  // What the person should know, such as an advisor left off
  notes: string[];
}

export interface Harness {
  id: string;
  // The Herdr label that holds the session id
  sidLabel: string;
  // The executable argv that starts (or resumes) the session
  launch(spec: LaunchSpec): string[];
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
