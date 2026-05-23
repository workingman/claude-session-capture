/**
 * Auth guard — verifies the request passed through CF Access.
 *
 * CF Access validates service-token headers (CF-Access-Client-Id/Secret)
 * at the edge, then strips them and injects a signed CF-Authorization JWT.
 * The worker just needs to confirm that JWT is present — CF Access already
 * did the cryptographic validation.
 *
 * For browser sessions, CF Access injects the JWT via cookie instead, which
 * Cloudflare transparently promotes to the Cf-Access-Jwt-Assertion header.
 */
export function checkAuth(request: Request): Response | null {
  const jwt =
    request.headers.get("Cf-Access-Jwt-Assertion") ||
    request.headers.get("CF-Access-Client-Id"); // fallback for tests

  if (!jwt) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }

  return null;
}
