/** Transport configuration is supplied by composition, never imported from a business route. */
export const allowedSessionOrigins = (): string[] =>
  (process.env.SESSION_ALLOWED_ORIGINS ?? 'http://localhost:4200,http://localhost:3000')
    .split(',')
    .map(origin => origin.trim())
    .filter(Boolean);
