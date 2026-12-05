// Claude Code keeps a session's transcript at <projects>/<key of its cwd>/<sid>.jsonl, with a
// <sid>/ folder beside it for some sessions. A session resumed from another folder than the one it
// last ran in (after a move, say) is looked up under the wrong key, so before resuming, the newest
// copy is put under the record's cwd. Planning is pure; the fs layer below runs it.

export interface Found {
  key: string; // the project folder's name under <projects>
  mtime: number;
  folder: boolean; // a <sid>/ folder sits beside the transcript
}

export interface Copy {
  from: string;
  to: string;
}

export function projectKey(_cwd: string): string {
  return "";
}

export function transcriptCopies(_projects: string, _sid: string, _cwd: string, _found: Found[], _stamp: string): Copy[] {
  return [];
}

export async function findTranscripts(_projects: string, _sid: string): Promise<Found[]> {
  return [];
}

export async function placeTranscript(_projects: string, _sid: string, _cwd: string, _stamp: string): Promise<{ found: Found[]; copies: Copy[] }> {
  return { found: [], copies: [] };
}
