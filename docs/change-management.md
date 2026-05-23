# Change Management Checklist: Session Capture Rollout

This document provides a rollout plan, communication templates, privacy
guidance, and a developer FAQ for deploying Session Capture to a development
team. It is a standalone companion to the
[Implementation Guide](implementation-guide.md).

**Audience:** Team leads and engineering managers rolling out Session Capture.

---

## 1. Communication Plan

### Announcement Template

Customize and send this to your team before rollout begins:

> **Subject:** Introducing Session Capture for AI-Assisted Development
>
> Team,
>
> We are rolling out **Session Capture**, a system that automatically archives
> Claude Code session transcripts into structured, searchable storage. The goal
> is to build a shared library of engineering knowledge — problem-solving
> approaches, architectural decisions, debugging techniques — that benefits the
> whole team.
>
> **What IS captured:**
> - Session transcripts (the JSONL files Claude Code already writes locally)
> - Extracted metadata: models used, token counts, tool usage, timestamps,
>   project name, git branch
>
> **What is NOT captured:**
> - Your identity — there is no per-user authentication or tracking
> - Files outside the transcript — your source code, environment variables,
>   secrets, and local files are not uploaded
> - Sessions from other tools — only Claude Code sessions with hooks configured
> - Keystrokes, screen recordings, or anything beyond the transcript file
>
> **What changes for you:**
> - You will run an install script once (~2 minutes)
> - After that, session uploads happen silently in the background
> - There is zero impact on Claude Code performance — hooks exit instantly
>
> More details, FAQ, and the rollout timeline are below. Questions? Reach out
> to [contact person].

### Key Messages to Reinforce

- This captures the **session transcript that Claude Code already writes to
  disk** — it is not new surveillance.
- The system has **no per-user tracking**. Authentication is at the
  organization level via a shared service token.
- Hooks **never block or slow down** Claude Code. They exit immediately and
  upload in the background.
- The long-term purpose is **organizational memory** — making past
  problem-solving searchable and reusable.

---

## 2. Phased Rollout Timeline

### Phase 1: Pilot (Week 1-2)

**Scope:** 2-3 volunteers from the team.

- [ ] Deploy infrastructure per the Implementation Guide (Part 1)
- [ ] Onboard pilot users per the Implementation Guide (Part 2)
- [ ] Pilot users run Session Capture for 1-2 weeks of normal work
- [ ] Collect feedback: any issues, concerns, or rough edges
- [ ] Verify data in D1 and R2 (operator spot-checks)
- [ ] Address any bugs or configuration issues before expanding

**Exit criteria:** Pilot users confirm no impact on workflow; operator confirms
data is flowing correctly; no unresolved blockers.

### Phase 2: Team-Wide Opt-In (Week 3-4)

**Scope:** All team members invited; installation is optional.

- [ ] Send the announcement (Section 1) to the full team
- [ ] Hold a brief Q&A session (15 minutes, address FAQ items below)
- [ ] Share install instructions and credentials via secure channel
- [ ] Support developers through installation
- [ ] Monitor ingestion volume and error rates
- [ ] Address questions and concerns as they arise

**Exit criteria:** Majority of team has opted in; no significant objections
remain unresolved.

### Phase 3: Standard Practice (Week 5+)

**Scope:** Session Capture becomes the default for all team members.

- [ ] Communicate that Session Capture is now standard practice
- [ ] Include install script in new developer onboarding documentation
- [ ] Run catch-up prompt for any developers with historical sessions to
      backfill
- [ ] Establish periodic check-in (monthly) to review system health
- [ ] Document any org-specific procedures or exceptions

**Note on mandatory vs. optional:** Whether Phase 3 is "mandatory" or "strongly
encouraged" depends on your organization's culture and policies. The system
works best with full participation, but forced adoption without buy-in can
create resentment. The pilot and opt-in phases build trust first.

---

## 3. Privacy and Data Handling

### What is collected

| Data                    | Source                          | Example                          |
| :---------------------- | :------------------------------ | :------------------------------- |
| Session transcript      | Claude Code JSONL file          | Full conversation: prompts, responses, tool calls |
| Project name            | `CLAUDE_PROJECT_DIR` basename   | `acme-api`                       |
| Git branch              | Transcript metadata             | `feature/login-flow`             |
| Models used             | Transcript records              | `["claude-opus-4-6"]`           |
| Token counts            | Transcript usage fields         | Input: 45000, Output: 12000      |
| Tool usage              | Transcript content blocks       | `{"Read":8,"Edit":3,"Bash":5}`   |
| Timestamps              | Transcript records              | Start/end times, duration        |
| Working directory       | Hook stdin                      | `/Users/dev/acme-api`            |

### What is NOT collected

- **User identity.** There is no per-user authentication. The system uses a
  shared corporate-level service token. There is no way to attribute a session
  to a specific developer from the stored data alone.
