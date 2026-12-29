export class HttpError extends Error {
  constructor(readonly statusCode: number, message: string) { super(message); }
}
export const badRequest = (message: string): HttpError => new HttpError(400, message);
