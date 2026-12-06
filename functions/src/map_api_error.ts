// The error every map provider throws. index.ts turns it into an "unavailable" HttpsError.

export class MapApiError extends Error {
  constructor(
    message: string,
    readonly http_status: number | null,
  ) {
    super(message);
    this.name = "MapApiError";
  }
}
