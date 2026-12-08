import {
  draftFromRegistrationData,
  personFromDraft,
  profileFromDraft,
  registrationFromDraft,
} from '../../data-access/mappers/people.mapper';
import {
  Component, DestroyRef, ElementRef, Injector, OnInit, afterNextRender, computed, inject, signal,
  viewChild,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { firstValueFrom, forkJoin } from 'rxjs';
import { AuthService } from '../../../../core/services/auth.service';
import {
  createPeopleForm,
  configurePeopleForm,
  readDraft,
  patchDraft,
  blank,
  Draft,
} from '../../util/forms/people-form';
import { NameFieldComponent } from '../../ui/name-field/name-field.component';
import { AddressFieldComponent } from '../../ui/address-field/address-field.component';
import { RecordModalComponent } from '../../../../shared/ui/record-modal/record-modal.component';
import { DraftCloseState } from '../../../../shared/ui/record-modal/draft-close.state';
import {
  RecordActionsComponent,
  RecordAction,
} from '../../../../shared/ui/record-actions/record-actions.component';
import { StateBannerComponent } from '../../../../shared/ui/state-banner/state-banner.component';
import { Role } from '../../../../domain/users/role.type';
import {
  PeopleApi,
  Person,
  Profile,
  Membership,
  PersonInput,
  PersonRegistrationData,
  ProfileInput,
  RegistrationInput,
} from '../../data-access/people-api.service';
import {
  PeopleEditFacade,
  profileDiff,
  registrationPersonDiff,
  errorMessage,
  errorCode,
  errorStatus,
  isAccessLoss,
  uncertainResult,
} from '../../data-access/people-edit.facade';
type ListingAction = { kind: 'complete' | 'edit' | 'shared' | 'change' | 'inactive'; label: string };
type Origin = { member: Membership; data: PersonRegistrationData };
type RoleTarget = {
  role: Exclude<Role, 'master'>;
  membership: Pick<Membership, 'id' | 'version' | 'state'> | null;
  profile: Pick<Profile, 'id' | 'version'> | null;
};
class RoleTargetChanged extends Error {
  constructor() {
    super('O vínculo ou perfil de destino mudou. Feche e revise o cadastro atual.');
  }
}
type DeferredRegistration = {
  origin: Origin;
  draft: Draft;
  completing: Membership | null;
  changing: Membership | null;
  previous: Membership | null;
  target: RoleTarget | null;
};
type PendingWrite =
  | { kind: 'registration'; input: RegistrationInput; key: string }
  | { kind: 'master'; input: PersonInput & { email: string; creationMode: 'full' } }
  | { kind: 'membership'; member: Membership; state: 'pending' | 'inactive'; reason: string };
type MembershipAction = 'inactive' | 'change' | 'reactivate';
const labels: Record<Role, string> = {
  master: 'Master',
  administrator: 'Administrador',
  teacher: 'Professor',
  student: 'Aluno',
  worker: 'Colaborador',
};
@Component({
  selector: 'app-people',
  standalone: true,
  imports: [
    CommonModule,
    ReactiveFormsModule,
    NameFieldComponent,
    AddressFieldComponent,
    RecordModalComponent,
    RecordActionsComponent,
    StateBannerComponent,
  ],
  providers: [PeopleEditFacade],
  templateUrl: './people.component.html',
  styleUrl: './people.component.scss',
})
export class PeopleComponent implements OnInit {
  readonly api = inject(PeopleApi);
  readonly auth = inject(AuthService);
  readonly edit = inject(PeopleEditFacade);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly injector = inject(Injector);
  private readonly peopleHeading = viewChild<ElementRef<HTMLElement>>('peopleHeading');
  readonly own = this.route.snapshot.data['own'] === true;
  readonly manager = computed(() =>
    ['master', 'administrator'].includes(this.auth.context()?.role ?? ''),
  );
  readonly loading = signal(false);
  readonly error = signal('');
  readonly notice = signal('');
  readonly people = signal<Person[]>([]);
  readonly memberships = signal<Membership[]>([]);
  readonly searchControl = new FormControl('', { nonNullable: true });
  readonly roleFilterControl = new FormControl('', { nonNullable: true });
  readonly search = toSignal(this.searchControl.valueChanges, { initialValue: '' });
  readonly roleFilter = toSignal(this.roleFilterControl.valueChanges, { initialValue: '' });
  readonly next = signal('');
  readonly open = signal(false);
  readonly editing = signal(false);
  readonly editingShared = signal(false);
  readonly completing = signal<Membership | null>(null);
  readonly changing = signal<Membership | null>(null);
  readonly origin = signal<Origin | null>(null);
  readonly preservedName = computed(() => this.storedKeys('name'));
  readonly preservedAddress = computed(() => this.storedKeys('address'));
  readonly preservedBirthday = computed(() =>
    !this.editingShared() && this.origin()?.data.person?.birthday !== undefined,
  );
  readonly invalidStored = computed(() => {
    this.formValue();
    const controls = this.form.controls;
    return (this.preservedBirthday() && controls.birthday.invalid) ||
      [...this.preservedName()].some((key) => controls.name.get(key)?.invalid) ||
      [...this.preservedAddress()].some((key) => controls.address.get(key)?.invalid);
  });
  readonly busy = signal(false);
  readonly writeState = signal<
    'ready' | 'saving' | 'unknown' | 'checking' | 'verified' | 'conflict' | 'observed' | 'success'
  >('ready');
  readonly writeMessage = signal('');
  readonly masterCompletion = signal(false);
  readonly pendingRecovery = computed(
    () =>
      (!!this.writeMessage() &&
        ['saving', 'checking', 'unknown', 'verified', 'conflict'].includes(this.writeState())) ||
      ['saving', 'checking', 'unknown_result', 'partial_success', 'conflict'].includes(
        this.edit.state(),
      ),
  );
  readonly passwordFields = new FormGroup({
    current: new FormControl('', { nonNullable: true }),
    password: new FormControl('', { nonNullable: true }),
    confirmation: new FormControl('', { nonNullable: true }),
  });
  get password() {
    return this.passwordFields.controls.password.value;
  }
  set password(value: string) {
    this.passwordFields.controls.password.setValue(value);
  }
  get passwordConfirmation() {
    return this.passwordFields.controls.confirmation.value;
  }
  set passwordConfirmation(value: string) {
    this.passwordFields.controls.confirmation.setValue(value);
  }
  readonly passwordBusy = signal(false);
  readonly passwordError = signal('');
  private pendingWrite: PendingWrite | null = null;
  private closedDraft: Draft | null = null;
  private editorMember: Membership | null = null;
  private editBaseline: Draft | null = null;
  private roleTarget: RoleTarget | null = null;
  private readonly actionDraft = new DraftCloseState();
  private deferredRegistration: DeferredRegistration | null = null;
  private readonly protectedPeople = signal(new Set<string>());
  private readonly draftClose = new DraftCloseState();
  readonly step = signal(0);
  readonly action = signal<Membership | null>(null);
  readonly actionKind = signal<MembershipAction>('inactive');
  readonly labels = labels;
  readonly commonRoles: Exclude<Role, 'master'>[] = [
    'student',
    'teacher',
    'worker',
    'administrator',
  ];
  readonly form = createPeopleForm();
  private readonly formValue = toSignal(this.form.valueChanges, { initialValue: this.form.value });
  get draft(): Draft {
    this.formValue();
    return readDraft(this.form);
  }
  set draft(value: Draft) {
    this.form.reset();
    patchDraft(this.form, value);
  }
  patchDraft(value: Partial<Draft>) {
    patchDraft(this.form, value);
  }

  readonly actionFields = new FormGroup({
    reason: new FormControl('', { nonNullable: true }),
    role: new FormControl<Exclude<Role, 'master'>>('student', { nonNullable: true }),
  });
  get reason() {
    return this.actionFields.controls.reason.value;
  }
  set reason(value: string) {
    this.actionFields.controls.reason.setValue(value);
  }
  get newRole() {
    return this.actionFields.controls.role.value;
  }
  set newRole(value: Exclude<Role, 'master'>) {
    this.actionFields.controls.role.setValue(value);
  }
  private requestGeneration = 0;
  private loadVersion = 0;
  private previousMembership: Membership | null = null;
  readonly items = computed(() =>
    this.memberships()
      .filter(
        (m) =>
          (!this.roleFilter() || m.role === this.roleFilter()) &&
          (!this.own || m.role === this.auth.context()?.role) &&
          (!this.own || (m.email || this.person(m.personId)?.email) === this.ownEmail()),
      )
      .filter((m) => {
        const p = this.person(m.personId);
        return [m.person.displayName, m.email || p?.email, this.labels[m.role], m.id, m.personId]
          .join(' ')
          .toLowerCase()
          .includes(this.search().toLowerCase());
      }),
  );
  readonly locked = computed(
    () =>
      this.busy() ||
      this.writeState() !== 'ready' ||
      !['ready', 'success'].includes(this.edit.state()),
  );
  readonly steps = computed(() =>
    this.masterCompletion()
      ? ['Dados pessoais', 'Endereço', 'Revisão']
      : this.editing()
        ? this.editingShared()
          ? ['Dados pessoais', 'Endereço', 'Revisão']
          : ['Perfil de ' + labels[this.draft.role], 'Revisão']
        : this.completing()
          ? [
              'Credencial',
              'Dados pessoais',
              'Endereço',
              'Perfil de ' + labels[this.draft.role],
              'Revisão',
            ]
          : this.draft.mode === 'partial'
            ? ['Papel e modalidade', 'Credencial', 'Dados pessoais', 'Endereço', 'Revisão']
            : [
                'Papel e modalidade',
                'Credencial',
                'Dados pessoais',
                'Endereço',
                'Perfil de ' + labels[this.draft.role],
                'Revisão',
              ],
  );
  constructor() {
    const updateForm = () =>
      configurePeopleForm(this.form, this.editing(), this.masterCompletion(), this.editingShared());
    this.form.valueChanges.pipe(takeUntilDestroyed(inject(DestroyRef))).subscribe(updateForm);
    updateForm();
    this.auth.contextChanged.pipe(takeUntilDestroyed(inject(DestroyRef))).subscribe(() => {
      this.requestGeneration++;
      this.loadVersion++;
      this.searchControl.setValue('');
      this.roleFilterControl.setValue('');
      this.next.set('');
      this.notice.set('');
      this.error.set('');
      this.step.set(0);
      this.editing.set(false);
      this.editingShared.set(false);
      this.origin.set(null);
      this.editorMember = null;
      this.editBaseline = null;
      this.roleTarget = null;
      this.actionDraft.clear();
      this.deferredRegistration = null;
      this.protectedPeople.set(new Set());
      this.newRole = 'student';
      this.actionKind.set('inactive');
      this.previousMembership = null;
      this.completing.set(null);
      this.changing.set(null);
      this.people.set([]);
      this.memberships.set([]);
      this.open.set(false);
      this.action.set(null);
      this.draft = blank();
      this.reason = '';
      this.pendingWrite = null;
      this.closedDraft = null;
      this.draftClose.clear();
      this.writeState.set('ready');
      this.writeMessage.set('');
      this.masterCompletion.set(false);
      this.passwordFields.reset();
      this.setPasswordBusy(false);
      this.passwordError.set('');
      this.busy.set(false);
      this.loading.set(false);
    });
  }
  changeContext() {
    void this.router.navigate(['/context-switch'], { info: { originUrl: this.router.url } });
  }
  logout() {
    this.auth.logout().subscribe();
    void this.router.navigate(['/login'], { replaceUrl: true });
  }
  ngOnInit() {
    void this.load();
  }
  private ownEmail(): string {
    try {
      return JSON.parse(
        atob(this.auth.getToken()!.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')),
      ).email;
    } catch {
      return '';
    }
  }
  person(id: string) {
    return this.people().find((p) => p.id === id);
  }
  displayName(member: Membership): string {
    return (
      member.person.displayName ??
      (member.state === 'pending' ? 'Cadastro pendente' : 'Nome indisponível')
    );
  }
  actionLabel(member: Membership): string {
    return `${this.displayName(member)} · ${member.personId} · ${labels[member.role]}`;
  }
  availableActions(member: Membership): ListingAction[] {
    const ownMember = member.role === this.auth.context()?.role && member.email === this.ownEmail();
    if (!this.canManage(member) || (this.own && !ownMember)) return [];
    const actions: ListingAction[] = [];
    if (!this.own && this.manager() && member.role !== 'master' && member.state !== 'active')
      actions.push({
        kind: 'complete',
        label: member.state === 'inactive' ? 'Reativar como pendente' : 'Concluir cadastro',
      });
    if (member.state === 'active')
      actions.push({
        kind: 'edit',
        label:
          this.own && member.role === 'master' && !this.person(member.personId)
            ? 'Completar meu perfil'
            : 'Editar perfil',
      });
    if (member.state !== 'inactive')
      actions.push({ kind: 'shared', label: 'Manter dados compartilhados' });
    if (!this.own && member.role !== 'master') {
      if (member.state !== 'inactive') {
        actions.push({ kind: 'change', label: 'Adicionar papel' });
        actions.push({ kind: 'inactive', label: 'Inativar vínculo' });
      }
    }
    return actions;
  }
  recordActions(member: Membership): RecordAction[] {
    return this.availableActions(member).map((action) => ({
      id: action.kind,
      label: action.label,
      tone: action.kind === 'inactive' ? 'danger' : 'neutral',
      disabled: this.loading() || this.pendingRecovery() || this.busy(),
    }));
  }
  selectAction(member: Membership, action: string) {
    const selected = this.availableActions(member).find((item) => item.kind === action);
    if (selected) this.runAction(member, selected.kind);
  }
  runAction(member: Membership, kind: ListingAction['kind']) {
    if (
      this.loading() ||
      this.pendingRecovery() ||
      this.busy() ||
      !this.availableActions(member).some((action) => action.kind === kind)
    )
      return;
    if (kind === 'complete') void this.completeMember(member);
    else if (kind === 'edit') void this.editMember(member);
    else if (kind === 'shared') void this.editSharedPerson(member);
    else this.requestAction(member, kind);
  }
  private canManage(member: Membership): boolean {
    if (!this.manager() || this.protectedPeople().has(member.personId)) return false;
    return this.auth.context()?.role === 'master' ||
      (member.role !== 'master' && !this.memberships().some(
        (candidate) => candidate.personId === member.personId && candidate.role === 'master',
      ));
  }
  private storedKeys(part: 'name' | 'address'): ReadonlySet<string> {
    const source = this.origin()?.data;
    if (this.editing() || !source?.person) return new Set();
    if (part === 'name' && source.baseState === 'complete')
      return new Set(['firstName', 'middleName', 'lastName']);
    return new Set(Object.keys(source.person[part] ?? {}));
  }
  private async readOrigin(member: Membership): Promise<Origin> {
    const { record, snapshot } = await firstValueFrom(forkJoin({
      record: this.api.membershipRecord(member.id),
      snapshot: this.api.registrationData(member.id),
    }));
    const { data } = snapshot;
    if (
      record.data.id !== member.id || record.data.personId !== member.personId ||
      record.data.role !== member.role || data.membershipId !== member.id ||
      data.personId !== member.personId || data.role !== member.role ||
      snapshot.meta.version !== record.data.version || record.meta.version !== record.data.version ||
      data.email !== record.data.email.trim().toLowerCase()
    ) throw new Error('O vínculo selecionado mudou. Atualize a lista e revise a operação.');
    return { member: record.data, data };
  }
  private async checkCurrentOrigin(member: Membership, source?: PersonRegistrationData): Promise<Origin> {
    const origin = await this.readOrigin(member);
    if (origin.member.state !== member.state || origin.member.version !== member.version ||
      (source && (source.personVersion !== origin.data.personVersion || source.email !== origin.data.email)))
      throw new Error('O vínculo ou os dados compartilhados mudaram. Reabra para revisar a base atual.');
    return origin;
  }
  private setOrigin(origin: Origin): void {
    this.origin.set(origin);
    this.patchDraft(draftFromRegistrationData(origin.data));
  }
  private editingError(error: unknown, member: Membership): void {
    if (errorStatus(error) === 403)
      this.protectedPeople.update((people) => new Set(people).add(member.personId));
    if (isAccessLoss(error)) this.clearEditor();
    this.error.set(errorMessage(error));
  }
  private clearEditor(): void {
    this.open.set(false);
    this.action.set(null);
    this.previousMembership = null;
    this.resetModal();
  }
  async load() {
    const generation = this.requestGeneration,
      loadVersion = ++this.loadVersion;
    this.loading.set(true);
    this.error.set('');
    try {
      const data = await firstValueFrom(
        forkJoin({ people: this.api.people(), memberships: this.api.memberships() }),
      );
      if (generation !== this.requestGeneration || loadVersion !== this.loadVersion) return;
      this.people.set(data.people);
      this.memberships.set(data.memberships);
    } catch (e) {
      if (generation === this.requestGeneration && loadVersion === this.loadVersion)
        this.error.set(errorMessage(e));
    } finally {
      if (generation === this.requestGeneration && loadVersion === this.loadVersion)
        this.loading.set(false);
    }
  }
  create() {
    if (!this.manager() || this.pendingRecovery() || this.busy()) return;
    this.previousMembership = null;
    this.resetModal();
    this.captureDraft();
    this.open.set(true);
  }
  private resetModal() {
    this.edit.clear();
    this.writeState.set('ready');
    this.writeMessage.set('');
    this.masterCompletion.set(false);
    this.pendingWrite = null;
    this.closedDraft = null;
    this.draftClose.clear();
    this.editing.set(false);
    this.editingShared.set(false);
    this.editorMember = null;
    this.editBaseline = null;
    this.roleTarget = null;
    this.actionDraft.clear();
    this.actionFields.reset();
    this.deferredRegistration = null;
    this.origin.set(null);
    this.completing.set(null);
    this.changing.set(null);
    this.draft = blank();
    this.step.set(0);
    this.notice.set('');
    this.error.set('');
  }
  async completeMember(member: Membership) {
    if (
      !this.canManage(member) ||
      member.role === 'master' ||
      member.state === 'active' ||
      this.loading() ||
      this.pendingRecovery()
    )
      return;
    if (member.state === 'inactive') {
      this.requestAction(member, 'reactivate');
      return;
    }
    this.resetModal();
    this.previousMembership = null;
    this.completing.set(member);
    this.patchDraft({ role: member.role });
    this.patchDraft({ mode: 'complete' });
    this.patchDraft({ credentialMode: 'existing' });
    this.patchDraft({ email: member.email || this.person(member.personId)?.email || '' });
    this.captureDraft();
    this.open.set(true);
    await this.prepareCompletion(member);
  }
  private async prepareCompletion(member: Membership) {
    const generation = this.requestGeneration;
    this.busy.set(true);
    try {
      const [origin, profiles] = await Promise.all([
        this.checkCurrentOrigin(member),
        firstValueFrom(this.api.profiles(member.role)),
      ]);
      if (generation !== this.requestGeneration) return;
      if (origin.member.state !== 'pending')
        throw new Error('O vínculo precisa estar pendente para revisão do cadastro.');
      this.setOrigin(origin);
      const profile = profiles.find((p) => p.personId === member.personId);
      if (profile) this.fillProfile(profile);
      this.captureDraft();
      this.completing.set(origin.member);
      this.writeState.set('ready');
      this.writeMessage.set('Vínculo pendente, sem acesso. Revise os dados antes de confirmar a ativação.');
    } catch (error) {
      if (generation === this.requestGeneration) {
        this.open.set(false);
        this.resetModal();
        this.editingError(error, member);
      }
    } finally {
      if (generation === this.requestGeneration) this.busy.set(false);
    }
  }
  async editMember(member: Membership) {
    if (this.loading() || this.pendingRecovery() || this.busy()) return;
    const ownMember =
      member.role === this.auth.context()?.role &&
      (member.email || this.person(member.personId)?.email) === this.ownEmail();
    if (!this.canManage(member) || (this.own && !ownMember) || member.state !== 'active') return;
    const generation = this.requestGeneration;
    this.loading.set(true);
    this.error.set('');
    try {
      const [origin, profiles] = await Promise.all([
        this.checkCurrentOrigin(member),
        firstValueFrom(this.api.profiles(member.role)),
      ]);
      if (generation !== this.requestGeneration) return;
      const found = profiles.find((p) => p.personId === member.personId);
      if (!found) {
        if (this.own && member.role === 'master' && ownMember) {
          this.resetModal();
          this.masterCompletion.set(true);
          this.patchDraft({ role: 'master' });
          this.patchDraft({ credentialMode: 'existing' });
          this.setOrigin(origin);
          this.captureDraft();
          this.open.set(true);
        } else
          this.error.set('Cadastro ou perfil não encontrado. Use a conclusão do vínculo pendente.');
        return;
      }
      const { data: profile } = await firstValueFrom(this.api.profile(member.role, found.id));
      if (generation !== this.requestGeneration) return;
      if (profile.personId !== member.personId || profile.role !== member.role)
        throw new Error('O perfil selecionado mudou. Atualize a lista.');
      this.resetModal();
      this.edit.openProfile(profile);
      this.editorMember = origin.member;
      this.editing.set(true);
      this.patchDraft({ email: origin.data.email });
      this.fillProfile(profile);
      this.editBaseline = this.normalizedDraft();
      this.captureDraft();
      this.open.set(true);
    } catch (e) {
      if (generation === this.requestGeneration) this.editingError(e, member);
    } finally {
      if (generation === this.requestGeneration) this.loading.set(false);
    }
  }
  async editSharedPerson(member: Membership, deferred: DeferredRegistration | null = null) {
    if (!this.canManage(member) || member.state === 'inactive' || this.busy() ||
      (this.pendingRecovery() && !deferred)) return;
    const generation = this.requestGeneration;
    this.busy.set(true);
    try {
      const origin = await this.checkCurrentOrigin(member);
      if (generation !== this.requestGeneration) return;
      if (origin.data.baseState === 'absent')
        throw new Error('Não há uma pessoa-base para manter. Conclua o cadastro.');
      this.resetModal();
      this.deferredRegistration = deferred;
      this.editorMember = origin.member;
      this.edit.openShared(origin.data);
      this.editing.set(true);
      this.editingShared.set(true);
      this.patchDraft({ role: member.role, credentialMode: 'existing' });
      this.patchDraft(draftFromRegistrationData(origin.data));
      this.editBaseline = this.normalizedDraft();
      this.captureDraft();
      this.open.set(true);
    } catch (error) {
      if (generation === this.requestGeneration) this.editingError(error, member);
    } finally {
      if (generation === this.requestGeneration) this.busy.set(false);
    }
  }
  maintainBeforeRegistration() {
    const origin = this.origin();
    if (!origin || origin.data.baseState === 'absent') return;
    void this.editSharedPerson(origin.member, {
      origin,
      draft: this.draft,
      completing: this.completing(),
      changing: this.changing(),
      previous: this.previousMembership,
      target: this.roleTarget,
    });
  }
  canReviewRegistration(): boolean {
    return !!this.deferredRegistration && ['success', 'observed'].includes(this.edit.state());
  }
  async reviewAfterMaintenance() {
    const deferred = this.deferredRegistration;
    if (!deferred || !this.canReviewRegistration() || this.busy()) return;
    const generation = this.requestGeneration;
    this.busy.set(true);
    try {
      const origin = await this.readOrigin(deferred.origin.member);
      if (generation !== this.requestGeneration) return;
      if (origin.member.state === 'inactive')
        throw new Error('O vínculo foi inativado. A retomada não está disponível.');
      this.resetModal();
      this.completing.set(deferred.completing ? origin.member : null);
      this.changing.set(deferred.changing ? origin.member : null);
      this.previousMembership = deferred.previous ? origin.member : null;
      this.roleTarget = deferred.target;
      this.draft = deferred.draft;
      this.setOrigin(origin);
      this.captureDraft();
      this.step.set(this.steps().indexOf('Dados pessoais'));
      this.writeMessage.set('Dados compartilhados atualizados. Revise a base antes de salvar.');
      this.open.set(true);
    } catch (error) {
      if (generation === this.requestGeneration) this.editingError(error, deferred.origin.member);
    } finally {
      if (generation === this.requestGeneration) this.busy.set(false);
    }
  }
  private fillProfile(p: Profile) {
    this.patchDraft({
      role: p.role,
      graduation: p.graduation ?? '',
      academicTitle: p.academicTitle ?? '',
      salaryAmount: p.salary?.amount ?? 0,
      currency: p.salary?.currency ?? 'BRL',
      paymentYear: p.paymentYear ?? 0,
      cnpj: p.cnpj ?? '',
    });
  }
  editorTitle(): string {
    return this.masterCompletion()
      ? 'Completar meu perfil'
      : this.editing()
        ? this.editingShared() ? 'Manter dados compartilhados' : 'Editar perfil'
        : this.completing() ? 'Concluir cadastro'
          : this.changing() ? 'Adicionar papel' : 'Adicionar pessoa';
  }
  editorContext(): string {
    return [this.auth.context()?.organizationId, labels[this.draft.role], this.draft.email]
      .filter(Boolean)
      .join(' · ');
  }
  personInput(): PersonInput {
    return personFromDraft(this.draft);
  }
  profileInput(): ProfileInput {
    return profileFromDraft(this.draft);
  }
  reviewEntries(): Array<{ label: string; value: string }> {
    if (this.editingShared() && this.edit.personSource)
      return [{
        label: 'Dados compartilhados alterados',
        value: this.describe(registrationPersonDiff(this.edit.personSource, {
          ...this.personInput(),
          email: this.draft.email,
        })),
      }];
    if (this.editing() && this.edit.profile)
      return [{
        label: 'Dados específicos alterados',
        value: this.describe(profileDiff(this.edit.profile, this.profileInput())),
      }];
    const result = [
      { label: 'Papel', value: labels[this.draft.role] },
      {
        label: 'Modalidade',
        value: this.draft.mode === 'partial' ? 'Cadastro parcial' : 'Cadastro completo',
      },
      { label: 'Credencial', value: this.draft.credentialMode === 'new' ? 'Nova' : 'Existente' },
      { label: 'E-mail', value: this.draft.email },
    ];
    result.push(
        {
          label: 'Dados pessoais',
          value: [
            this.draft.firstName,
            this.draft.middleName,
            this.draft.lastName,
            this.draft.birthday,
          ]
            .filter(Boolean)
            .join(' · '),
        },
        { label: 'Endereço', value: Object.values(this.personInput().address).join(' · ') },
        { label: 'Origem', value: this.originLabel() },
      );
    if (this.draft.mode === 'complete' && !this.masterCompletion())
      result.push({ label: 'Perfil', value: this.describe(this.profileInput()) });
    return result;
  }
  originLabel(): string {
    switch (this.origin()?.data.baseState) {
      case 'complete': return 'Base completa do vínculo selecionado';
      case 'incomplete': return 'Base incompleta do vínculo selecionado';
      case 'absent': return 'Vínculo com identidade reservada e sem pessoa-base';
      default: return 'Dados informados neste cadastro';
    }
  }
  private describe(data: object): string {
    return (
      Object.entries(data)
        .map(
          ([key, value]) =>
            (
              ({
                name: 'Nome',
                address: 'Endereço',
                birthday: 'Nascimento',
                email: 'E-mail',
                graduation: 'Graduação',
                academicTitle: 'Título acadêmico',
                salary: 'Salário',
                paymentYear: 'Valor anual',
                cnpj: 'CNPJ',
              }) as Record<string, string>
            )[key] +
            ': ' +
            (value && typeof value === 'object' ? Object.values(value).join(' · ') : String(value)),
        )
        .join('; ') || 'Nenhuma alteração; nenhum pedido será enviado.'
    );
  }
  async nextStep(form: HTMLFormElement) {
    if (this.locked() || !form.reportValidity()) return;
    const generation = this.requestGeneration;
    if (this.steps()[this.step()] === 'Credencial' && !this.changing() && !this.completing()) {
      if (!this.form.controls.credentialMode.valid || !this.form.controls.email.valid ||
        !this.form.controls.initialPassword.valid && this.form.controls.initialPassword.enabled)
        return;
      const email = this.draft.email.trim().toLowerCase();
      if (this.origin()?.data.email !== email) this.clearImportedBase();
      const member = this.draft.credentialMode === 'existing'
        ? this.memberships().find((item) =>
          item.email.trim().toLowerCase() === email && item.state !== 'inactive',
        )
        : undefined;
      if (member && !this.origin()) {
        this.busy.set(true);
        this.error.set('');
        try {
          if (!this.canManage(member)) throw new Error('Cadastro master protegido.');
          const loaded = await this.checkCurrentOrigin(member);
          if (generation !== this.requestGeneration) return;
          this.setOrigin(loaded);
        } catch (error) {
          if (generation === this.requestGeneration) this.editingError(error, member);
          return;
        } finally {
          if (generation === this.requestGeneration) this.busy.set(false);
        }
      }
    }
    if (generation === this.requestGeneration)
      this.step.update((n) => Math.min(n + 1, this.steps().length - 1));
  }
  previous() {
    if (!this.locked()) this.step.update((n) => Math.max(0, n - 1));
  }
  roleOrModeChanged() {
    this.step.set(0);
  }
  credentialChanged() {
    if (this.draft.credentialMode !== 'new') this.patchDraft({ initialPassword: '' });
    if (this.draft.credentialMode !== 'existing') this.clearImportedBase();
  }
  private clearImportedBase(): void {
    const origin = this.origin();
    if (!origin) return;
    const fields = draftFromRegistrationData(origin.data);
    this.origin.set(null);
    const empty = blank();
    this.patchDraft(Object.fromEntries(
      (Object.keys(fields) as (keyof Draft)[])
        .filter((key) => key !== 'email' && fields[key] !== undefined)
        .map((key) => [key, empty[key]]),
    ));
  }
  async submit() {
    if (this.busy() || this.locked()) return;
    const generation = this.requestGeneration;
    this.error.set('');
    if ((!this.manager() && !this.masterCompletion()) || this.form.invalid) {
      this.form.markAllAsTouched();
      this.error.set('Revise os campos obrigatórios antes de salvar.');
      return;
    }
    if (this.editing()) {
      const member = this.editorMember;
      if (!member || !this.canManage(member) || member.state === 'inactive') return;
      if (!(await this.revalidateBeforeWrite(member, generation,
        this.edit.personSource ?? undefined))) return;
      await this.runEdit(() => this.edit.save(
        { ...this.personInput(), email: this.draft.email }, this.profileInput(),
      ));
      return;
    }
    if (this.masterCompletion()) {
      if (!this.own || this.auth.context()?.role !== 'master') return;
      const origin = this.origin();
      if (origin && !(await this.revalidateBeforeWrite(origin.member, generation, origin.data))) return;
      await this.sendWrite({
        kind: 'master',
        input: { ...this.personInput(), email: this.ownEmail(), creationMode: 'full' },
      });
      return;
    }
    if (this.draft.role === 'master') return;
    const completion = this.completing();
    if (completion) {
      if (!this.manager() || completion.role === 'master') return;
      this.patchDraft({ role: completion.role });
      this.patchDraft({ mode: 'complete' });
      this.patchDraft({ credentialMode: 'existing' });
      this.patchDraft({ initialPassword: '' });
      this.patchDraft({ email: completion.email || this.draft.email });
      if (completion.state !== 'pending') return;
    }
    const previous = this.previousMembership;
    if (previous) {
      if (!this.manager() || previous.role === 'master' || !previous.email) return;
      if (!this.roleTarget) return;
      this.patchDraft({ role: this.roleTarget.role, email: previous.email });
      this.patchDraft({ credentialMode: 'existing' });
      this.patchDraft({ initialPassword: '' });
    }
    const draft = this.draft;
    if (draft.role === 'master' || !draft.credentialMode) return;
    const origin = this.origin();
    if (origin && (draft.credentialMode !== 'existing' ||
      draft.email.trim().toLowerCase() !== origin.data.email ||
      !(await this.revalidateBeforeWrite(origin.member, generation, origin.data)))) return;
    if (this.roleTarget && !(await this.revalidateRoleTarget(generation))) return;
    const input = registrationFromDraft({ ...draft, role: draft.role });
    await this.sendWrite({ kind: 'registration', input, key: crypto.randomUUID() });
  }
  private async readRoleTarget(
    personId: string, role: Exclude<Role, 'master'>,
  ): Promise<RoleTarget> {
    const { memberships, profiles } = await firstValueFrom(forkJoin({
      memberships: this.api.memberships(),
      profiles: this.api.profiles(role),
    }));
    const member = memberships.find((item) => item.personId === personId && item.role === role);
    const profile = profiles.find((item) => item.personId === personId && item.role === role);
    return {
      role,
      membership: member ? { id: member.id, version: member.version, state: member.state } : null,
      profile: profile ? { id: profile.id, version: profile.version } : null,
    };
  }
  private async assertRoleTarget(): Promise<void> {
    const expected = this.roleTarget;
    const source = this.previousMembership;
    if (!expected || !source) throw new Error('Papel de destino indisponível para revisão.');
    const current = await this.readRoleTarget(source.personId, expected.role);
    if (JSON.stringify(current) !== JSON.stringify(expected))
      throw new RoleTargetChanged();
  }
  private async revalidateRoleTarget(generation: number): Promise<boolean> {
    const source = this.previousMembership;
    if (!source) return false;
    this.busy.set(true);
    try {
      await this.assertRoleTarget();
      return generation === this.requestGeneration && this.canManage(source);
    } catch (error) {
      if (generation === this.requestGeneration) this.editingError(error, source);
      return false;
    } finally {
      if (generation === this.requestGeneration) this.busy.set(false);
    }
  }
  private async revalidateBeforeWrite(member: Membership, generation: number,
    source?: PersonRegistrationData): Promise<boolean> {
    this.busy.set(true);
    try {
      await this.checkCurrentOrigin(member, source);
      return generation === this.requestGeneration && this.canManage(member);
    } catch (error) {
      if (generation === this.requestGeneration) this.editingError(error, member);
      return false;
    } finally {
      if (generation === this.requestGeneration) this.busy.set(false);
    }
  }
  private async sendWrite(operation: PendingWrite) {
    const generation = this.requestGeneration;
    this.pendingWrite = operation;
    this.writeState.set('saving');
    this.writeMessage.set('Enviando alteração…');
    this.busy.set(true);
    this.error.set('');
    try {
      let observedState = '';
      if (operation.kind === 'registration') {
        const result = await firstValueFrom(this.api.register(operation.input, operation.key));
        if (
          !result?.data?.membershipId ||
          !result.data.personId ||
          result.data.role !== operation.input.role ||
          (!!(this.previousMembership || this.completing()) &&
            result.data.personId !== (this.previousMembership || this.completing())?.personId) ||
          result.data.state !== (operation.input.mode === 'partial' ? 'pending' : 'active') ||
          !Number.isInteger(result.meta?.version)
        )
          throw new Error('Resposta sem confirmação válida.');
        observedState = result.data.state;
      } else if (operation.kind === 'master') {
        const result = await firstValueFrom(this.api.completeMaster(operation.input));
        if (!result?.id) throw new Error('Resposta sem confirmação válida.');
      } else {
        const result = await firstValueFrom(
          this.api.membership(
            operation.member.id,
            operation.state,
            operation.reason,
            operation.member.version,
          ),
        );
        if (
          !result?.data ||
          result.data.id !== operation.member.id ||
          result.data.personId !== operation.member.personId ||
          result.data.role !== operation.member.role ||
          result.data.state !== operation.state ||
          result.data.version !== result.meta?.version
        )
          throw new Error('Resposta sem confirmação válida.');
        if (generation !== this.requestGeneration) return;
      }
      if (generation !== this.requestGeneration) return;
      await this.confirmWrite(operation, observedState);
    } catch (error) {
      if (generation !== this.requestGeneration) return;
      const status = errorStatus(error);
      const code = errorCode(error);
      if (code === 'REGISTRATION_ALREADY_ACTIVE') {
        this.pendingWrite = null;
        this.writeState.set('observed');
        this.writeMessage.set('Já existe um vínculo ativo. Feche e consulte o cadastro existente.');
        this.error.set(errorMessage(error));
        return;
      }
      if (code === 'SHARED_PERSON_DATA_MISMATCH' && this.origin()) {
        this.pendingWrite = null;
        this.writeState.set('ready');
        this.writeMessage.set('A pessoa-base mudou. Use a manutenção separada e revise antes de salvar.');
        this.error.set(errorMessage(error));
        return;
      }
      const member = operation.kind === 'membership' ? operation.member : this.origin()?.member;
      if (isAccessLoss(error) && member) {
        this.editingError(error, member);
        return;
      }
      if (uncertainResult(status) || status === 409) {
        this.writeState.set(status === 409 ? 'conflict' : 'unknown');
        this.writeMessage.set(
          status === 409
            ? 'Conflito. Consulte o cadastro antes de repetir.'
            : 'Resultado desconhecido. Confira antes de repetir.',
        );
      } else {
        this.pendingWrite = null;
        this.writeState.set('ready');
        this.writeMessage.set('Pedido recusado. Corrija os dados antes de tentar novamente.');
      }
      this.error.set(errorMessage(error));
    } finally {
      if (generation === this.requestGeneration) this.busy.set(false);
    }
  }
  private async confirmWrite(operation: PendingWrite, observedState = '') {
    const generation = this.requestGeneration;
    this.pendingWrite = null;
    this.patchDraft({ initialPassword: '' });
    this.captureDraft();
    this.writeState.set('success');
    const message =
      operation.kind === 'master'
        ? 'Meu perfil concluído. Identidade e vínculo master preservados.'
        : operation.kind === 'membership'
          ? operation.state === 'pending'
            ? 'Vínculo reativado como pendente, sem acesso. A ativação exige concluir o cadastro.'
            : 'Vínculo inativado. Histórico preservado.'
          : (observedState || (operation.input.mode === 'partial' ? 'pending' : 'active')) ===
              'pending'
            ? 'Cadastro parcial concluído. Vínculo pendente, sem acesso.'
            : 'Cadastro concluído. Vínculo ativo.';
    this.writeMessage.set(message);
    this.notice.set(message);
    await this.load();
    if (generation === this.requestGeneration && operation.kind === 'membership')
      this.closeFinishedAction();
  }
  private closeFinishedAction(): void {
    this.action.set(null);
    const heading = this.peopleHeading()?.nativeElement;
    if (!heading) return;
    afterNextRender(() => {
      const doc = heading.ownerDocument;
      if (heading.isConnected && !this.open() && !this.action() && doc.activeElement === doc.body)
        heading.focus();
    }, { injector: this.injector });
  }
  async checkWrite() {
    const operation = this.pendingWrite;
    if (!operation || this.busy()) return;
    const generation = this.requestGeneration;
    this.busy.set(true);
    this.writeState.set('checking');
    this.error.set('');
    try {
      if (operation.kind === 'registration') {
        const matching = await this.inspectPendingRegistration(operation);
        if (generation !== this.requestGeneration) return;
        if (this.roleTarget) {
          if (matching) {
            this.pendingWrite = null;
            this.closedDraft = null;
            this.writeState.set('observed');
            const message = 'O estado atual coincide. O pedido anterior não foi confirmado nem repetido.';
            this.writeMessage.set(message);
            if (!this.open()) this.notice.set(message);
            await this.load();
            return;
          }
          await this.assertRoleTarget();
          if (generation !== this.requestGeneration) return;
        }
        this.writeState.set('verified');
        this.writeMessage.set(matching
          ? 'O estado atual coincide com o cadastro. Consulte o resultado pela chave original.'
          : 'Ainda não há resultado confirmado. Retome somente o mesmo pedido, com a chave original.');
        return;
      }
      const member = operation.kind === 'membership' ? operation.member : this.origin()?.member;
      if (!member) throw new Error('Vínculo original indisponível para conferência.');
      const current = await this.readOrigin(member);
      if (generation !== this.requestGeneration) return;
      if (operation.kind === 'membership' && current.member.state !== operation.state) {
        if (current.member.state !== member.state || current.member.version !== member.version)
          throw new Error('O vínculo mudou. Reabra a lista para uma nova revisão.');
        this.writeState.set('verified');
        this.writeMessage.set('A mudança não foi observada. Revise antes de retomar.');
        return;
      }
      if (operation.kind === 'master') {
        const profiles = await firstValueFrom(this.api.profiles('master'));
        if (generation !== this.requestGeneration) return;
        if (current.data.baseState !== 'complete' ||
          !profiles.some((profile) => profile.personId === current.member.personId))
          throw new Error('Não foi possível comprovar o estado desejado. Revise o vínculo.');
      }
      this.pendingWrite = null;
      this.closedDraft = null;
      this.writeState.set('observed');
      const observed = 'O estado atual foi consultado. O resultado do pedido anterior não foi confirmado.';
      this.writeMessage.set(observed);
      await this.load();
      if (generation === this.requestGeneration && operation.kind === 'membership')
        this.closeFinishedAction();
      if (generation === this.requestGeneration && !this.open()) this.error.set(observed);
    } catch (error) {
      if (generation !== this.requestGeneration || this.resolvePendingError(error, operation)) return;
      this.writeState.set('unknown');
      this.writeMessage.set('Conferência pendente. Nenhuma escrita foi repetida.');
      this.error.set(errorMessage(error));
    } finally {
      if (generation === this.requestGeneration) this.busy.set(false);
    }
  }
  private resolvePendingError(error: unknown, operation: PendingWrite): boolean {
    const member = operation.kind === 'membership' ? operation.member : this.origin()?.member;
    if (member && isAccessLoss(error)) {
      this.editingError(error, member);
      return true;
    }
    if (!(error instanceof RoleTargetChanged)) return false;
    this.clearEditor();
    this.error.set('O vínculo ou perfil de destino mudou. O pedido anterior não foi confirmado nem repetido. Abra o cadastro atual para revisar.');
    return true;
  }
  private async inspectPendingRegistration(operation: Extract<PendingWrite, { kind: 'registration' }>) {
    const target = this.roleTarget;
    try {
      return await this.inspectRegistration(operation);
    } catch (error) {
      if (target && target === this.roleTarget && !isAccessLoss(error)) await this.assertRoleTarget();
      throw error;
    }
  }
  private async inspectRegistration(operation: Extract<PendingWrite, { kind: 'registration' }>) {
    const previous = this.origin();
    const members = await firstValueFrom(this.api.memberships());
    const target = members.find((item) =>
      item.role === operation.input.role &&
      item.email.trim().toLowerCase() === operation.input.credential.email,
    );
    if (previous && previous.member.id !== target?.id) {
      const source = await this.checkCurrentOrigin(previous.member, previous.data);
      if (source.member.state === 'inactive')
        throw new Error('O vínculo de origem não está elegível para retomada.');
    }
    if (!target) return false;
    if ((previous && target.personId !== previous.member.personId) || target.state === 'inactive')
      throw new Error('O vínculo encontrado diverge do alvo autorizado. Revise antes de continuar.');
    const current = await this.checkCurrentOrigin(target);
    const wantedState = operation.input.mode === 'partial' ? 'pending' : 'active';
    if (target.state !== wantedState) {
      if (target.state === 'active')
        throw new Error('Já existe um vínculo ativo. Nenhum pedido foi repetido.');
      if (previous?.member.id === target.id &&
        (current.member.version !== previous.member.version ||
          current.data.personVersion !== previous.data.personVersion))
        throw new Error('A base mudou. Reabra o cadastro para revisar.');
      return false;
    }
    if (current.data.baseState !== 'complete' ||
      Object.keys(registrationPersonDiff(current.data, operation.input.person)).length)
      throw new Error('A base consultada difere do pedido. Revise os dados atuais.');
    if (operation.input.mode === 'complete') {
      const profiles = await firstValueFrom(this.api.profiles(target.role));
      const profile = profiles.find((item) => item.personId === target.personId);
      if (!profile || Object.keys(profileDiff(profile, operation.input.profile)).length)
        throw new Error('O perfil atual difere do pedido. Revise os dados atuais.');
    }
    return true;
  }
  async retryWrite() {
    const operation = this.pendingWrite;
    if (this.writeState() !== 'verified' || !operation || this.busy()) return;
    const generation = this.requestGeneration;
    this.busy.set(true);
    try {
      if (operation.kind === 'registration') {
        await this.inspectPendingRegistration(operation);
        if (this.roleTarget) await this.assertRoleTarget();
      } else if (operation.kind === 'membership') await this.checkCurrentOrigin(operation.member);
      else return;
      if (generation === this.requestGeneration) await this.sendWrite(operation);
    } catch (error) {
      if (generation === this.requestGeneration && !this.resolvePendingError(error, operation)) {
        this.writeState.set('unknown');
        this.writeMessage.set('A revisão encontrou uma mudança. Nenhum pedido foi repetido.');
        this.error.set(errorMessage(error));
      }
    } finally {
      if (generation === this.requestGeneration) this.busy.set(false);
    }
  }
  async recover() {
    if (!this.pendingRecovery() || this.busy()) return;
    const operation = this.pendingWrite;
    if (operation?.kind === 'membership') {
      await this.checkWrite();
      if (operation !== this.pendingWrite || this.writeState() !== 'verified') return;
      this.actionKind.set(operation.state === 'inactive' ? 'inactive' : 'reactivate');
      this.reason = operation.reason;
      this.actionDraft.captureBaseline({ reason: '' });
      this.action.set(operation.member);
      return;
    }
    if (operation?.kind === 'registration' && this.roleTarget) {
      await this.checkWrite();
      if (operation !== this.pendingWrite || this.writeState() !== 'verified') return;
    }
    if (this.editorMember) {
      const member = this.editorMember;
      const generation = this.requestGeneration;
      this.busy.set(true);
      try {
        if (!(await this.validateEditorMembership(member, generation))) return;
        if (this.closedDraft) this.draft = structuredClone(this.closedDraft);
        await this.runEdit(() => this.edit.check());
        if (generation === this.requestGeneration && this.editorMember) this.open.set(true);
      } catch (error) {
        if (generation === this.requestGeneration) this.editingError(error, member);
      } finally {
        if (generation === this.requestGeneration) this.busy.set(false);
      }
      return;
    }
    const source = this.origin();
    if (source && !(await this.revalidateBeforeWrite(source.member, this.requestGeneration, source.data))) {
      if (this.pendingWrite) await this.checkWrite();
      return;
    }
    if (this.closedDraft) this.draft = structuredClone(this.closedDraft);
    this.open.set(true);
  }
  hasPendingWrite(): boolean {
    return this.pendingWrite !== null;
  }
  private setPasswordBusy(busy: boolean): void {
    this.passwordBusy.set(busy);
    if (busy) this.passwordFields.disable({ emitEvent: false });
    else this.passwordFields.enable({ emitEvent: false });
  }
  async changeOwnPassword(form: HTMLFormElement) {
    if (!this.own || this.passwordBusy() || !form.reportValidity()) return;
    if (this.password !== this.passwordConfirmation) {
      this.passwordError.set('A confirmação da nova senha não coincide.');
      return;
    }
    const generation = this.requestGeneration;
    this.setPasswordBusy(true);
    this.passwordError.set('');
    try {
      await firstValueFrom(
        this.api.changePassword(this.passwordFields.controls.current.value, this.password),
      );
      if (generation !== this.requestGeneration) return;
      this.auth.expire('Senha alterada. Entre novamente com a nova senha.');
    } catch (error) {
      if (generation !== this.requestGeneration) return;
      this.passwordFields.reset();
      if (uncertainResult(errorStatus(error))) {
        this.passwordError.set(
          'Resultado desconhecido. Entre novamente com a nova senha para conferir antes de alterar outra vez.',
        );
        this.auth.expire(
          'Resultado da alteração de senha desconhecido. Entre com a nova senha para conferir antes de alterar outra vez.',
        );
      } else this.passwordError.set(errorMessage(error));
    } finally {
      if (generation === this.requestGeneration) this.setPasswordBusy(false);
    }
  }
  private async runEdit(run: () => Promise<void>) {
    const generation = this.requestGeneration;
    const member = this.editorMember;
    try {
      await run();
      if (generation !== this.requestGeneration) return;
      const state = this.edit.state();
      if (state === 'success' || state === 'observed') {
        if (state === 'observed') {
          this.applyEditBase();
          this.closedDraft = null;
        }
        this.editBaseline = this.normalizedDraft();
        this.captureDraft();
        await this.load();
      }
    } catch (error) {
      if (generation === this.requestGeneration && member) this.editingError(error, member);
    }
  }
  private async validateEditorMembership(member: Membership, generation: number): Promise<boolean> {
    const { data, meta } = await firstValueFrom(this.api.membershipRecord(member.id));
    if (generation !== this.requestGeneration) return false;
    if (data.id === member.id && data.personId === member.personId && data.role === member.role &&
      data.state === member.state && data.state !== 'inactive' &&
      data.version === member.version && meta.version === data.version && this.canManage(data)) return true;
    this.clearEditor();
    this.error.set('O vínculo mudou. Consulte o cadastro atual para revisar.');
    return false;
  }
  private async continueEdit(run: () => Promise<void>) {
    const member = this.editorMember;
    if (!member || this.busy()) return;
    const generation = this.requestGeneration;
    this.busy.set(true);
    try {
      if (await this.validateEditorMembership(member, generation)) await this.runEdit(run);
    } catch (error) {
      if (generation === this.requestGeneration) this.editingError(error, member);
    } finally {
      if (generation === this.requestGeneration) this.busy.set(false);
    }
  }
  async check() {
    await this.continueEdit(() => this.edit.check());
  }
  async retry() {
    await this.continueEdit(() => this.edit.retry());
  }
  private applyEditBase(): void {
    if (this.edit.personSource) {
      this.draft = {
        ...blank(), role: this.draft.role, credentialMode: 'existing',
        ...Object.fromEntries(Object.entries(draftFromRegistrationData(this.edit.personSource))
          .filter(([, value]) => value !== undefined)),
      };
    } else if (this.edit.profile) this.fillProfile(this.edit.profile);
  }
  reviewConflict() {
    const baseline = this.editBaseline;
    if (!baseline || this.edit.state() !== 'conflict' || !this.edit.verified()) return;
    const current = this.normalizedDraft();
    const changes = Object.fromEntries(
      (Object.keys(current) as (keyof Draft)[])
        .filter((field) => current[field] !== baseline[field])
        .map((field) => [field, current[field]]),
    );
    this.applyEditBase();
    this.editBaseline = this.normalizedDraft();
    this.captureDraft();
    this.patchDraft(changes);
    this.edit.review();
    this.step.set(0);
  }
  close() {
    if (this.busy() && !this.pendingRecovery()) return;
    const finished = ['success', 'observed'].includes(this.writeState()) ||
      ['success', 'observed'].includes(this.edit.state());
    if (!finished && this.draftClose.hasChanges(this.normalizedDraft()) &&
      !window.confirm('Descartar alterações não salvas?')) return;
    if (
      this.pendingWrite ||
      ['saving', 'checking', 'unknown_result', 'partial_success', 'conflict'].includes(
        this.edit.state(),
      )
    ) {
      this.open.set(false);
      this.closedDraft = { ...this.draft, initialPassword: '' };
      this.draft = blank();
      return;
    }
    this.open.set(false);
    this.previousMembership = null;
    this.resetModal();
  }
  private normalizedDraft(): Draft {
    const draft = this.draft;
    return {
      ...draft,
      email: draft.email.trim().toLowerCase(),
      firstName: draft.firstName.trim(),
      middleName: draft.middleName.trim(),
      lastName: draft.lastName.trim(),
      street: draft.street.trim(),
      avenue: draft.avenue.trim(),
      city: draft.city.trim(),
      zip: draft.zip.trim(),
      addressState: draft.addressState.trim(),
      graduation: draft.graduation.trim(),
      academicTitle: draft.academicTitle.trim(),
    };
  }
  private captureDraft(): void {
    this.draftClose.captureBaseline(this.normalizedDraft());
  }
  requestAction(member: Membership, kind: MembershipAction) {
    if (!this.canManage(member) || member.role === 'master' || this.pendingRecovery() ||
      ((kind === 'reactivate') !== (member.state === 'inactive'))) return;
    this.resetModal();
    this.reason = '';
    this.newRole = this.commonRoles.find((role) => role !== member.role) ?? 'student';
    this.actionKind.set(kind);
    this.actionDraft.captureBaseline(this.actionDraftValue());
    this.action.set(member);
    this.error.set('');
  }
  private actionDraftValue() {
    return this.actionKind() === 'change' ? { role: this.newRole } : { reason: this.reason.trim() };
  }
  closeAction() {
    if (this.busy() && !this.pendingWrite) return;
    if (this.actionDraft.hasChanges(this.actionDraftValue()) &&
      !window.confirm('Descartar alterações não salvas?')) return;
    this.action.set(null);
    this.actionFields.reset();
    this.actionDraft.clear();
  }
  async performAction() {
    const member = this.action();
    const kind = this.actionKind();
    const reason = this.reason.trim();
    const role = this.newRole;
    if (
      !member ||
      this.busy() ||
      (kind !== 'change' && !reason) ||
      this.writeState() !== 'ready' ||
      this.pendingRecovery()
    )
      return;
    if (!this.canManage(member)) return;
    const generation = this.requestGeneration;
    this.busy.set(true);
    let origin: Origin;
    let target: RoleTarget | null = null;
    try {
      origin = await this.checkCurrentOrigin(member);
      if (kind === 'change') {
        if (role === member.role) throw new Error('Selecione outro papel.');
        target = await this.readRoleTarget(member.personId, role);
        if (target.membership && target.membership.state !== 'pending')
          throw new Error('O papel de destino já está ativo ou requer reativação pela lista.');
      }
      if (generation !== this.requestGeneration || this.action() !== member ||
        !this.canManage(member)) return;
    } catch (error) {
      if (generation === this.requestGeneration) this.editingError(error, member);
      return;
    } finally {
      if (generation === this.requestGeneration) this.busy.set(false);
    }
    if (kind === 'change') {
      this.action.set(null);
      this.create();
      this.previousMembership = origin.member;
      this.roleTarget = target;
      this.changing.set(origin.member);
      this.patchDraft({ role, credentialMode: 'existing' });
      this.setOrigin(origin);
      this.captureDraft();
      return;
    }
    await this.sendWrite({
      kind: 'membership',
      member: origin.member,
      state: kind === 'reactivate' ? 'pending' : 'inactive',
      reason,
    });
  }
}
