import { Injectable, inject, signal, DestroyRef } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { firstValueFrom } from 'rxjs';
import { AuthService } from '../../../core/services/auth.service';
import {
  PeopleApi, Person, PersonRegistrationData, Profile, PersonPatch, ProfileInput,
} from './people-api.service';
import { ApiError } from '../../../core/interceptors/api-error.interceptor';
export type EditState =
  | 'ready'
  | 'saving'
  | 'partial_success'
  | 'unknown_result'
  | 'checking'
  | 'conflict'
  | 'observed'
  | 'success';
type Resource = 'person' | 'profile';
type ExistingBase = Exclude<PersonRegistrationData, { baseState: 'absent' }>;
type EditedResource = Person | ExistingBase | Profile;
export class UnavailableEditTarget extends Error {
  readonly status = 404;

  constructor() {
    super('O cadastro selecionado não está mais disponível.');
  }
}
const identity = (resource: EditedResource) => 'membershipId' in resource
  ? { id: resource.personId, version: resource.personVersion }
  : { id: resource.id, version: resource.version };
export function errorCode(error: unknown): string | undefined {
  return error instanceof ApiError ? error.envelope.body.code : undefined;
}
export function errorStatus(error: unknown): number {
  return error instanceof ApiError
    ? error.envelope.statusCode
    : typeof error === 'object' && error !== null && 'status' in error
      ? Number(error.status)
      : 0;
}
export const isAccessLoss = (error: unknown) => [401, 403, 404].includes(errorStatus(error));
export const uncertainResult = (status: number) =>
  status === 0 || status === 408 || status >= 500 || (status >= 200 && status < 300);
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
export function registrationPersonDiff(base: ExistingBase, draft: PersonPatch): PersonPatch {
  const diff: PersonPatch = {};
  if (draft.name && !same(draft.name, base.person.name)) diff.name = draft.name;
  if (draft.address && !same(draft.address, base.person.address)) diff.address = draft.address;
  if (draft.birthday !== undefined && draft.birthday !== base.person.birthday)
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
  personSource: ExistingBase | null = null;
  profile: Profile | null = null;
  personPatch: PersonPatch = {};
  profilePatch: ProfileInput = {};
  readonly currentBaseRead = signal(false);
  private generation = 0;
  private uncertain = false;
  private current: Resource | null = null;
  private confirmed = new Set<Resource>();
  private original: EditedResource | null = null;
  private readonly contextChanges = this.auth.contextChanged
    .pipe(takeUntilDestroyed(inject(DestroyRef)))
    .subscribe(() => this.clear());

  dispose(): void {
    this.contextChanges.unsubscribe();
    this.clear();
  }
  clear() {
    this.generation++;
    this.uncertain = false;
    this.currentBaseRead.set(false);
    this.person = null;
    this.personSource = null;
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
  openShared(person: ExistingBase): void {
    this.clear();
    this.personSource = structuredClone(person);
  }
  openProfile(profile: Profile): void {
    this.clear();
    this.profile = structuredClone(profile);
  }
  beginDraft(): void {
    if (this.state() !== 'success') return;
    this.state.set('ready');
    this.message.set('Revise as novas alterações antes de salvar.');
    this.personStatus.set('Sem alterações enviadas neste rascunho');
    this.profileStatus.set('Sem alterações enviadas neste rascunho');
  }
  async save(person: PersonPatch, profile: ProfileInput): Promise<void> {
    if (!['ready', 'success'].includes(this.state())) return;
    this.personPatch = this.personSource
      ? registrationPersonDiff(this.personSource, person)
      : this.person ? personDiff(this.person, person) : {};
    this.profilePatch = this.profile ? profileDiff(this.profile, profile) : {};
    this.confirmed.clear();
    this.uncertain = false;
    this.currentBaseRead.set(false);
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
  private updateBase(resource: Resource, current: EditedResource) {
    if ('membershipId' in current) this.personSource = current;
    else if (resource === 'person') this.person = current as Person;
    else this.profile = current as Profile;
  }
  private confirm(resource: Resource, current: EditedResource) {
    this.updateBase(resource, current);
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
    const base = this.baseFor(resource);
    if (!base) return;
    this.original = structuredClone(base);
    const { id, version } = identity(base);
    this.verified.set(false);
    this.state.set('saving');
    try {
      const result =
        resource === 'person'
          ? await firstValueFrom(
              this.api.patchPerson(id, this.personPatch, version),
            )
          : await firstValueFrom(
              this.api.patchProfile(
                this.profile!.role,
                id,
                this.profilePatch,
                version,
              ),
            );
      if (generation !== this.generation) return;
      if (
        !result?.data ||
        result.data.id !== id ||
        !Number.isInteger(result.data.version) ||
        result.meta?.version !== result.data.version
      )
        throw new Error('Resposta de salvamento sem confirmação válida.');
      const source = this.personSource;
      if (resource === 'person' && source) {
        const { name, address, birthday } = this.personPatch;
        const fields = {
          ...(name ? { name } : {}),
          ...(address ? { address } : {}),
          ...(birthday ? { birthday } : {}),
        };
        const person = result.data as Person;
        const revised = { personVersion: person.version, email: person.email };
        const current: ExistingBase = source.baseState === 'complete'
          ? { ...source, ...revised, person: { ...source.person, ...fields } }
          : { ...source, ...revised, person: { ...source.person, ...fields } };
        this.confirm(resource, current);
      } else this.confirm(resource, result.data);
      await this.advance();
    } catch (error) {
      if (generation !== this.generation) return;
      if (isAccessLoss(error)) {
        this.clear();
        throw error;
      }
      const status = errorStatus(error);
      const separate = !this.profile || (!this.person && !this.personSource);
      this.uncertain = separate && uncertainResult(status);
      const fieldRefusal = status === 409 && errorCode(error) === 'EMAIL_CONFLICT';
      if (separate && !this.uncertain && (status !== 409 || fieldRefusal)) {
        this.state.set('ready');
        this.status(resource, 'Pedido recusado; rascunho preservado');
        this.message.set('O envio anterior foi recusado. ' + errorMessage(error));
        return;
      }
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
  private baseFor(resource: Resource): EditedResource | null {
    return resource === 'person' ? (this.personSource ?? this.person) : this.profile;
  }
  private async readResource(resource: Resource): Promise<EditedResource> {
    if (resource === 'profile') {
      const profile = this.profile!;
      const { data, meta } = await firstValueFrom(this.api.profile(profile.role, profile.id));
      if (data.id !== profile.id || data.personId !== profile.personId || data.role !== profile.role)
        throw new UnavailableEditTarget();
      if (!Number.isInteger(data.version) || meta?.version !== data.version)
        throw new Error('Resposta de leitura sem versão válida.');
      return data;
    }
    const source = this.personSource;
    if (!source) {
      const person = this.person!;
      const { data, meta } = await firstValueFrom(this.api.person(person.id));
      if (data.id !== person.id) throw new UnavailableEditTarget();
      if (!Number.isInteger(data.version) || meta?.version !== data.version)
        throw new Error('Resposta de leitura sem versão válida.');
      return data;
    }
    const { data, meta } = await firstValueFrom(this.api.registrationData(source.membershipId));
    if (data.baseState === 'absent' || data.personId !== source.personId ||
      data.membershipId !== source.membershipId || data.role !== source.role)
      throw new UnavailableEditTarget();
    if (!Number.isInteger(data.personVersion) || !Number.isInteger(meta?.version))
      throw new Error('Resposta de leitura sem versão válida.');
    return data;
  }
  async check(): Promise<void> {
    if (
      !this.current ||
      !this.baseFor(this.current) ||
      !['unknown_result', 'partial_success', 'conflict'].includes(this.state())
    )
      return;
    const generation = this.generation,
      resource = this.current,
      conflict = this.state() === 'conflict';
    this.state.set('checking');
    this.verified.set(false);
    try {
      const current = await this.readResource(resource);
      if (generation !== this.generation) return;
      if (this.uncertain) {
        this.updateBase(resource, current);
        this.currentBaseRead.set(true);
        this.state.set('unknown_result');
        this.status(resource, 'Estado atual consultado; pedido anterior inconclusivo');
        this.message.set('A leitura atual não confirma o pedido anterior. A escrita permanece bloqueada.');
        return;
      }
      const diff =
        resource === 'person'
          ? ('membershipId' in current
            ? registrationPersonDiff(current, this.personPatch)
            : personDiff(current as Person, this.personPatch))
          : profileDiff(current as Profile, this.profilePatch);
      if (!Object.keys(diff).length) {
        this.updateBase(resource, current);
        this.confirmed.add(resource);
        this.status(resource, 'O estado atual coincide; o pedido anterior não foi confirmado');
        const next = this.pending();
        this.current = next;
        if (!next) {
          this.state.set('observed');
          this.message.set(
            'A conferência encontrou os dados esperados. O pedido anterior não foi confirmado nem repetido.',
          );
          return;
        }
        // Read the next pending resource before allowing its mutation.
        this.original = structuredClone(this.baseFor(next));
        this.state.set('partial_success');
        await this.check();
        return;
      }
      const original = this.original;
      const changed = original && identity(current).version !== identity(original).version;
      this.updateBase(resource, current);
      this.original = structuredClone(current);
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
    } catch (error) {
      if (generation !== this.generation) return;
      if (isAccessLoss(error)) {
        this.clear();
        throw error;
      }
      this.currentBaseRead.set(false);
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
    if (!this.uncertain && this.state() === 'partial_success' && this.verified()) await this.advance();
  }
}
