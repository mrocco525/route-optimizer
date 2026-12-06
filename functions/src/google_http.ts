// Shared POST helper for Google APIs: timeout, error logging without the key.

import { logger } from "firebase-functions";
import { GOOGLE_TIMEOUT_MS } from "./config";

/** Any failure talking to Google. index.ts turns it into an "unavailable" HttpsError. */
export class GoogleApiError extends Error {
  constructor(
    message: string,
    readonly http_status: number | null,
  ) {
    super(message);
    this.name = "GoogleApiError";
  }
}

const MAX_LOGGED_BODY_LENGTH = 4000;

export async function post_google_json(
  url: string,
  api_key: string,
  field_mask: string,
  body: unknown,
  api_name: string,
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": api_key,
        "X-Goog-FieldMask": field_mask,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(GOOGLE_TIMEOUT_MS),
    });
  } catch (error) {
    const timed_out = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    logger.error(`${api_name} request failed`, {
      reason: timed_out ? `timed out after ${GOOGLE_TIMEOUT_MS} ms` : String(error),
    });
    throw new GoogleApiError(`${api_name} request failed`, null);
  }

  const text = await response.text();
  if (!response.ok) {
    // Log status and body only. The API key travels in a header and is never logged.
    logger.error(`${api_name} returned HTTP ${response.status}`, {
      status: response.status,
      body: text.slice(0, MAX_LOGGED_BODY_LENGTH),
    });
    throw new GoogleApiError(`${api_name} returned HTTP ${response.status}`, response.status);
  }

  try {
    return text.length === 0 ? {} : JSON.parse(text);
  } catch {
    logger.error(`${api_name} returned invalid JSON`, { body: text.slice(0, MAX_LOGGED_BODY_LENGTH) });
    throw new GoogleApiError(`${api_name} returned invalid JSON`, response.status);
  }
}
