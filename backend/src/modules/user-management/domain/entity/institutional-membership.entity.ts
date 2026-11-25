import type { RoleUsers, States } from '@/modules/@shared/type/sharedTypes';
import { AppError } from '@/modules/@shared/errors/errors';
import { ErrorKindEnum, StatesEnum } from '@/modules/@shared/enums/enums';
import Id from '@/modules/@shared/domain/value-object/id.value-object';

export type InstitutionalMembershipProps = {
  id: string;
  personId: string;
  organizationId: string;
  role: RoleUsers;
  state: States;
};
/** Institutional participation is its own root; all references are identities. */
export class InstitutionalMembership {
  private currentState: States;
  private profileReference: string | null = null;
  constructor(
    readonly identity: Omit<InstitutionalMembershipProps, 'state'>,
    state: States
  ) {
    new Id(identity.id);
    new Id(identity.personId);
    new Id(identity.organizationId);
    this.currentState = state;
  }
  get key(): string {
    return `${this.identity.organizationId}:${this.identity.personId}:${this.identity.role}`;
  }
  get state(): States {
    return this.currentState;
  }
  get profileId(): string | null {
    return this.profileReference;
  }
  complete(profile: { id: string; userId: string }, role: RoleUsers): void {
    if (profile.userId !== this.identity.personId || role !== this.identity.role)
      throw new AppError(
        ErrorKindEnum.CONFLICT,
        'PROFILE_CONFLICT',
        'Perfil não pertence ao vínculo.'
      );
    new Id(profile.id);
    if (this.currentState === 'inactive')
      throw new AppError(
        ErrorKindEnum.VALIDATION,
        'MEMBERSHIP_REACTIVATION_REQUIRED',
        'Reative o vínculo para pendente e revise antes de concluir.'
      );
    this.profileReference = profile.id;
    this.currentState = StatesEnum.ACTIVE;
  }
  assertProfileData(equivalent: boolean): void {
    if (this.currentState === StatesEnum.ACTIVE && !equivalent)
      throw new AppError(
        ErrorKindEnum.CONFLICT,
        'PROFILE_DATA_MISMATCH',
        'Perfil existente divergente. Utilize a edição de perfil.'
      );
  }
  transition(state: States): void {
    if (this.identity.role === 'master')
      throw new AppError(
        ErrorKindEnum.FORBIDDEN,
        'FORBIDDEN',
        'Vínculo master protegido.'
      );
    if (state !== 'pending' && state !== 'inactive')
      throw new AppError(ErrorKindEnum.BAD_REQUEST, 'BAD_REQUEST', 'Estado inválido.');
    this.currentState = state;
  }
  static registration(
    identity: Omit<InstitutionalMembershipProps, 'state'>,
    current?: States
  ): InstitutionalMembership {
    if (current === 'inactive')
      throw new AppError(
        ErrorKindEnum.VALIDATION,
        'MEMBERSHIP_REACTIVATION_REQUIRED',
        'Reative o vínculo para pendente e revise antes de concluir.'
      );
    return new InstitutionalMembership(identity, current ?? StatesEnum.PENDING);
  }
}
