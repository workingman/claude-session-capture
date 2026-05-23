const MAX_BODY_BYTES = 10_485_760; // 10 MB

/**
 * Size guard — rejects payloads larger than 10 MB.
 * Returns null if within limits, or a 413 Response if too large.
 */
export function checkSize(request: Request): Response | null {
  const contentLength = request.headers.get("Content-Length");

  if (contentLength !== null) {
    const bytes = parseInt(contentLength, 10);
    if (!isNaN(bytes) && bytes > MAX_BODY_BYTES) {
      return Response.json(
        { error: "payload too large", max_bytes: MAX_BODY_BYTES },
        { status: 413 },
      );
    }
  }

  return null;
}
