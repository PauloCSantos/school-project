import {
  assistedRegistrationFromDraft,
  draftFromPreparation,
  preparationFromDraft,
  draftFromRegistrationData,
  personFromDraft,
  profileFromDraft,
  registrationFromDraft,
} from '../../data-access/mappers/people.mapper';
import { AssistedRegistrationApi } from '../../data-access/assisted-registration-api.service';
import type {
  AssistedRegistrationDetails,
  AssistedRegistrationInput,
  AssistedRegistrationIssuance,
  AssistedRegistrationListItem,
  AssistedRegistrationUpdate,
  RegistrationPreparation,
} from '../../data-access/dto/assisted-registration.dto';
import {
  Component, DestroyRef, ElementRef, Injector, OnInit, afterNextRender, computed, inject, signal,
  viewChild, runInInjectionContext,
  ChangeDetectionStrategy,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { ActivatedRoute } from '@angular/router';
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
import { DiscardConfirmationComponent } from '../../../../shared/ui/record-modal/discard-confirmation.component';
import { DraftCloseState } from '../../../../shared/ui/record-modal/draft-close.state';
import {
  RecordActionsComponent,
  RecordAction,
} from '../../../../shared/ui/record-actions/record-actions.component';
import { RecordListComponent } from '../../../../shared/ui/record-list/record-list.component';
import { StateBannerComponent } from '../../../../shared/ui/state-banner/state-banner.component';
import { RegistrationStepsComponent } from './registration-steps.component';
import { Role } from '../../../../domain/users/role.type';
import {
  PeopleApi,
  Person,
  Profile,
  Membership,
  PersonInput,
  PersonRegistrationData,
  Envelope,
  Registration,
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
  UnavailableEditTarget,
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
  | { kind: 'registration'; input: RegistrationInput; key: string; source: Membership; receipt?: Registration }
  | { kind: 'master'; input: PersonInput & { email: string; creationMode: 'full' } }
  | { kind: 'membership'; member: Membership; state: 'pending' | 'inactive'; reason: string; refused?: boolean };
type DetachedWrite = {
  operation: PendingWrite;
  sent: Draft | null;
  state: 'saving' | 'unknown' | 'success' | 'refused';
  message: string;
};
type DetachedEdit = {
  member: Membership;
  edit: PeopleEditFacade;
  shared: boolean;
  sent: Draft | null;
  draft: Draft | null;
  baseline: Draft | null;
  step: number;
};
type MembershipAction = 'inactive' | 'change' | 'reactivate';
type AssistedOperation =
  | { kind: 'create'; input: AssistedRegistrationInput; key: string; editor: number }
  | { kind: 'reissue'; id: string; role: AssistedRegistrationInput['role']; key: string; editor: number };
type AssistedAction = 'inactivate' | 'reactivate' | 'reissue';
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
    MatButtonModule,
    NameFieldComponent,
    AddressFieldComponent,
    RecordModalComponent,
    DiscardConfirmationComponent,
    RecordActionsComponent,
    RecordListComponent,
    StateBannerComponent,
    RegistrationStepsComponent,
  ],
  providers: [PeopleEditFacade],
  templateUrl: './people.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './people.component.scss',
})
export class PeopleComponent implements OnInit {
  readonly api = inject(PeopleApi);
  private readonly assistedApi = inject(AssistedRegistrationApi);
  readonly auth = inject(AuthService);
  private readonly activeEdit = signal(inject(PeopleEditFacade));
  get edit(): PeopleEditFacade {
    return this.activeEdit();
  }
  private readonly route = inject(ActivatedRoute);
  private readonly injector = inject(Injector);
  private readonly peopleHeading = viewChild<ElementRef<HTMLElement>>('peopleHeading');
  readonly editorModal = viewChild<RecordModalComponent>('editorModal');
  readonly actionModal = viewChild<RecordModalComponent>('actionModal');
  private readonly ownDiscard = viewChild<DiscardConfirmationComponent>('ownDiscard');
  private readonly deliveryReference = viewChild<ElementRef<HTMLInputElement>>('deliveryReference');
  private readonly reissueButton = viewChild('reissueButton', { read: ElementRef<HTMLButtonElement> });
  private ownCloseOpener: HTMLElement | null = null;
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
  readonly assisted = signal(false);
  readonly assistedListOpen = signal(false);
  readonly preparations = signal<RegistrationPreparation[]>([]);
  readonly assistedProfiles = signal<AssistedRegistrationListItem[]>([]);
  readonly nextPreparation = signal<string | null>(null);
  readonly nextAssistedProfile = signal<string | null>(null);
  readonly loadingPreparations = signal(false);
  readonly loadingAssistedProfiles = signal(false);
  readonly preparationError = signal('');
  readonly assistedProfileError = signal('');
  readonly preparation = signal<RegistrationPreparation | null>(null);
  readonly assistedDetails = signal<AssistedRegistrationDetails | null>(null);
  readonly issuance = signal<(AssistedRegistrationIssuance & { version: number }) | null>(null);
  readonly handoverReference = new FormControl('', { nonNullable: true });
  readonly assistedReason = new FormControl('', { nonNullable: true });
  readonly assistedAction = signal<AssistedAction | null>(null);
  private preparationListRequest = 0;
  private readonly pendingAssistedUpdates = new Set<string>();
  readonly assistedOperations = signal<AssistedOperation[]>([]);
  readonly assistedPublication = computed(() => {
    const details = this.assistedDetails();
    const preparation = this.preparation();
    const { role, email } = this.draft;
    return this.assistedOperations().find((operation) => operation.editor === this.editorRevision) ??
      this.assistedOperations().find((operation) => operation.kind === 'reissue'
        ? details?.data.state.id === operation.id
        : (!!preparation && operation.input.preparation?.id === preparation.id) ||
          (operation.input.role === role && operation.input.email === email.trim().toLowerCase())) ?? null;
  });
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
    'ready' | 'saving' | 'unknown' | 'checking' | 'conflict' | 'observed' | 'success'
  >('ready');
  readonly writeMessage = signal('');
  readonly assistedActionsBlocked = computed(() => this.busy() || !!this.assistedPublication() ||
    ['unknown', 'conflict'].includes(this.writeState()));
  readonly preparationReadRequired = computed(() =>
    this.assisted() && this.writeState() === 'unknown' &&
    !this.assistedDetails() && !this.assistedPublication());
  readonly masterCompletion = signal(false);
  readonly pendingRecovery = computed(
    () =>
      (!!this.writeMessage() &&
        ['saving', 'checking', 'unknown', 'conflict'].includes(this.writeState())) ||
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
  private editorRevision = 0;
  readonly detachedWrites = signal<DetachedWrite[]>([]);
  readonly detachedEdits = signal<DetachedEdit[]>([]);
  private closedEditorStep = 0;
  private closedDraft: Draft | null = null;
  private readonly submittedDraft = signal<Draft | null>(null);
  readonly editorDraftChanged = computed(() => {
    const current = this.normalizedDraft();
    const submitted = this.submittedDraft();
    return this.draftClose.hasChanges(current, !!submitted && this.draftDiffers(current, submitted));
  });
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
  private readonly actionFormValue = toSignal(this.actionFields.valueChanges, {
    initialValue: this.actionFields.value,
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
          (!this.own || this.ownsMembership(m)),
      )
      .filter((m) => {
        const p = this.person(m.personId);
        return [m.person.displayName, m.email || p?.email, this.labels[m.role], m.id, m.personId]
          .join(' ')
          .toLowerCase()
          .includes(this.search().toLowerCase());
      }),
  );
  readonly prevalidating = computed(() => this.busy() && !this.pendingRecovery());
  readonly actionDraftChanged = computed(() => this.actionDraft.hasChanges(this.actionDraftValue()));
  readonly locked = computed(
    () =>
      this.busy() ||
      this.writeState() !== 'ready' ||
      !['ready', 'success'].includes(this.edit.state()),
  );
  readonly steps = computed(() =>
    this.assisted()
      ? ['Papel', 'Credencial', 'Dados pessoais', 'Endereço', 'Perfil de ' + labels[this.draft.role], 'Revisão']
      : this.masterCompletion()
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
    this.form.valueChanges.pipe(takeUntilDestroyed(inject(DestroyRef))).subscribe(() => {
      updateForm();
      if (!this.open() || !this.editorDraftChanged()) return;
      if (this.writeState() === 'success') {
        this.writeState.set('ready');
        this.writeMessage.set('');
        this.notice.set('');
      }
      this.edit.beginDraft();
    });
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
      this.assistedListOpen.set(false);
      this.preparations.set([]);
      this.assistedProfiles.set([]);
      this.nextPreparation.set(null);
      this.nextAssistedProfile.set(null);
      this.loadingPreparations.set(false);
      this.loadingAssistedProfiles.set(false);
      this.preparationError.set('');
      this.assistedProfileError.set('');
      this.assistedOperations.set([]);
      this.pendingAssistedUpdates.clear();
      this.clearAssistedEditor();
      this.open.set(false);
      this.action.set(null);
      this.draft = blank();
      this.reason = '';
      this.pendingWrite = null;
      this.detachedWrites.set([]);
      for (const row of this.detachedEdits()) row.edit.dispose();
      this.detachedEdits.set([]);
      this.closedDraft = null;
      this.draftClose.clear();
      this.submittedDraft.set(null);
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
  private ownsMembership(member: Membership): boolean {
    const email = this.ownEmail();
    return !!email && member.role === this.auth.context()?.role &&
      (member.email || this.person(member.personId)?.email) === email;
  }
  memberState(member: Membership): string {
    if (member.state === 'active') return 'Ativo';
    if (member.state === 'pending') return 'Pendente';
    return 'Inativo';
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
    if (!this.canEditRoleProfile(member) || (this.own && !this.ownsMembership(member))) return [];
    const actions: ListingAction[] = [];
    const shared = this.canManage(member);
    if (shared && !this.own && member.role !== 'master' && member.state !== 'active')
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
    if (shared && member.state !== 'inactive')
      actions.push({ kind: 'shared', label: 'Manter dados compartilhados' });
    if (shared && !this.own && member.role !== 'master') {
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
      disabled: this.loading() || this.busy() || this.blocksMember(member, action.kind),
    }));
  }
  selectAction(member: Membership, action: string) {
    const selected = this.availableActions(member).find((item) => item.kind === action);
    if (selected) this.runAction(member, selected.kind);
  }
  runAction(member: Membership, kind: ListingAction['kind']) {
    if (
      this.loading() ||
      this.blocksMember(member, kind) ||
      this.busy() ||
      !this.availableActions(member).some((action) => action.kind === kind)
    )
      return;
    if (kind === 'complete') void this.completeMember(member);
    else if (kind === 'edit') void this.editMember(member);
    else if (kind === 'shared') void this.editSharedPerson(member);
    else this.requestAction(member, kind);
  }
  private canEditRoleProfile(member: Membership): boolean {
    return this.manager() && (this.auth.context()?.role === 'master' || member.role !== 'master');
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
    if (record.data.id !== member.id || record.data.personId !== member.personId ||
      record.data.role !== member.role || data.membershipId !== member.id ||
      data.personId !== member.personId || data.role !== member.role)
      throw new UnavailableEditTarget();
    if (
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
    this.resetModal(false);
    this.busy.set(false);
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
      if (generation === this.requestGeneration && loadVersion === this.loadVersion) {
        if (isAccessLoss(e)) {
          this.people.set([]);
          this.memberships.set([]);
        }
        this.error.set(errorMessage(e));
      }
    } finally {
      if (generation === this.requestGeneration && loadVersion === this.loadVersion)
        this.loading.set(false);
    }
  }
  create() {
    if (!this.manager() || this.busy() || (this.pendingRecovery() && (this.open() || !!this.action()))) return;
    this.previousMembership = null;
    this.resetModal();
    this.patchDraft({ credentialMode: 'existing' });
    this.captureDraft();
    this.open.set(true);
  }
  createAssisted(): void {
    if (!this.manager() || this.own || this.open() || this.action() || this.busy()) return;
    this.create();
    if (this.open()) this.assisted.set(true);
  }
  async openAssistedList(): Promise<void> {
    if (!this.manager() || this.own) return;
    this.assistedListOpen.set(true);
    await Promise.all([this.loadPreparations(), this.loadAssistedProfiles()]);
  }
  async loadPreparations(cursor?: string, refresh = false): Promise<void> {
    if (!this.manager() || this.own || (this.loadingPreparations() && !refresh)) return;
    const generation = this.requestGeneration;
    const editor = this.editorRevision;
    const request = ++this.preparationListRequest;
    const active = () => generation === this.requestGeneration && request === this.preparationListRequest;
    this.loadingPreparations.set(true);
    this.preparationError.set('');
    try {
      const page = await firstValueFrom(this.assistedApi.listPreparations(cursor));
      if (!active()) return;
      this.preparations.set(page.data);
      this.nextPreparation.set(page.page.next);
    } catch (error) {
      if (!active()) return;
      if (isAccessLoss(error)) {
        this.preparations.set([]);
        this.nextPreparation.set(null);
        if (editor === this.editorRevision && this.preparationReadRequired()) this.clearEditor();
      }
      this.preparationError.set(errorMessage(error));
    } finally {
      if (active()) this.loadingPreparations.set(false);
    }
  }
  async loadAssistedProfiles(cursor?: string): Promise<void> {
    if (!this.manager() || this.own || this.loadingAssistedProfiles()) return;
    const generation = this.requestGeneration;
    this.loadingAssistedProfiles.set(true);
    this.assistedProfileError.set('');
    try {
      const page = await firstValueFrom(this.assistedApi.listProfiles(cursor));
      if (generation !== this.requestGeneration) return;
      this.assistedProfiles.set(page.data.filter((profile) => profile.state.status !== 'activated'));
      this.nextAssistedProfile.set(page.meta.next);
    } catch (error) {
      if (generation !== this.requestGeneration) return;
      if (isAccessLoss(error)) {
        this.assistedProfiles.set([]);
        this.nextAssistedProfile.set(null);
      }
      this.assistedProfileError.set(errorMessage(error));
    } finally {
      if (generation === this.requestGeneration) this.loadingAssistedProfiles.set(false);
    }
  }
  async resumePreparation(id: string): Promise<void> {
    if (!this.manager() || this.own || this.busy() || this.open() || this.action()) return;
    const generation = this.requestGeneration;
    this.busy.set(true);
    this.preparationError.set('');
    try {
      const preparation = await firstValueFrom(this.assistedApi.getPreparation(id));
      if (generation !== this.requestGeneration || !this.manager()) return;
      if (preparation.id !== id || preparation.state !== 'draft' || !Number.isSafeInteger(preparation.version))
        throw new Error('A preparação selecionada não está disponível.');
      this.busy.set(false);
      this.createAssisted();
      if (!this.assisted()) return;
      this.patchDraft(draftFromPreparation(preparation.draft));
      this.preparation.set(preparation);
      this.captureDraft();
      this.editBaseline = this.normalizedDraft();
    } catch (error) {
      if (generation !== this.requestGeneration) return;
      if (isAccessLoss(error)) this.preparations.update((rows) => rows.filter((row) => row.id !== id));
      this.preparationError.set(errorMessage(error));
    } finally {
      if (generation === this.requestGeneration) this.busy.set(false);
    }
  }
  async savePreparation(): Promise<void> {
    const draft = this.normalizedDraft();
    if (!this.assisted() || !this.manager() || this.locked() || draft.role === 'master') return;
    const preparation = this.preparation();
    const input = preparationFromDraft({ ...draft, role: draft.role });
    const generation = this.requestGeneration;
    const editor = this.editorRevision;
    const active = () => generation === this.requestGeneration && editor === this.editorRevision;
    this.busy.set(true);
    this.error.set('');
    try {
      const saved = await firstValueFrom(preparation
        ? this.assistedApi.updatePreparation(preparation, input)
        : this.assistedApi.createPreparation(input, crypto.randomUUID()));
      if (!active()) return;
      if (!saved.id || saved.state !== 'draft' || !Number.isSafeInteger(saved.version) ||
        (preparation && (saved.id !== preparation.id || saved.version <= preparation.version)))
        throw new Error('O servidor não confirmou o rascunho.');
      this.preparation.set(saved);
      this.draftClose.captureBaseline(draft);
      this.editBaseline = draft;
      this.writeMessage.set('Rascunho salvo.');
      if (this.assistedListOpen()) await this.loadPreparations();
    } catch (error) {
      if (!active()) return;
      if (uncertainResult(errorStatus(error))) {
        this.writeState.set('unknown');
        if (preparation) {
          this.submittedDraft.set(draft);
          this.draftClose.markBaselinePending();
          this.writeMessage.set('O salvamento permanece inconclusivo. Consulte o rascunho atual antes de salvar novamente.');
        } else {
          this.writeMessage.set('O salvamento permanece inconclusivo. Consulte a lista para retomar um rascunho disponível.');
          this.assistedListOpen.set(true);
          await this.loadPreparations(undefined, true);
        }
      } else {
        if (isAccessLoss(error)) this.clearEditor();
        this.error.set(errorMessage(error));
      }
    } finally {
      if (active()) this.busy.set(false);
    }
  }
  private async reloadPreparation(preparation: RegistrationPreparation): Promise<void> {
    const generation = this.requestGeneration;
    const editor = this.editorRevision;
    const active = () => generation === this.requestGeneration && editor === this.editorRevision;
    this.busy.set(true);
    this.error.set('');
    try {
      const current = await firstValueFrom(this.assistedApi.getPreparation(preparation.id));
      if (!active()) return;
      if (current.id !== preparation.id || current.state !== 'draft' || !Number.isSafeInteger(current.version))
        throw new Error('O servidor não confirmou o rascunho atual.');
      const draft = this.normalizedDraft();
      const changes = this.editBaseline ? this.draftChanges(this.editBaseline, draft) : {};
      this.draft = { ...blank(), ...draftFromPreparation(current.draft) };
      this.editBaseline = this.normalizedDraft();
      this.captureDraft();
      this.patchDraft(changes);
      this.submittedDraft.set(null);
      this.preparation.set(current);
      this.writeState.set('ready');
      this.writeMessage.set('Rascunho atual consultado. O salvamento anterior permanece inconclusivo.');
    } catch (error) {
      if (!active()) return;
      if (isAccessLoss(error)) {
        this.preparations.update((rows) => rows.filter((row) => row.id !== preparation.id));
        this.clearEditor();
      }
      this.error.set(errorMessage(error));
    } finally {
      if (active()) this.busy.set(false);
    }
  }
  private clearAssistedEditor(): void {
    this.assisted.set(false);
    this.assistedDetails.set(null);
    this.preparation.set(null);
    this.assistedAction.set(null);
    this.assistedReason.reset();
    this.closeIssuance();
  }
  closeIssuance(restoreFocus = false): void {
    this.issuance.set(null);
    this.handoverReference.reset();
    if (restoreFocus && this.editorModal()) afterNextRender(() => {
      if (this.open() && this.assisted()) this.reissueButton()?.nativeElement.focus();
    }, { injector: this.injector });
  }
  private showIssuance(issuance: AssistedRegistrationIssuance, version: number): void {
    this.issuance.set({ ...issuance, version });
    if (this.editorModal()) afterNextRender(() => {
      if (this.issuance()?.state.id === issuance.state.id) this.deliveryReference()?.nativeElement.focus();
    }, { injector: this.injector });
  }
  private async readAssistedProfile(id: string): Promise<AssistedRegistrationDetails> {
    const profile = await firstValueFrom(this.assistedApi.getProfile(id));
    if (profile.data?.state?.id !== id || profile.data.state.role !== profile.data.submitted?.role ||
      !Number.isSafeInteger(profile.meta?.version)) throw new UnavailableEditTarget();
    return profile;
  }
  async openAssistedProfile(id: string): Promise<void> {
    if (!this.manager() || this.own || this.busy() || this.open() || this.action()) return;
    const generation = this.requestGeneration;
    this.busy.set(true);
    this.assistedProfileError.set('');
    try {
      const profile = await this.readAssistedProfile(id);
      if (generation !== this.requestGeneration || !this.manager()) return;
      const observed = this.pendingAssistedUpdates.delete(id);
      if (profile.data.state.status === 'activated') {
        if (observed) this.notice.set('Cadastro ativo na lista de Pessoas. O envio anterior permanece inconclusivo.');
        this.assistedProfiles.update((rows) => rows.filter((row) => row.state.id !== id));
        await this.load();
        return;
      }
      this.busy.set(false);
      this.createAssisted();
      if (!this.assisted()) return;
      this.patchDraft(draftFromPreparation(profile.data.submitted));
      this.assistedDetails.set(profile);
      this.captureDraft();
      this.editBaseline = this.normalizedDraft();
      this.step.set(this.steps().length - 1);
      if (observed) this.showObservedAssistedProfile();
    } catch (error) {
      if (generation !== this.requestGeneration) return;
      if (isAccessLoss(error)) {
        this.pendingAssistedUpdates.delete(id);
        this.assistedProfiles.update((rows) => rows.filter((row) => row.state.id !== id));
      }
      this.assistedProfileError.set(errorMessage(error));
    } finally {
      if (generation === this.requestGeneration) this.busy.set(false);
    }
  }
  private async publishAssisted(): Promise<void> {
    const draft = this.normalizedDraft();
    if (draft.role === 'master' || draft.mode !== 'complete') return;
    if (this.assistedPublication()) {
      this.error.set('Confira o resultado do atendimento anterior antes de confirmar novamente.');
      return;
    }
    const preparation = this.preparation();
    const reference = preparation ? { id: preparation.id, version: preparation.version } : undefined;
    const input = assistedRegistrationFromDraft({ ...draft, role: draft.role }, reference);
    const generation = this.requestGeneration;
    const editor = this.editorRevision;
    const current = () => generation === this.requestGeneration && editor === this.editorRevision;
    const operation = { kind: 'create', input, key: crypto.randomUUID(), editor } as const;
    this.assistedOperations.update((operations) => [...operations, operation]);
    this.submittedDraft.set(draft);
    this.busy.set(true);
    this.writeState.set('saving');
    this.writeMessage.set('Registrando atendimento…');
    try {
      const response = await firstValueFrom(this.assistedApi.publish(operation.input, operation.key));
      if (!current()) return;
      const result = response.body;
      const data = result?.data;
      const state = data && ('state' in data ? data.state : data);
      if (!state?.id || state.role !== input.role || !Number.isSafeInteger(result?.meta.version))
        throw new Error('O servidor não confirmou o atendimento.');
      if (response.status === 201 && data && 'temporaryPassword' in data &&
        state.status === 'awaiting-first-access' && data.temporaryPassword && Number.isFinite(Date.parse(data.expiresAt))) {
        this.showIssuance(data, result!.meta.version);
        this.assistedDetails.set({ data: { state, submitted: input }, meta: result!.meta });
        this.preparation.set(null);
        this.writeMessage.set('Cadastro aguardando primeiro acesso.');
      } else if (response.status === 200 && data && 'status' in data) {
        const status = {
          inactive: 'inativo', 'awaiting-first-access': 'aguardando primeiro acesso', activated: 'ativo',
        }[state.status];
        this.writeMessage.set('O cadastro já existe e está ' + status + '.');
      } else {
        throw new Error('O servidor não confirmou o atendimento.');
      }
      this.clearAssistedOperation(operation);
      this.draftClose.captureBaseline(draft);
      this.editBaseline = draft;
      this.writeState.set('success');
      if (this.assistedListOpen()) await Promise.all([this.loadPreparations(), this.loadAssistedProfiles()]);
    } catch (error) {
      if (!current()) return;
      if (uncertainResult(errorStatus(error))) {
        this.writeState.set('unknown');
        this.writeMessage.set('O resultado do atendimento permanece inconclusivo.');
      } else {
        this.clearAssistedOperation(operation);
        if (isAccessLoss(error)) this.clearEditor();
        this.writeState.set('ready');
        this.writeMessage.set('O atendimento não foi confirmado.');
        this.error.set(errorCode(error) === 'LOCAL_MEMBERSHIP_AVAILABLE'
          ? 'Este e-mail possui vínculo local autorizado. Abra o vínculo em Pessoas para concluir o cadastro.'
          : errorMessage(error));
      }
    } finally {
      if (current()) this.busy.set(false);
    }
  }
  private clearAssistedOperation(operation: AssistedOperation): void {
    this.assistedOperations.update((operations) => operations.filter((item) => item !== operation));
  }
  async recoverAssisted(operation = this.assistedPublication()): Promise<void> {
    if (!operation || !this.manager() || this.busy() ||
      (this.open() && (!this.assisted() || operation !== this.assistedPublication()))) return;
    const generation = this.requestGeneration;
    const editor = this.editorRevision;
    const current = () => generation === this.requestGeneration && editor === this.editorRevision;
    this.busy.set(true);
    this.error.set('');
    let receiptConfirmed = false;
    let readingKnownTarget = false;
    try {
      if (operation.kind === 'reissue') {
        readingKnownTarget = true;
        await this.readAssistedProfile(operation.id);
        if (!current()) return;
        readingKnownTarget = false;
      }
      const { data } = await firstValueFrom(this.assistedApi.getReceipt(operation.key));
      if (!current()) return;
      const expectedRole = operation.kind === 'create' ? operation.input.role : operation.role;
      const original = data.original;
      if (data.operation !== operation.kind || !original.data.id || original.data.role !== expectedRole ||
        !Number.isSafeInteger(original.meta.version) ||
        (operation.kind === 'reissue' && original.data.id !== operation.id))
        throw new Error('Não foi possível confirmar o resultado do atendimento.');
      receiptConfirmed = true;
      const profile = await this.readAssistedProfile(original.data.id);
      if (!current()) return;
      this.clearAssistedOperation(operation);
      if (operation.kind === 'create' && data.originalStatus === 201) this.preparation.set(null);
      const message = 'O cadastro anterior foi confirmado. Consulte o estado atual na lista.';
      if (this.open()) {
        const sent = this.submittedDraft();
        if (profile.data.state.status === 'activated') {
          this.clearEditor();
          this.notice.set('O cadastro foi confirmado e já está ativo em Pessoas.');
        } else {
          const currentDraft = this.normalizedDraft();
          const beforeRead = sent ?? this.editBaseline ?? currentDraft;
          const edited = this.draftChanges(beforeRead, currentDraft);
          this.draft = { ...blank(), ...draftFromPreparation(profile.data.submitted) };
          this.captureDraft();
          this.editBaseline = this.normalizedDraft();
          this.patchDraft(edited);
          this.assistedDetails.set(profile);
          this.writeState.set('success');
          this.writeMessage.set(message);
        }
      } else this.notice.set(message);
      if (this.assistedListOpen()) await Promise.all([this.loadPreparations(), this.loadAssistedProfiles()]);
    } catch (error) {
      if (!current()) return;
      if ([401, 403].includes(errorStatus(error)) ||
        ((receiptConfirmed || readingKnownTarget) && isAccessLoss(error))) {
        this.clearAssistedOperation(operation);
        const id = operation.kind === 'reissue' ? operation.id : this.assistedDetails()?.data.state.id;
        if (id) this.assistedProfiles.update((rows) => rows.filter((row) => row.state.id !== id));
        if (this.open()) this.clearEditor();
      } else if (receiptConfirmed && this.open()) {
        this.draftClose.markBaselinePending();
        this.writeMessage.set('O recibo confirmou o envio. A atualização dos dados segue pendente.');
      }
      this.error.set(!receiptConfirmed && !readingKnownTarget && errorStatus(error) === 404
        ? 'Recibo indisponível. O atendimento continua inconclusivo.'
        : errorMessage(error));
    } finally {
      if (current()) this.busy.set(false);
    }
  }
  chooseAssistedAction(action: AssistedAction): void {
    const profile = this.assistedDetails();
    if (!profile || !this.manager() || this.assistedActionsBlocked()) return;
    const inactive = profile.data.state.status === 'inactive';
    if ((action === 'reactivate') !== inactive) return;
    this.assistedReason.reset();
    this.assistedAction.set(action);
  }
  closeAssistedAction(): void {
    if (this.busy()) return;
    this.assistedAction.set(null);
    this.assistedReason.reset();
  }
  async confirmAssistedAction(): Promise<void> {
    const profile = this.assistedDetails();
    const action = this.assistedAction();
    if (!profile || !action || !this.manager() || this.assistedActionsBlocked()) return;
    if (action === 'reissue') {
      await this.reissueAssisted(profile);
      return;
    }
    const reason = this.assistedReason.value.trim();
    if (reason && reason.length <= 500) await this.updateAssisted(profile, { action, reason });
  }
  private async saveAssistedProfile(profile: AssistedRegistrationDetails): Promise<void> {
    const draft = this.normalizedDraft();
    if (draft.role === 'master' || profile.data.state.status !== 'awaiting-first-access' ||
      this.assistedPublication()) return;
    await this.updateAssisted(profile, {
      action: 'edit',
      submitted: assistedRegistrationFromDraft({ ...draft, role: draft.role }),
    }, draft);
  }
  private async updateAssisted(
    profile: AssistedRegistrationDetails, update: AssistedRegistrationUpdate, sent?: Draft,
  ): Promise<void> {
    const id = profile.data.state.id;
    const generation = this.requestGeneration;
    this.busy.set(true);
    this.error.set('');
    try {
      const response = await firstValueFrom(this.assistedApi.updateProfile(id, profile.meta.version, update));
      if (generation !== this.requestGeneration) return;
      if (response.data.id !== id || !Number.isSafeInteger(response.meta.version) ||
        (update.action === 'edit' && response.data.role !== update.submitted.role) ||
        (update.action === 'inactivate' && response.data.status !== 'inactive') ||
        (update.action === 'reactivate' && response.data.status !== 'awaiting-first-access'))
        throw new Error('O servidor não confirmou a alteração.');
      this.closeIssuance();
      this.assistedAction.set(null);
      this.assistedReason.reset();
      this.assistedDetails.set({
        data: { state: response.data, submitted: update.action === 'edit' ? update.submitted : profile.data.submitted },
        meta: response.meta,
      });
      if (sent) {
        this.draftClose.captureBaseline(sent);
        this.editBaseline = sent;
      }
      this.writeState.set('success');
      this.writeMessage.set(update.action === 'reactivate'
        ? 'Cadastro reativado sem acesso. Prepare uma nova senha temporária e confirme a entrega.'
        : update.action === 'inactivate' ? 'Cadastro inativado.' : 'Cadastro atualizado.');
      if (this.assistedListOpen()) await this.loadAssistedProfiles();
    } catch (error) {
      if (generation !== this.requestGeneration) return;
      if (uncertainResult(errorStatus(error))) {
        this.pendingAssistedUpdates.add(id);
        this.closeIssuance();
        this.assistedAction.set(null);
        this.assistedReason.reset();
        if (sent) {
          this.submittedDraft.set(sent);
          this.draftClose.markBaselinePending();
        }
        this.writeState.set('unknown');
        this.writeMessage.set('A alteração permanece inconclusiva. Consulte o cadastro atual antes de revisar outra operação.');
      } else {
        this.assistedFailure(error, id);
      }
    } finally {
      if (generation === this.requestGeneration) this.busy.set(false);
    }
  }
  private async reissueAssisted(profile: AssistedRegistrationDetails): Promise<void> {
    if (profile.data.state.status !== 'awaiting-first-access') return;
    const { id, role } = profile.data.state;
    const generation = this.requestGeneration;
    const operation = { kind: 'reissue', id, role, key: crypto.randomUUID(), editor: this.editorRevision } as const;
    this.assistedOperations.update((operations) => [...operations, operation]);
    this.busy.set(true);
    this.error.set('');
    try {
      const response = await firstValueFrom(this.assistedApi.reissue(id, profile.meta.version, operation.key));
      if (generation !== this.requestGeneration) return;
      const result = response.body;
      const data = result?.data;
      const state = data && ('state' in data ? data.state : data);
      if (!result || !state || state.id !== id || state.role !== role ||
        state.status !== 'awaiting-first-access' || !Number.isSafeInteger(result.meta.version))
        throw new Error('O servidor não confirmou a reemissão.');
      if (response.status === 201 && data && 'temporaryPassword' in data &&
        data.temporaryPassword && Number.isFinite(Date.parse(data.expiresAt))) {
        this.showIssuance(data, result.meta.version);
      } else if (response.status === 200 && data && 'status' in data) this.closeIssuance();
      else throw new Error('O servidor não confirmou a reemissão.');
      this.assistedDetails.set({ data: { state, submitted: profile.data.submitted }, meta: result.meta });
      this.clearAssistedOperation(operation);
      this.assistedAction.set(null);
      this.writeMessage.set('Reemissão confirmada.');
      if (this.assistedListOpen()) await this.loadAssistedProfiles();
    } catch (error) {
      if (generation !== this.requestGeneration) return;
      if (uncertainResult(errorStatus(error))) {
        this.closeIssuance();
        this.assistedAction.set(null);
        this.writeState.set('unknown');
        this.writeMessage.set('Reemissão inconclusiva. Consulte o envio original antes de solicitar outra senha.');
      } else {
        this.clearAssistedOperation(operation);
        this.assistedFailure(error, id);
      }
    } finally {
      if (generation === this.requestGeneration) this.busy.set(false);
    }
  }
  async confirmHandover(): Promise<void> {
    const issuance = this.issuance();
    const reference = this.handoverReference.value.trim();
    if (!issuance || !reference || !this.manager() || this.busy()) return;
    const generation = this.requestGeneration;
    const editor = this.editorRevision;
    const active = () => generation === this.requestGeneration && editor === this.editorRevision;
    const id = issuance.state.id;
    this.error.set('');
    this.busy.set(true);
    try {
      const response = await firstValueFrom(this.assistedApi.confirmHandover(id, issuance.version, reference));
      if (!active()) return;
      if (response.status !== 204) throw new Error('A confirmação da entrega está inconclusiva.');
      this.closeIssuance(true);
      this.writeMessage.set('Entrega presencial confirmada.');
    } catch (error) {
      if (!active()) return;
      if (errorStatus(error) === 404) {
        try {
          const profile = await this.readAssistedProfile(id);
          if (!active()) return;
          if (profile.data.state.status === 'activated') {
            this.assistedProfiles.update((rows) => rows.filter((row) => row.state.id !== id));
            this.clearEditor();
            await this.load();
            return;
          }
          if (profile.meta.version !== issuance.version || profile.data.state.status !== 'awaiting-first-access') {
            this.closeIssuance();
            this.writeState.set('conflict');
            this.writeMessage.set('Consulte a versão atual do cadastro.');
            this.error.set('O cadastro mudou. Revise os dados atuais antes de confirmar a entrega.');
            return;
          }
          this.error.set('Referência indisponível. Confira a referência mostrada pela pessoa.');
          this.deliveryReference()?.nativeElement.focus();
        } catch (readError) {
          if (!active()) return;
          if (!isAccessLoss(readError)) this.closeIssuance();
          this.assistedFailure(readError, id);
        }
      } else this.assistedFailure(error, id);
    } finally {
      if (active()) this.busy.set(false);
    }
  }
  private assistedFailure(error: unknown, id: string): void {
    if (isAccessLoss(error)) {
      this.pendingAssistedUpdates.delete(id);
      this.assistedProfiles.update((rows) => rows.filter((row) => row.state.id !== id));
      this.clearEditor();
    } else if (errorCode(error) === 'VERSION_CONFLICT') {
      this.closeIssuance();
      this.assistedAction.set(null);
      this.writeState.set('conflict');
      this.writeMessage.set('O cadastro mudou. Consulte a versão atual antes de confirmar novamente.');
    }
    this.error.set(errorMessage(error));
  }
  async reloadAssistedProfile(): Promise<void> {
    const profile = this.assistedDetails();
    if (!profile || !this.manager() || this.busy() ||
      (this.writeState() !== 'conflict' && !this.pendingAssistedUpdates.has(profile.data.state.id))) return;
    const generation = this.requestGeneration;
    const editor = this.editorRevision;
    const active = () => generation === this.requestGeneration && editor === this.editorRevision;
    this.busy.set(true);
    this.error.set('');
    try {
      const current = await this.readAssistedProfile(profile.data.state.id);
      if (!active()) return;
      const observed = this.pendingAssistedUpdates.delete(current.data.state.id);
      if (current.data.state.status === 'activated') {
        this.assistedProfiles.update((rows) => rows.filter((row) => row.state.id !== current.data.state.id));
        this.clearEditor();
        if (observed) this.notice.set('Cadastro ativo na lista de Pessoas. O envio anterior permanece inconclusivo.');
        await this.load();
        return;
      }
      const draft = this.normalizedDraft();
      const changes = this.editBaseline ? this.draftChanges(this.editBaseline, draft) : {};
      this.draft = { ...blank(), ...draftFromPreparation(current.data.submitted) };
      this.editBaseline = this.normalizedDraft();
      this.captureDraft();
      this.patchDraft(changes);
      this.assistedDetails.set(current);
      this.submittedDraft.set(null);
      this.writeState.set('ready');
      if (observed) this.showObservedAssistedProfile();
      else this.writeMessage.set('Cadastro atual consultado. Revise antes de confirmar.');
    } catch (error) {
      if (active()) this.assistedFailure(error, profile.data.state.id);
    } finally {
      if (active()) this.busy.set(false);
    }
  }
  private showObservedAssistedProfile(): void {
    this.writeMessage.set('Cadastro atual consultado. O envio anterior permanece inconclusivo. Revise antes de confirmar.');
  }
  async recoverEditorWrite(): Promise<void> {
    if (!this.assisted()) await this.checkWrite();
    else if (this.preparationReadRequired()) {
      const preparation = this.preparation();
      if (preparation) await this.reloadPreparation(preparation);
      else this.close();
    }
    else if (this.writeState() === 'conflict' || !this.assistedPublication()) await this.reloadAssistedProfile();
    else await this.recoverAssisted();
  }
  private resetModal(keepPending = true) {
    this.editorRevision++;
    if (keepPending && !this.open() && !this.action()) {
      if (this.pendingWrite) this.detachCurrentWrite();
      if (this.editorMember && this.pendingRecovery()) {
        this.detachedEdits.update((rows) => [...rows, {
          member: this.editorMember!, edit: this.edit, shared: this.editingShared(),
          sent: this.submittedDraft(), draft: this.closedDraft, baseline: this.editBaseline,
          step: this.closedEditorStep,
        }]);
        this.activeEdit.set(runInInjectionContext(this.injector, () => new PeopleEditFacade()));
      }
    }
    this.edit.clear();
    this.writeState.set('ready');
    this.writeMessage.set('');
    this.masterCompletion.set(false);
    this.clearAssistedEditor();
    this.pendingWrite = null;
    this.closedDraft = null;
    this.draftClose.clear();
    this.submittedDraft.set(null);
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
      this.blocksMember(member, 'complete')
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
    if (this.loading() || this.busy() || this.blocksMember(member, 'edit')) return;
    const ownMember = this.ownsMembership(member);
    if (!this.canEditRoleProfile(member) || (this.own && !ownMember) || member.state !== 'active') return;
    const generation = this.requestGeneration;
    this.loading.set(true);
    this.error.set('');
    try {
      const profiles = await firstValueFrom(this.api.profiles(member.role));
      if (generation !== this.requestGeneration) return;
      const found = profiles.find((p) => p.personId === member.personId);
      if (!found) {
        if (this.own && member.role === 'master' && ownMember) {
          const origin = await this.checkCurrentOrigin(member);
          if (generation !== this.requestGeneration) return;
          if (origin.data.baseState !== 'absent') {
            this.error.set('Perfil master indisponível para conclusão inicial.');
            return;
          }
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
      if (!await this.validateEditorMembership(member, generation, false)) return;
      const { data: profile } = await firstValueFrom(this.api.profile(member.role, found.id));
      if (generation !== this.requestGeneration) return;
      if (profile.personId !== member.personId || profile.role !== member.role)
        throw new Error('O perfil selecionado mudou. Atualize a lista.');
      this.resetModal();
      this.edit.openProfile(profile);
      this.editorMember = member;
      this.editing.set(true);
      this.patchDraft({ role: member.role, email: member.email });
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
    if (!this.canManage(member) || (this.own && !this.ownsMembership(member)) ||
      member.state === 'inactive' || this.busy() || (this.blocksMember(member, 'shared') && !deferred)) return;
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
  private fillProfile(profile: Profile): void {
    this.patchDraft(this.profileDraft(profile));
  }
  private profileDraft(p: Profile): Partial<Draft> {
    return {
      role: p.role,
      graduation: p.graduation ?? '',
      academicTitle: p.academicTitle ?? '',
      salaryAmount: p.salary?.amount ?? 0,
      currency: p.salary?.currency ?? 'BRL',
      paymentYear: p.paymentYear ?? 0,
      cnpj: p.cnpj ?? '',
    };
  }
  editorTitle(): string {
    return this.assisted() ? 'Atendimento assistido' : this.masterCompletion()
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
    if (this.prevalidating()) return;
    if (!form.reportValidity()) {
      this.error.set('Revise os campos destacados antes de continuar.');
      return;
    }
    this.error.set('');
    const generation = this.requestGeneration;
    if (this.steps()[this.step()] === 'Credencial' && !this.assisted() && !this.changing() && !this.completing() &&
      !this.pendingRecovery() && this.writeState() !== 'success') {
      if (!this.form.controls.email.valid) return;
      const email = this.draft.email.trim().toLowerCase();
      if (this.origin()?.data.email !== email) this.clearImportedBase();
      const member = this.memberships().find((item) =>
        item.email.trim().toLowerCase() === email && item.state !== 'inactive',
      );
      if (!member) {
        this.assisted.set(true);
        this.patchDraft({ mode: 'complete' });
      }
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
    if (!this.prevalidating()) this.step.update((n) => Math.max(0, n - 1));
  }
  roleOrModeChanged() {
    this.step.set(0);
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
    if (this.assisted()) {
      const profile = this.assistedDetails();
      if (profile) await this.saveAssistedProfile(profile);
      else await this.publishAssisted();
      return;
    }
    if (this.editing()) {
      const member = this.editorMember;
      if (!member || member.state === 'inactive') return;
      if (this.editingShared()) {
        if (!this.canManage(member) || !(await this.revalidateBeforeWrite(member, generation,
          this.edit.personSource ?? undefined))) return;
      } else {
        this.busy.set(true);
        try {
          if (!(await this.validateEditorMembership(member, generation, false))) return;
        } catch (error) {
          if (generation === this.requestGeneration) this.editingError(error, member);
          return;
        } finally {
          if (generation === this.requestGeneration) this.busy.set(false);
        }
      }
      const sent = this.normalizedDraft();
      this.submittedDraft.set(sent);
      await this.runEdit(() => this.edit.save(
        { ...personFromDraft(sent), email: sent.email }, profileFromDraft(sent),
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
    const draft = this.normalizedDraft();
    if (draft.role === 'master') return;
    const selected = this.origin();
    const local = selected?.member ?? this.memberships().find((member) =>
      member.state !== 'inactive' && member.email.trim().toLowerCase() === draft.email.trim().toLowerCase(),
    );
    if (!local || !this.canManage(local)) {
      this.error.set('Vínculo local indisponível. Use o atendimento assistido para este cadastro.');
      return;
    }
    if ((selected && draft.email.trim().toLowerCase() !== selected.data.email) ||
      !(await this.revalidateBeforeWrite(local, generation, selected?.data))) return;
    if (this.roleTarget && !(await this.revalidateRoleTarget(generation))) return;
    const input = registrationFromDraft({ ...draft, role: draft.role });
    const operation = { kind: 'registration', input, key: crypto.randomUUID(), source: local } as const;
    const unresolved = this.detachedWrites().some((row) => this.isUnresolved(row) &&
      row.operation.kind === 'registration' && row.operation.input.role === input.role &&
      row.operation.input.credential.email === input.credential.email);
    if (unresolved) {
      this.error.set('Já existe um envio inconclusivo para este cadastro. Consulte o resultado anterior.');
      return;
    }
    await this.sendWrite(operation, draft);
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
  private async sendWrite(operation: PendingWrite, draft = this.normalizedDraft()) {
    const generation = this.requestGeneration;
    const editor = this.editorRevision;
    this.pendingWrite = operation;
    if (this.open()) this.submittedDraft.set(draft);
    this.writeState.set('saving');
    this.writeMessage.set('Enviando alteração…');
    this.busy.set(true);
    this.error.set('');
    try {
      let observedState = '';
      if (operation.kind === 'registration') {
        const result = await firstValueFrom(this.api.register(operation.input, operation.key));
        observedState = this.confirmedRegistration(operation, result).state;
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
      if (this.pendingWrite !== operation) {
        this.resolveDetached(operation, 'success', 'Alteração anterior confirmada.');
        return;
      }
      await this.confirmWrite(operation, observedState);
    } catch (error) {
      if (generation !== this.requestGeneration) return;
      const status = errorStatus(error);
      if (operation.kind === 'membership' && status === 409) operation.refused = true;
      if (this.pendingWrite !== operation) {
        const unknown = uncertainResult(status);
        this.resolveDetached(operation, unknown ? 'unknown' : 'refused', unknown
          ? 'Resultado anterior inconclusivo. Consulte o envio original.'
          : 'O pedido anterior foi recusado.');
        return;
      }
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
      const member = operation.kind === 'membership' ? operation.member
        : operation.kind === 'registration' ? operation.source : this.origin()?.member;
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
      if (generation === this.requestGeneration && editor === this.editorRevision) this.busy.set(false);
    }
  }
  private writeAttachesTo(operation: PendingWrite, member: Membership): boolean {
    if (operation.kind === 'registration') return operation.source.personId === member.personId;
    if (operation.kind === 'membership') return operation.member.id === member.id;
    return member.role === 'master' && this.ownsMembership(member);
  }
  private blocksMember(member: Membership, kind: ListingAction['kind']): boolean {
    const matches = (target: Membership, shared: boolean): boolean =>
      shared ? kind === 'shared' && target.personId === member.personId
        : kind === 'edit' && target.id === member.id;
    return (this.pendingRecovery() && (this.open() || !!this.action() ||
      (this.pendingWrite ? this.writeAttachesTo(this.pendingWrite, member)
        : !!this.editorMember && matches(this.editorMember, this.editingShared())))) ||
      this.detachedWrites().some((row) => this.isUnresolved(row) && this.writeAttachesTo(row.operation, member)) ||
      this.detachedEdits().some((row) => this.editNeedsRecovery(row.edit) && matches(row.member, row.shared));
  }
  editNeedsRecovery(edit: PeopleEditFacade): boolean {
    return ['unknown_result', 'partial_success', 'conflict'].includes(edit.state());
  }
  async recoverDetachedEdit(row: DetachedEdit): Promise<void> {
    if (!this.editNeedsRecovery(row.edit) || this.busy() || this.open() || this.action()) return;
    this.resetModal();
    this.edit.dispose();
    this.detachedEdits.update((rows) => rows.filter((item) => item !== row));
    this.activeEdit.set(row.edit);
    this.editorMember = row.member;
    this.editing.set(true);
    this.editingShared.set(row.shared);
    this.editBaseline = row.baseline;
    if (row.baseline) this.draftClose.captureBaseline(row.baseline);
    this.submittedDraft.set(row.sent);
    this.closedDraft = row.draft;
    this.closedEditorStep = row.step;
    await this.recover();
  }
  private isUnresolved(row: DetachedWrite): boolean {
    return row.state === 'saving' || row.state === 'unknown';
  }
  private detachCurrentWrite(): void {
    const operation = this.pendingWrite;
    if (!operation) return;
    const row: DetachedWrite = {
      operation,
      sent: this.submittedDraft(),
      state: ['saving', 'checking'].includes(this.writeState()) ? 'saving' : 'unknown',
      message: this.writeMessage(),
    };
    this.detachedWrites.update((rows) => [...rows, row]);
    this.pendingWrite = null;
  }
  private resolveDetached(operation: PendingWrite, state: DetachedWrite['state'], message: string): void {
    this.detachedWrites.update((rows) => rows.map((row) =>
      row.operation === operation ? { ...row, state, message } : row,
    ));
  }
  async recoverDetached(row: DetachedWrite): Promise<void> {
    if (row.state !== 'unknown' || this.busy() || this.open() || this.action()) return;
    this.resetModal();
    this.detachedWrites.update((rows) => rows.filter((item) => item !== row));
    this.pendingWrite = row.operation;
    this.submittedDraft.set(row.sent);
    this.writeState.set('unknown');
    this.writeMessage.set(row.message);
    await this.checkWrite();
  }
  private confirmedRegistration(
    operation: Extract<PendingWrite, { kind: 'registration' }>, result: Envelope<Registration>,
  ): Registration {
    if (!result?.data?.membershipId || !result.data.personId ||
      result.data.role !== operation.input.role ||
      result.data.personId !== operation.source.personId ||
      result.data.state !== (operation.input.mode === 'partial' ? 'pending' : 'active') ||
      !Number.isInteger(result.meta?.version))
      throw new Error('Resposta sem confirmação válida.');
    return result.data;
  }
  private async confirmWrite(operation: PendingWrite, observedState = '') {
    const generation = this.requestGeneration;
    const editor = this.editorRevision;
    this.pendingWrite = null;
    const sent = this.submittedDraft();
    if (sent) this.draftClose.captureBaseline({ ...sent, initialPassword: '' });
    this.patchDraft({ initialPassword: '' });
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
    if (generation === this.requestGeneration && editor === this.editorRevision &&
      operation.kind === 'membership') this.closeFinishedAction();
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
    const editor = this.editorRevision;
    const active = () => generation === this.requestGeneration && editor === this.editorRevision;
    this.busy.set(true);
    this.writeState.set('checking');
    this.error.set('');
    try {
      if (operation.kind === 'registration') {
        if (!operation.receipt) {
          await this.readOrigin(operation.source);
          if (!active()) return;
          const response = await this.readRegistrationReceipt(operation);
          if (!active()) return;
          if (!response) {
            this.writeState.set('unknown');
            this.writeMessage.set('Recibo indisponível. O pedido anterior permanece inconclusivo.');
            return;
          }
          operation.receipt = response;
        }
        await this.refreshRegistrationBase(operation, active);
        return;
      }
      const member = operation.kind === 'membership' ? operation.member : this.origin()?.member;
      if (!member) throw new Error('Vínculo original indisponível para conferência.');
      const current = await this.readOrigin(member);
      if (!active()) return;
      if (operation.kind === 'membership') {
        if (operation.refused) {
          this.pendingWrite = null;
          this.writeState.set('ready');
          this.writeMessage.set('O pedido anterior foi recusado. Revise o estado atual antes de confirmar novamente.');
          const applicable = this.canManage(current.member) &&
            (current.member.state === 'inactive') === (operation.state === 'pending');
          if (this.action()) {
            if (applicable) this.action.set(current.member);
            else this.closeFinishedAction();
          }
          await this.load();
          return;
        }
        this.writeState.set('unknown');
        this.writeMessage.set('Estado atual consultado. O resultado do pedido anterior permanece inconclusivo.');
        await this.load();
        return;
      }
      if (operation.kind === 'master') {
        const profiles = await firstValueFrom(this.api.profiles('master'));
        if (!active()) return;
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
      if (active() && !this.open()) this.error.set(observed);
    } catch (error) {
      if (!active()) return;
      if (this.resolvePendingError(error, operation)) return;
      this.writeState.set('unknown');
      this.writeMessage.set('Conferência pendente. Nenhuma escrita foi repetida.');
      this.error.set(errorMessage(error));
    } finally {
      if (active()) this.busy.set(false);
      else this.resolveDetached(operation, 'unknown', 'A consulta anterior precisa ser retomada.');
    }
  }
  private async readRegistrationReceipt(
    operation: Extract<PendingWrite, { kind: 'registration' }>,
  ): Promise<Registration | null> {
    try {
      const response = await firstValueFrom(this.api.replayRegistration(operation.input, operation.key));
      return this.confirmedRegistration(operation, response);
    } catch (error) {
      // The receipt lookup uses one 404 for unavailable and inaccessible results.
      if (errorStatus(error) === 404) return null;
      throw error;
    }
  }
  private resolvePendingError(error: unknown, operation: PendingWrite): boolean {
    const member = operation.kind === 'membership' ? operation.member
      : operation.kind === 'registration' ? operation.source : this.origin()?.member;
    if (isAccessLoss(error)) {
      if (member) this.editingError(error, member);
      else {
        this.clearEditor();
        this.error.set(errorMessage(error));
      }
      return true;
    }
    if (!(error instanceof RoleTargetChanged)) return false;
    this.clearEditor();
    this.error.set('O vínculo ou perfil de destino mudou. O pedido anterior não foi confirmado nem repetido. Abra o cadastro atual para revisar.');
    return true;
  }
  private async refreshRegistrationBase(
    operation: Extract<PendingWrite, { kind: 'registration' }>, active: () => boolean,
  ): Promise<void> {
    const receipt = operation.receipt;
    if (!receipt) return;
    const sent = this.submittedDraft();
    this.writeMessage.set('O recibo confirmou o envio original. Atualizando os dados do vínculo.');
    try {
      const { data: member } = await firstValueFrom(this.api.membershipRecord(receipt.membershipId));
      if (!active()) return;
      if (member.id !== receipt.membershipId || member.personId !== receipt.personId || member.role !== receipt.role)
        throw new UnavailableEditTarget();
      const current = await this.readOrigin(member);
      if (!active()) return;
      const projection = draftFromRegistrationData(current.data);
      if (receipt.profileId) {
        const { data: profile, meta } = await firstValueFrom(this.api.profile(receipt.role, receipt.profileId));
        if (!active()) return;
        if (profile.id !== receipt.profileId || profile.personId !== receipt.personId || profile.role !== receipt.role)
          throw new UnavailableEditTarget();
        if (!Number.isInteger(profile.version) || meta?.version !== profile.version)
          throw new Error('Resposta de leitura sem versão válida.');
        Object.assign(projection, this.profileDraft(profile));
      }
      const base = { ...(sent ?? this.normalizedDraft()), ...projection };
      if (this.open()) {
        const draft = this.normalizedDraft();
        const changes = sent ? this.draftChanges(sent, draft) : {};
        this.patchDraft(projection);
        this.draftClose.captureBaseline(base);
        this.patchDraft(changes);
      }
      this.pendingWrite = null;
      this.writeState.set('success');
      this.writeMessage.set('O recibo confirmou o envio original. Dados atuais consultados.');
      await this.load();
    } catch (error) {
      if (!active()) return;
      if (isAccessLoss(error)) {
        this.clearEditor();
        this.error.set('A consulta ao vínculo deixou de estar disponível.');
        return;
      }
      this.draftClose.markBaselinePending();
      this.writeState.set('unknown');
      this.writeMessage.set('O recibo confirmou o envio original. A atualização dos dados segue pendente.');
    }
  }
  async recover() {
    if (!this.pendingRecovery() || this.busy()) return;
    const operation = this.pendingWrite;
    if (operation?.kind === 'membership') {
      this.actionKind.set(operation.state === 'inactive' ? 'inactive' : 'reactivate');
      this.reason = operation.reason;
      this.actionDraft.captureBaseline({ reason: this.reason });
      this.action.set(operation.member);
      await this.checkWrite();
      return;
    }
    if (this.editorMember) {
      const member = this.editorMember;
      const generation = this.requestGeneration;
      this.busy.set(true);
      try {
        if (!(await this.validateEditorMembership(member, generation))) return;
        if (this.closedDraft) this.draft = structuredClone(this.closedDraft);
        await this.runEdit(() => this.edit.check());
        if (generation === this.requestGeneration && this.editorMember) {
          this.step.set(this.closedEditorStep);
          this.open.set(true);
        }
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
      if (generation === this.requestGeneration) this.passwordFields.reset();
    } catch (error) {
      if (generation !== this.requestGeneration) return;
      this.passwordFields.reset();
      this.passwordError.set(uncertainResult(errorStatus(error))
        ? 'Não foi possível confirmar a alteração de senha. Entre novamente para conferir.'
        : errorMessage(error));
    } finally {
      if (generation === this.requestGeneration) this.setPasswordBusy(false);
    }
  }
  private async runEdit(run: () => Promise<void>) {
    const generation = this.requestGeneration;
    const member = this.editorMember;
    const facade = this.edit;
    try {
      await run();
      if (generation !== this.requestGeneration || facade !== this.edit) return;
      const state = facade.state();
      if (state === 'unknown_result') {
        if (this.edit.currentBaseRead()) {
          const draft = this.draft;
          this.applyEditBase();
          this.editBaseline = this.normalizedDraft();
          this.draftClose.captureBaseline(this.editBaseline);
          if (this.open()) this.draft = draft;
        } else this.draftClose.markBaselinePending();
      }
      if (state === 'success' || state === 'observed') {
        const sent = this.submittedDraft();
        if (state === 'success' && sent) {
          this.editBaseline = sent;
          this.draftClose.captureBaseline(sent);
        }
        await this.load();
      }
    } catch (error) {
      if (generation !== this.requestGeneration || !member) return;
      if (facade === this.edit) this.editingError(error, member);
      else if (isAccessLoss(error)) {
        facade.dispose();
        this.detachedEdits.update((rows) => rows.filter((row) => row.edit !== facade));
      }
    }
  }
  private async validateEditorMembership(
    member: Membership, generation: number, shared = this.editingShared(),
  ): Promise<boolean> {
    const editor = this.editorRevision;
    const { data, meta } = await firstValueFrom(this.api.membershipRecord(member.id));
    if (generation !== this.requestGeneration || editor !== this.editorRevision) return false;
    if (data.id === member.id && data.personId === member.personId && data.role === member.role &&
      data.state === member.state && data.state !== 'inactive' &&
      data.version === member.version && meta.version === data.version &&
      (shared ? this.canManage(data) : this.canEditRoleProfile(data))) return true;
    this.clearEditor();
    this.error.set('O vínculo mudou. Consulte o cadastro atual para revisar.');
    return false;
  }
  private async continueEdit(run: () => Promise<void>) {
    const member = this.editorMember;
    if (!member || this.busy()) return;
    const generation = this.requestGeneration;
    const editor = this.editorRevision;
    const active = () => generation === this.requestGeneration && editor === this.editorRevision;
    this.busy.set(true);
    try {
      if (await this.validateEditorMembership(member, generation) && active()) await this.runEdit(run);
    } catch (error) {
      if (active()) this.editingError(error, member);
    } finally {
      if (active()) this.busy.set(false);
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
    const changes = this.draftChanges(baseline, current);
    this.applyEditBase();
    this.editBaseline = this.normalizedDraft();
    this.captureDraft();
    this.patchDraft(changes);
    this.edit.review();
    this.step.set(0);
  }
  close(): void {
    const modal = this.editorModal();
    if (modal) {
      modal.requestClose();
      return;
    }
    const confirmation = this.ownDiscard();
    if (confirmation && this.editorDraftChanged()) {
      const active = document.activeElement;
      this.ownCloseOpener = active instanceof HTMLElement ? active : null;
      confirmation.show();
      return;
    }
    this.closeConfirmed();
  }
  keepOwnEditing(): void {
    this.ownDiscard()?.close();
    this.ownCloseOpener?.focus();
    this.ownCloseOpener = null;
  }
  closeConfirmed(): void {
    if (this.busy() && !this.pendingRecovery()) return;
    this.ownDiscard()?.close();
    this.ownCloseOpener = null;
    if (
      this.pendingWrite ||
      ['saving', 'checking', 'unknown_result', 'partial_success', 'conflict'].includes(
        this.edit.state(),
      )
    ) {
      this.open.set(false);
      this.closedDraft = { ...(this.submittedDraft() ?? this.draft), initialPassword: '' };
      this.closedEditorStep = this.step();
      this.draft = blank();
      this.busy.set(false);
      return;
    }
    this.open.set(false);
    this.previousMembership = null;
    this.resetModal();
    this.busy.set(false);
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
  private draftChanges(baseline: Draft, current: Draft): Partial<Draft> {
    return Object.fromEntries((Object.keys(current) as (keyof Draft)[])
      .filter((field) => current[field] !== baseline[field])
      .map((field) => [field, current[field]]));
  }
  private draftDiffers(first: Draft, second: Draft): boolean {
    return (Object.keys(first) as (keyof Draft)[]).some((field) => first[field] !== second[field]);
  }
  private captureDraft(): void {
    this.draftClose.captureBaseline(this.normalizedDraft());
  }
  requestAction(member: Membership, kind: MembershipAction) {
    if (!this.canManage(member) || member.role === 'master' ||
      this.blocksMember(member, kind === 'reactivate' ? 'complete' : kind) ||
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
    this.actionFormValue();
    return this.actionKind() === 'change' ? { role: this.newRole } : { reason: this.reason.trim() };
  }
  closeAction(): void {
    const modal = this.actionModal();
    if (modal) modal.requestClose();
    else this.closeActionConfirmed();
  }
  closeActionConfirmed(): void {
    if (this.busy() && !this.pendingWrite) return;
    this.action.set(null);
    this.actionFields.reset();
    this.actionDraft.clear();
    if (this.pendingWrite) this.busy.set(false);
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
