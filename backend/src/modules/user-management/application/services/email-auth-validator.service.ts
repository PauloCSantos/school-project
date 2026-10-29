/** Local registration lookup; composition supplies the People-owned identity registry. */
export interface RegisteredIdentityLookup {
  verify(email: string): Promise<boolean>;
}

export interface EmailAuthValidator {
  validate(email: string): Promise<boolean>;
}

export class EmailAuthValidatorService implements EmailAuthValidator {
  constructor(readonly authUserRepository: RegisteredIdentityLookup) {}
  async validate(email: string): Promise<boolean> {
    return await this.authUserRepository.verify(email);
  }
}
