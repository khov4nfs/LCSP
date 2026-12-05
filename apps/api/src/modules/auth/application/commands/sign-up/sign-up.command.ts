export type SignUpCommandInput = {
  email: string;
  displayName: string;
  password: string;
  correlationId?: string;
  appOrigin?: string;
};

/**
 * Carries self-registration credentials, origin, and correlation context into the auth command pipeline.
 */
export class SignUpCommand {
  /**
   * Creates a self-registration command.
   *
   * @param input - Account, password, originating web URL, and request correlation fields.
   */
  constructor(readonly input: SignUpCommandInput) {}
}
