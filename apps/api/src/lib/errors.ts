export class HttpError extends Error {
  constructor(public status: number, public code: string, message?: string, public details?: unknown) {
    super(message ?? code);
  }
}
export const badRequest = (code: string, message?: string, details?: unknown) => new HttpError(400, code, message, details);
export const unauthorized = (message = 'Bitte anmelden') => new HttpError(401, 'unauthorized', message);
export const forbidden = (message = 'Keine Berechtigung') => new HttpError(403, 'forbidden', message);
export const notFound = (message = 'Nicht gefunden') => new HttpError(404, 'not_found', message);
export const conflict = (code: string, message?: string) => new HttpError(409, code, message);
