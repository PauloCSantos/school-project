import { Injectable, inject, signal, DestroyRef } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { firstValueFrom } from 'rxjs';
import { AuthService } from '../../../core/services/auth.service';
import { PeopleApi, Person, Profile, PersonPatch, ProfileInput } from './people-api.service';
import { ApiError } from '../../../core/interceptors/api-error.interceptor';
export type EditState =
  | 'ready'
  | 'saving'
  | 'partial_success'
  | 'unknown_result'
  | 'checking'
  | 'conflict'
  | 'success';
type Resource = 'person' | 'profile';
export function errorStatus(error: unknown): number {
  return error instanceof ApiError
    ? error.envelope.statusCode
    : typeof error === 'object' && error !== null && 'status' in error
      ? Number(error.status)
      : 0;
}
export const uncertainResult = (status: number) =>
  status === 0 || status >= 500 || (status >= 200 && status < 300);
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Não foi possível concluir. Tente novamente.';
}
const same = (a: unknown, b: unknown): boolean => {
  if (a && b && typeof a === 'object' && typeof b === 'object')
    return JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());
  return a === b;
};
export function personDiff(base: Person, draft: PersonPatch): PersonPatch {
  const diff: PersonPatch = {};
  if (draft.name) {
    const full = [draft.name.firstName, draft.name.middleName, draft.name.lastName]
      .filter(Boolean)
      .join(' ');
    if (full !== base.name.fullName) diff.name = draft.name;
  }
  if (draft.address && !same(draft.address, base.address)) diff.address = draft.address;
  if (draft.birthday !== undefined && draft.birthday !== base.birthday)
    diff.birthday = draft.birthday;
  if (draft.email !== undefined && draft.email.trim().toLowerCase() !== base.email)
    diff.email = draft.email.trim().toLowerCase();
  return diff;
}
export function profileDiff(base: Profile, draft: ProfileInput): ProfileInput {
  const fields = {
    master: ['cnpj'],
    administrator: ['graduation', 'salary'],
    teacher: ['graduation', 'academicTitle', 'salary'],
    student: ['paymentYear'],
    worker: ['salary'],
  }[base.role];
  return Object.fromEntries(
    fields
      .filter(
        (k) => k in draft && !same(draft[k as keyof ProfileInput], base[k as keyof ProfileInput]),
      )
      .map((k) => [k, draft[k as keyof ProfileInput]]),
  ) as ProfileInput;
}
@Injectable()
export class PeopleEditFacade {
  private readonly api = inject(PeopleApi);
  private readonly auth = inject(AuthService);
  readonly state = signal<EditState>('ready');
  readonly message = signal('Altere somente os campos necessários. O papel permanece fixo.');
  readonly personStatus = signal('Sem alterações enviadas');
  readonly profileStatus = signal('Sem alterações enviadas');
  readonly verified = signal(false);
  person: Person | null = null;
  profile: Profile | null = null;
  personPatch: PersonPatch = {};
  profilePatch: ProfileInput = {};
  private generation = 0;
  private current: Resource | null = null;
  private confirmed = new Set<Resource>();
  private original: Person | Profile | null = null;
  constructor() {
    this.auth.contextChanged
      .pipe(takeUntilDestroyed(inject(DestroyRef)))
      .subscribe(() => this.clear());
  }
  clear() {
    this.generation++;
    this.person = null;
    this.profile = null;
    this.personPatch = {};
    this.profilePatch = {};
    this.current = null;
    this.original = null;
    this.confirmed.clear();
    this.state.set('ready');
    this.verified.set(false);
    this.personStatus.set('Sem alterações enviadas');
    this.profileStatus.set('Sem alterações enviadas');
    this.message.set('Altere somente os campos necessários. O papel permanece fixo.');
  }
  open(person: Person, profile: Profile) {
    this.clear();
    this.person = structuredClone(person);
    this.profile = structuredClone(profile);
  }
  async save(person: PersonPatch, profile: ProfileInput): Promise<void> {
    if (!this.person || !this.profile || !['ready', 'success'].includes(this.state())) return;
    this.personPatch = personDiff(this.person, person);
    this.profilePatch = profileDiff(this.profile, profile);
    this.confirmed.clear();
    if (!Object.keys(this.personPatch).length)
      this.personStatus.set('Intacto; nenhum pedido enviado');
    if (!Object.keys(this.profilePatch).length)
      this.profileStatus.set('Intacto; nenhum pedido enviado');
    if (!Object.keys(this.personPatch).length && !Object.keys(this.profilePatch).length) {
      this.message.set('Nenhuma alteração. Nenhum pedido enviado.');
      return;
    }
    await this.advance();
  }
  private pending(): Resource | null {
    return Object.keys(this.personPatch).length && !this.confirmed.has('person')
      ? 'person'
      : Object.keys(this.profilePatch).length && !this.confirmed.has('profile')
        ? 'profile'
        : null;
  }
  private status(resource: Resource, text: string) {
    (resource === 'person' ? this.personStatus : this.profileStatus).set(text);
  }
  private confirm(resource: Resource, current: Person | Profile) {
    if (resource === 'person') this.person = current as Person;
    else this.profile = current as Profile;
    this.confirmed.add(resource);
    this.status(resource, 'Alteração confirmada; não será repetida');
  }
  private async advance(): Promise<void> {
    const generation = this.generation;
    const resource = this.pending();
    if (!resource) {
      this.state.set('success');
      this.message.set('Todas as etapas necessárias estão confirmadas.');
      this.current = null;
      return;
    }
    this.current = resource;
    this.original = structuredClone(resource === 'person' ? this.person : this.profile);
    this.verified.set(false);
    this.state.set('saving');
    try {
      const result =
        resource === 'person'
          ? await firstValueFrom(
              this.api.patchPerson(this.person!.id, this.personPatch, this.person!.version),
            )
          : await firstValueFrom(
              this.api.patchProfile(
                this.profile!.role,
                this.profile!.id,
                this.profilePatch,
                this.profile!.version,
              ),
            );
      if (generation !== this.generation) return;
      if (
        !result?.data ||
        result.data.id !== this.original?.id ||
        !Number.isInteger(result.data.version)
      )
        throw new Error('Resposta de salvamento sem confirmação válida.');
      this.confirm(resource, result.data);
      await this.advance();
    } catch (error) {
      if (generation !== this.generation) return;
      const status = errorStatus(error);
      this.state.set(
        status === 409
          ? 'conflict'
          : uncertainResult(status)
            ? 'unknown_result'
            : 'partial_success',
      );
      this.status(
        resource,
        status === 409
          ? 'Conflito; revisar a base preservando o rascunho'
          : uncertainResult(status)
            ? 'Resultado desconhecido; conferir antes de reenviar'
            : 'Pendente; conferir antes de retomar',
      );
      this.message.set(
        status === 409
          ? 'O cadastro mudou em outra operação. Revise sem sobrescrever alterações.'
          : uncertainResult(status)
            ? 'Não foi possível confirmar o resultado. Nenhum reenvio até conferir.'
            : 'Salvamento incompleto. Etapas confirmadas foram preservadas; valores pendentes continuam no rascunho. ' +
              errorMessage(error),
      );
    }
  }
  async check(): Promise<void> {
    if (
      !this.current ||
      !this.person ||
      !this.profile ||
      !['unknown_result', 'partial_success', 'conflict'].includes(this.state())
    )
      return;
    const generation = this.generation,
      resource = this.current,
      conflict = this.state() === 'conflict';
    this.state.set('checking');
    this.verified.set(false);
    try {
      const result =
        resource === 'person'
          ? await firstValueFrom(this.api.person(this.person.id))
          : await firstValueFrom(this.api.profile(this.profile.role, this.profile.id));
      if (generation !== this.generation) return;
      const diff =
        resource === 'person'
          ? personDiff(result.data as Person, this.personPatch)
          : profileDiff(result.data as Profile, this.profilePatch);
      if (!Object.keys(diff).length) {
        this.confirm(resource, result.data);
        const next = this.pending();
        this.current = next;
        if (!next) {
          this.state.set('success');
          this.message.set(
            'Conferência encontrou todas as alterações. Nenhum pedido foi repetido.',
          );
          return;
        }
        // Read the next pending resource before allowing its mutation.
        this.original = structuredClone(next === 'person' ? this.person : this.profile);
        this.state.set('partial_success');
        await this.check();
        return;
      }
      const original = this.original;
      const changed = original && result.data.version !== original.version;
      if (resource === 'person') this.person = result.data as Person;
      else this.profile = result.data as Profile;
      this.original = structuredClone(result.data);
      if (conflict || changed) {
        this.verified.set(true);
        this.state.set('conflict');
        this.message.set(
          'Base recarregada. Rascunho preservado: revise os campos antes de enviar.',
        );
        return;
      }
      this.state.set('partial_success');
      this.verified.set(true);
      this.status(resource, 'Pendência conferida; pronta para retomada explícita');
      this.message.set(
        'Conferência confirmou os campos ainda pendentes. Retome somente a etapa faltante.',
      );
    } catch {
      if (generation !== this.generation) return;
      this.state.set('unknown_result');
      this.message.set(
        'A conferência falhou. O resultado continua sem confirmação; tente conferir novamente.',
      );
    }
  }
  review() {
    if (this.state() !== 'conflict' || !this.verified()) return;
    this.state.set('ready');
    this.verified.set(false);
    this.message.set('Revise o rascunho contra a base atual antes de enviar.');
  }
  async retry() {
    if (this.state() === 'partial_success' && this.verified()) await this.advance();
  }
}
