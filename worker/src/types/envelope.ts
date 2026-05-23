/** Hook context metadata sent by the Claude Code hook */
export interface HookContext {
  session_id: string;
  owner: string;
  project_dir: string;
  cwd: string;
  permission_mode: string;
  model_at_start: string;
  claude_code_version: string;
  session_end_source: string;
  git_branch?: string;
  entrypoint?: string;
}

/** Top-level JSON envelope sent by the hook to the Worker */
export interface IngestEnvelope {
  hook: HookContext;
  transcript: string;
}
