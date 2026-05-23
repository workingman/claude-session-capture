/**
 * Sanitize a project directory path into a safe R2 key component.
 *
 * Rules: extract basename, lowercase, replace non-alphanumeric chars
 * (except `-` and `_`) with `-`, strip leading/trailing `-`.
 */
export function sanitizeProjectName(path: string): string {
  // Extract basename (last path segment)
  const basename = path.replace(/\/+$/, "").split("/").pop() ?? "";
  if (!basename) return "";

  return (
    basename
      .toLowerCase()
      // Replace any character that isn't alphanumeric, hyphen, or underscore
      .replace(/[^a-z0-9\-_]/g, "-")
      // Collapse multiple consecutive hyphens
      .replace(/-{2,}/g, "-")
      // Strip leading/trailing hyphens
      .replace(/^-+|-+$/g, "")
  );
}

/**
 * Format an ISO 8601 timestamp into compact form: YYYYMMDDTHHMMSSZ
 */
export function formatTimestamp(isoTimestamp: string): string {
  const d = new Date(isoTimestamp);
  if (isNaN(d.getTime())) {
    throw new Error(`Invalid timestamp: ${isoTimestamp}`);
  }

  const y = d.getUTCFullYear();
  const mo = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  const h = String(d.getUTCHours()).padStart(2, "0");
  const mi = String(d.getUTCMinutes()).padStart(2, "0");
  const s = String(d.getUTCSeconds()).padStart(2, "0");

  return `${y}${mo}${day}T${h}${mi}${s}Z`;
}

/**
 * Build the R2 key prefix for a session's objects.
 *
 * Format: `{owner}/{project}/{timestamp}_{session_id}/`
 *
 * Fallback chain for project: projectDir → cwd → "unknown"
 */
export function buildR2KeyPrefix(
  owner: string,
  projectDir: string,
  cwd: string,
  sessionId: string,
  timestampStart: string,
): string {
  let project = sanitizeProjectName(projectDir);
  if (!project) {
    project = sanitizeProjectName(cwd);
  }
  if (!project) {
    project = "unknown";
  }

  const sanitizedOwner = sanitizeProjectName(owner) || "unknown";
  const ts = formatTimestamp(timestampStart);
  return `${sanitizedOwner}/${project}/${ts}_${sessionId}/`;
}
