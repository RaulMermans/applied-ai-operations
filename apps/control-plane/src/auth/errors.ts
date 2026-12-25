/** A refusal whose text is safe to show. It never quotes a token, a claim, or what the identity provider answered. */
export class AuthError extends Error {
  constructor(readonly code: string, readonly status: 400 | 401 | 403 | 503, message: string) {
    super(message);
    this.name = "AuthError";
  }
}