- **Files outside the transcript.** Source code, `.env` files, credentials,
  and local files are not read or uploaded. Only the transcript JSONL that
  Claude Code already writes is sent.
- **Sessions from other machines or tools.** Only Claude Code instances with
  hooks configured will upload. Personal machines, side projects, or other AI
  tools are unaffected.
- **Screen recordings, keystrokes, or input outside Claude Code.**

### Architecture isolation

Session Capture uses an **instance-per-org architecture**:

- Each organization gets its own Cloudflare Worker, R2 bucket, and D1 database.
- There is no shared infrastructure or multi-tenant data mixing.
- Data stays within the organization's own Cloudflare account.
- No data is sent to Sense & Motion or any third party.

### Hook safety guarantees

- Hooks **always exit 0** regardless of errors. A failure in the upload path
  (network down, auth expired, disk full) is logged to stderr and silently
  ignored. Claude Code is never affected.
- Errors go to stderr only — they do not appear in the Claude Code UI.
- The upload runs in a **background subshell**. Even if the upload takes 30
  seconds, the hook itself exits in milliseconds.

---

## 4. Developer FAQ

### "What exactly is captured?"

Session transcripts in JSONL format — the same files Claude Code already writes
to your local `~/.claude/sessions/` directory. The system also extracts
metadata from these transcripts: token counts, models used, tool usage
summaries, timestamps, and project names. No additional data is collected
beyond what is already in the transcript file.

### "Can my manager see my sessions?"

The system has **no per-user authentication or identity tracking**. Sessions
are stored with a project name and timestamps, but not with a developer name,
email, or user ID. The service token used for upload is shared across the
entire organization — it does not identify individual developers.

That said, transcripts may contain contextual clues (file paths with usernames,
commit messages, working directories). The system does not strip these, but
they are incidental, not indexed or queryable.

### "Does this slow down Claude Code?"

No. The hooks exit immediately (exit code 0, always). The actual transcript
upload happens in a background subshell (`( curl ... ) &`), which runs
independently after the hook exits. There is zero impact on Claude Code
startup, response time, or shutdown latency.

### "What if I work on personal projects?"

Session Capture only uploads transcripts from Claude Code instances where the
hooks are configured. If you use Claude Code for personal projects on the same
machine, those sessions will also be captured — the hooks fire for all sessions,
not per-project.

Options if this is a concern:

- Use a separate Claude Code configuration (different `~/.claude/settings.json`)
  for personal work.
- Remove the hook entries from settings when doing personal work and re-add them
  later.
- Discuss with your team lead whether a per-project opt-out mechanism is needed.

### "Can I opt out?"

This depends on your organization's policy. During the opt-in phase (Phase 2),
participation is voluntary. If Session Capture becomes standard practice
(Phase 3), your team lead will communicate expectations. You can always remove
the hook entries from `~/.claude/settings.json` to stop uploads — the hooks are
under your control.

### "What happens to my data?"

Transcripts are stored in your organization's own Cloudflare R2 bucket and D1
database. The data is not shared with Sense & Motion, Anthropic, or any
external party. It stays within your organization's Cloudflare account. Access
to the stored data is controlled by your organization's Cloudflare
account administrators.

### "What if the upload fails?"

The hook logs the error to stderr and exits cleanly. Claude Code is unaffected.
The missed session will be picked up by the catch-up mechanism — a prompt you
can run in Claude Code to scan for and upload any sessions that were not
captured on first attempt.

### "Is the transcript modified before upload?"

No. The raw JSONL transcript is stored byte-for-byte in R2 as `raw.jsonl`. The
Worker parses it to extract metadata, but the original file is preserved
exactly as Claude Code wrote it.

---

## 5. Day 1 Checklist for Team Leads

Use this checklist on the day you begin rollout (start of Phase 1 or Phase 2):

### Before the announcement

- [ ] Infrastructure is deployed and verified (health endpoint returns 200)
- [ ] Service Token credentials are stored in a secure shared location
      (1Password, Vault)
- [ ] You have tested the full flow yourself (install, session, upload,
      verify in D1)
- [ ] Announcement message is customized with your team's specifics
- [ ] FAQ is reviewed and any org-specific answers are added
- [ ] A support channel is identified (Slack channel, email alias, etc.)

### Day of announcement

- [ ] Send the announcement to the team
- [ ] Share the link to this document and the Implementation Guide
- [ ] Share credentials via secure channel (not in the announcement itself)
- [ ] Be available for questions for the first hour
- [ ] Schedule a brief Q&A session within the first week

### First week follow-up

- [ ] Check ingestion volume: are sessions flowing in?
- [ ] Follow up with anyone who had installation issues
- [ ] Spot-check a few sessions in D1 to verify metadata quality
- [ ] Document any org-specific issues or workarounds
- [ ] Report back to the team: "X sessions captured, system is working"
