import {
  Component,
  inject,
  signal,
  computed,
  DestroyRef,
  HostListener,
  ElementRef,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { firstValueFrom, forkJoin } from 'rxjs';
import { AuthService } from '../../../../core/services/auth.service';
import { Role } from '../../../../domain/users/role.type';
import {
  PeopleApi,
  Person,
  Profile,
  Membership,
  PersonInput,
  ProfileInput,
  RegistrationInput,
} from '../../data-access/people-api.service';
import {
  PeopleEditFacade,
  personDiff,
  profileDiff,
  errorMessage,
  errorStatus,
  uncertainResult,
} from '../../data-access/people-edit.facade';
type Draft = {
  role: Role;
  mode: 'complete' | 'partial';
  credentialMode: 'new' | 'existing';
  email: string;
  initialPassword: string;
  firstName: string;
  middleName: string;
  lastName: string;
  birthday: string;
  street: string;
  avenue: string;
  city: string;
  zip: string;
  number: number;
  addressState: string;
  graduation: string;
  academicTitle: string;
  salaryAmount: number;
  currency: 'BRL' | 'EUR' | 'USD';
  paymentYear: number;
  cnpj: string;
};
const blank = (): Draft => ({
  role: 'student',
  mode: 'complete',
  credentialMode: 'new',
  email: '',
  initialPassword: '',
  firstName: '',
  middleName: '',
  lastName: '',
  birthday: '',
  street: '',
  avenue: '',
  city: '',
  zip: '',
  number: 0,
  addressState: '',
  graduation: '',
  academicTitle: '',
  salaryAmount: 0,
  currency: 'BRL',
  paymentYear: 0,
  cnpj: '',
});
type ListingAction = { kind: 'complete' | 'edit' | 'change' | 'inactive'; label: string };
type PendingWrite =
  | { kind: 'registration'; input: RegistrationInput; key: string }
  | { kind: 'master'; input: PersonInput & { email: string; creationMode: 'full' } }
  | { kind: 'membership'; member: Membership; state: 'pending' | 'inactive'; reason: string };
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
  imports: [CommonModule, FormsModule],
  providers: [PeopleEditFacade],
  templateUrl: './people.component.html',
  styleUrl: './people.component.scss',
})
export class PeopleComponent {
  readonly api = inject(PeopleApi);
  readonly auth = inject(AuthService);
  readonly edit = inject(PeopleEditFacade);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef);
  private focusedDialog: HTMLElement | null = null;
  private opener: HTMLElement | null = null;
  readonly own = this.route.snapshot.data['own'] === true;
  readonly manager = computed(() =>
    ['master', 'administrator'].includes(this.auth.context()?.role ?? ''),
  );
  readonly loading = signal(false);
  readonly error = signal('');
  readonly notice = signal('');
  readonly people = signal<Person[]>([]);
  readonly memberships = signal<Membership[]>([]);
  readonly search = signal('');
  readonly roleFilter = signal('');
  readonly next = signal('');
  readonly open = signal(false);
  readonly editing = signal(false);
  readonly completing = signal<Membership | null>(null);
  readonly changing = signal<Membership | null>(null);
  readonly sharedPersonFixed = computed(() => {
    const member = this.completing() || this.changing();
    return (
      (!!member && !!this.person(member.personId)) ||
      (this.masterCompletion() && this.people().some((p) => p.email === this.ownEmail()))
    );
  });
  readonly busy = signal(false);
  readonly writeState = signal<
    'ready' | 'saving' | 'unknown' | 'checking' | 'verified' | 'conflict' | 'success'
  >('ready');
  readonly writeMessage = signal('');
  readonly masterCompletion = signal(false);
  readonly reactivating = signal(false);
  readonly pendingRecovery = computed(
    () =>
      (!!this.writeMessage() &&
        ['saving', 'checking', 'unknown', 'verified', 'conflict'].includes(this.writeState())) ||
      ['saving', 'checking', 'unknown_result', 'partial_success', 'conflict'].includes(
        this.edit.state(),
      ),
  );
  password = '';
  passwordConfirmation = '';
  readonly passwordBusy = signal(false);
  readonly passwordError = signal('');
  private pendingWrite: PendingWrite | null = null;
  private closedDraft: Draft | null = null;
  readonly step = signal(0);
  readonly action = signal<Membership | null>(null);
  readonly openActions = signal<string | null>(null);
  readonly actionKind = signal<'inactive' | 'change'>('inactive');
  readonly labels = labels;
  readonly commonRoles: Exclude<Role, 'master'>[] = [
    'student',
    'teacher',
    'worker',
    'administrator',
  ];
  draft = blank();
  reason = '';
  newRole: Exclude<Role, 'master'> = 'student';
  private requestGeneration = 0;
  private key = crypto.randomUUID();
  private payload = '';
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
  readonly steps = () =>
    this.masterCompletion()
      ? ['Dados pessoais', 'Endereço', 'Revisão']
      : this.editing()
        ? ['Dados pessoais', 'Endereço', 'Perfil de ' + labels[this.draft.role], 'Revisão']
        : this.completing()
          ? [
              'Credencial',
              'Dados pessoais',
              'Endereço',
              'Perfil de ' + labels[this.draft.role],
              'Revisão',
            ]
          : this.draft.mode === 'partial'
            ? ['Papel e modalidade', 'Credencial', 'Revisão']
            : [
                'Papel e modalidade',
                'Credencial',
                'Dados pessoais',
                'Endereço',
                'Perfil de ' + labels[this.draft.role],
                'Revisão',
              ];
  constructor() {
    this.auth.contextChanged.pipe(takeUntilDestroyed(inject(DestroyRef))).subscribe(() => {
      this.closeActions();
      this.requestGeneration++;
      this.loadVersion++;
      this.search.set('');
      this.roleFilter.set('');
      this.next.set('');
      this.notice.set('');
      this.error.set('');
      this.step.set(0);
      this.editing.set(false);
      this.newRole = 'student';
      this.actionKind.set('inactive');
      this.key = crypto.randomUUID();
      this.previousMembership = null;
      this.completing.set(null);
      this.changing.set(null);
      this.people.set([]);
      this.memberships.set([]);
      this.open.set(false);
      this.action.set(null);
      this.draft = blank();
      this.reason = '';
      this.payload = '';
      this.pendingWrite = null;
      this.closedDraft = null;
      this.writeState.set('ready');
      this.writeMessage.set('');
      this.masterCompletion.set(false);
      this.reactivating.set(false);
      this.password = '';
      this.passwordConfirmation = '';
      this.passwordBusy.set(false);
      this.passwordError.set('');
      this.busy.set(false);
      this.loading.set(false);
    });
  }
  changeContext() {
    this.auth.logout().subscribe();
    void this.router.navigate(['/login'], { replaceUrl: true });
  }
  ngAfterViewChecked() {
    const dialog = this.element.nativeElement.querySelector<HTMLElement>('[role=dialog]');
    if (dialog && dialog !== this.focusedDialog) {
      this.opener = document.activeElement as HTMLElement;
      this.focusedDialog = dialog;
      (
        dialog.querySelector<HTMLElement>('[data-cancel-action]') ||
        dialog.querySelector<HTMLElement>(
          'input:not(:disabled),select:not(:disabled),textarea:not(:disabled)',
        ) ||
        dialog.querySelector<HTMLElement>('button:not(:disabled)')
      )?.focus({ preventScroll: true });
    } else if (!dialog && this.focusedDialog) {
      this.focusedDialog = null;
    }
    if (!dialog && this.opener) {
      const target = this.opener.isConnected
        ? this.opener
        : this.element.nativeElement.querySelector<HTMLElement>('.list-head button');
      // A completed write may still be refreshing the row. Restore after it is enabled.
      if (target && !target.matches(':disabled')) {
        target.focus({ preventScroll: true });
        this.opener = null;
      }
    }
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
    if (
      this.own
        ? !ownMember
        : !this.manager() || (member.role === 'master' && this.auth.context()?.role !== 'master')
    )
      return [];
    const actions: ListingAction[] = [];
    if (!this.own && this.manager() && member.role !== 'master' && member.state !== 'active')
      actions.push({
        kind: 'complete',
        label: member.state === 'inactive' ? 'Reativar vínculo' : 'Completar cadastro',
      });
    if (this.person(member.personId) || member.role === 'master')
      actions.push({
        kind: 'edit',
        label:
          this.own && member.role === 'master' && !this.person(member.personId)
            ? 'Completar meu perfil'
            : 'Editar perfil',
      });
    if (!this.own && member.role !== 'master') {
      actions.push({ kind: 'change', label: 'Alterar vínculo' });
      if (member.state !== 'inactive')
        actions.push({ kind: 'inactive', label: 'Inativar vínculo' });
    }
    return actions;
  }
  actionsToggle(member: Membership, event: Event) {
    const menu = event.target as HTMLElement;
    if (menu.matches(':popover-open')) this.openActions.set(member.id);
    else if (this.openActions() === member.id) this.openActions.set(null);
  }
  private closeActions(returnFocus = false) {
    const menu = this.element.nativeElement.querySelector?.<HTMLElement>('[popover]:popover-open');
    if (!menu) {
      this.openActions.set(null);
      return;
    }
    menu.hidePopover();
    if (returnFocus)
      this.element.nativeElement
        .querySelector<HTMLElement>(`[popovertarget="${menu.id}"]`)
        ?.focus();
    this.openActions.set(null);
  }
  actionsKeydown(event: KeyboardEvent) {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      this.closeActions(true);
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const buttons = [
      ...(event.currentTarget as HTMLElement).querySelectorAll<HTMLButtonElement>(
        'button:not(:disabled)',
      ),
    ];
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const index =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? buttons.length - 1
          : (current + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
    buttons[index]?.focus();
  }
  runAction(member: Membership, kind: ListingAction['kind']) {
    if (
      this.loading() ||
      this.pendingRecovery() ||
      this.busy() ||
      !this.availableActions(member).some((action) => action.kind === kind)
    )
      return;
    this.closeActions(true);
    if (kind === 'complete') void this.completeMember(member);
    else if (kind === 'edit') void this.editMember(member);
    else this.requestAction(member, kind);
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
    this.open.set(true);
  }
  private resetModal() {
    this.edit.clear();
    this.writeState.set('ready');
    this.writeMessage.set('');
    this.masterCompletion.set(false);
    this.reactivating.set(false);
    this.pendingWrite = null;
    this.closedDraft = null;
    this.draft = blank();
    this.editing.set(false);
    this.completing.set(null);
    this.changing.set(null);
    this.step.set(0);
    this.notice.set('');
    this.error.set('');
    this.key = crypto.randomUUID();
    this.payload = '';
  }
  async completeMember(member: Membership) {
    if (
      !this.manager() ||
      member.role === 'master' ||
      member.state === 'active' ||
      this.loading() ||
      this.pendingRecovery()
    )
      return;
    this.resetModal();
    this.previousMembership = null;
    this.reactivating.set(member.state === 'inactive');
    this.completing.set(member);
    this.draft.role = member.role;
    this.draft.mode = 'complete';
    this.draft.credentialMode = 'existing';
    this.draft.email = member.email || this.person(member.personId)?.email || '';
    this.open.set(true);
    if (member.state === 'inactive') {
      await this.sendWrite({
        kind: 'membership',
        member,
        state: 'pending',
        reason: 'Reativação solicitada para revisão dos dados pelo gestor',
      });
    } else await this.prepareCompletion(member);
  }
  private async prepareCompletion(member: Membership) {
    const generation = this.requestGeneration;
    this.busy.set(true);
    try {
      const profiles = await firstValueFrom(this.api.profiles(member.role));
      if (generation !== this.requestGeneration) return;
      const person = this.person(member.personId);
      if (person) this.fillPerson(person);
      this.draft.email = member.email || person?.email || '';
      const profile = profiles.find((p) => p.personId === member.personId);
      if (profile) this.fillProfile(profile);
      this.completing.set(member);
      this.writeState.set('ready');
      this.writeMessage.set(
        this.reactivating()
          ? 'Vínculo pendente, sem acesso. Revise os dados antes de confirmar a ativação.'
          : 'Revise e conclua os dados deste vínculo pendente.',
      );
    } catch (error) {
      if (generation === this.requestGeneration) {
        this.error.set(errorMessage(error));
        this.pendingWrite = {
          kind: 'membership',
          member,
          state: 'pending',
          reason: 'Retomar revisão do vínculo pendente',
        };
        this.writeState.set('unknown');
        this.writeMessage.set(
          'Os dados de revisão não foram carregados. Confira antes de concluir.',
        );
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
    if (
      this.own
        ? !ownMember
        : !this.manager() || (member.role === 'master' && this.auth.context()?.role !== 'master')
    )
      return;
    const generation = this.requestGeneration;
    this.loading.set(true);
    this.error.set('');
    try {
      const person = this.person(member.personId);
      const profiles = await firstValueFrom(this.api.profiles(member.role));
      if (generation !== this.requestGeneration) return;
      const found = profiles.find((p) => p.personId === member.personId);
      if (!person || !found) {
        if (this.own && member.role === 'master' && ownMember) {
          this.resetModal();
          if (person) this.fillPerson(person);
          this.masterCompletion.set(true);
          this.draft.role = 'master';
          this.draft.credentialMode = 'existing';
          this.draft.email = member.email || this.ownEmail();
          this.open.set(true);
        } else
          this.error.set('Cadastro ou perfil não encontrado. Use a conclusão do vínculo pendente.');
        return;
      }
      const data = await firstValueFrom(
        forkJoin({
          person: this.api.person(person.id),
          profile: this.api.profile(member.role, found.id),
        }),
      );
      if (generation !== this.requestGeneration) return;
      this.resetModal();
      this.edit.open(data.person.data, data.profile.data);
      this.editing.set(true);
      this.fillPerson(data.person.data);
      this.fillProfile(data.profile.data);
      this.open.set(true);
    } catch (e) {
      if (generation === this.requestGeneration) this.error.set(errorMessage(e));
    } finally {
      if (generation === this.requestGeneration) this.loading.set(false);
    }
  }
  private fillPerson(p: Person) {
    const parts = p.name.fullName.split(' ');
    Object.assign(this.draft, {
      email: p.email,
      firstName: parts[0],
      lastName: parts[parts.length - 1],
      middleName: parts.slice(1, -1).join(' '),
      birthday: p.birthday,
      street: p.address.street,
      avenue: p.address.avenue,
      city: p.address.city,
      zip: p.address.zip,
      number: p.address.number,
      addressState: p.address.state,
    });
  }
  private fillProfile(p: Profile) {
    Object.assign(this.draft, {
      role: p.role,
      graduation: p.graduation ?? '',
      academicTitle: p.academicTitle ?? '',
      salaryAmount: p.salary?.amount ?? 0,
      currency: p.salary?.currency ?? 'BRL',
      paymentYear: p.paymentYear ?? 0,
      cnpj: p.cnpj ?? '',
    });
  }
  personInput(): PersonInput {
    return {
      name: {
        firstName: this.draft.firstName,
        ...(this.draft.middleName ? { middleName: this.draft.middleName } : {}),
        lastName: this.draft.lastName,
      },
      address: {
        street: this.draft.street,
        avenue: this.draft.avenue,
        city: this.draft.city,
        zip: this.draft.zip,
        number: Number(this.draft.number),
        state: this.draft.addressState,
      },
      birthday: this.draft.birthday,
    };
  }
  profileInput(): ProfileInput {
    const d = this.draft,
      salary = { amount: Number(d.salaryAmount), currency: d.currency };
    switch (d.role) {
      case 'master':
        return { cnpj: d.cnpj };
      case 'administrator':
        return { graduation: d.graduation, salary };
      case 'teacher':
        return { graduation: d.graduation, academicTitle: d.academicTitle, salary };
      case 'student':
        return { paymentYear: Number(d.paymentYear) };
      case 'worker':
        return { salary };
    }
  }
  reviewEntries(): Array<{ label: string; value: string }> {
    if (this.editing() && this.edit.person && this.edit.profile) {
      const person = personDiff(this.edit.person, {
          ...this.personInput(),
          email: this.draft.email,
        }),
        profile = profileDiff(this.edit.profile, this.profileInput());
      return [
        { label: 'Dados compartilhados alterados', value: this.describe(person) },
        { label: 'Dados específicos alterados', value: this.describe(profile) },
      ];
    }
    const result = [
      { label: 'Papel', value: labels[this.draft.role] },
      {
        label: 'Modalidade',
        value: this.draft.mode === 'partial' ? 'Cadastro parcial' : 'Cadastro completo',
      },
      { label: 'Credencial', value: this.draft.credentialMode === 'new' ? 'Nova' : 'Existente' },
      { label: 'E-mail', value: this.draft.email },
    ];
    if (this.draft.mode === 'complete')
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
        { label: 'Perfil', value: this.describe(this.profileInput()) },
      );
    return result;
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
  nextStep(form: HTMLFormElement) {
    if (!this.locked() && form.reportValidity())
      this.step.update((n) => Math.min(n + 1, this.steps().length - 1));
  }
  previous() {
    if (!this.locked()) this.step.update((n) => Math.max(0, n - 1));
  }
  roleOrModeChanged() {
    this.step.set(0);
    this.draft.initialPassword = '';
  }
  credentialChanged() {
    if (this.draft.credentialMode === 'existing') this.draft.initialPassword = '';
  }
  async submit() {
    if (this.busy() || this.locked()) return;
    const generation = this.requestGeneration;
    this.error.set('');
    if (this.editing()) {
      await this.edit.save({ ...this.personInput(), email: this.draft.email }, this.profileInput());
      if (generation === this.requestGeneration && this.edit.state() === 'success')
        await this.load();
      return;
    }
    if (this.masterCompletion()) {
      if (!this.own || this.auth.context()?.role !== 'master') return;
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
      this.draft.role = completion.role;
      this.draft.mode = 'complete';
      this.draft.credentialMode = 'existing';
      this.draft.initialPassword = '';
      this.draft.email = completion.email || this.draft.email;
      if (completion.state !== 'pending') return;
    }
    const previous = this.previousMembership;
    if (previous) {
      if (!this.manager() || previous.role === 'master' || !previous.email) return;
      this.draft.email = previous.email;
      this.draft.credentialMode = 'existing';
      this.draft.initialPassword = '';
    }
    const input: RegistrationInput = {
      mode: this.draft.mode,
      role: this.draft.role,
      credential: {
        email: this.draft.email.trim().toLowerCase(),
        ...(this.draft.credentialMode === 'new'
          ? { initialPassword: this.draft.initialPassword }
          : {}),
      },
      ...(this.draft.mode === 'complete'
        ? { person: this.personInput(), profile: this.profileInput() }
        : {}),
    };
    const payload = JSON.stringify(input);
    if (payload !== this.payload) {
      this.key = crypto.randomUUID();
      this.payload = payload;
    }
    await this.sendWrite({ kind: 'registration', input, key: this.key });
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
          !['active', 'pending'].includes(result.data.state)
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
          result.data.state !== operation.state
        )
          throw new Error('Resposta sem confirmação válida.');
        if (generation !== this.requestGeneration) return;
        if (operation.state === 'pending') {
          this.pendingWrite = null;
          await this.prepareCompletion(result.data);
          return;
        }
      }
      if (generation !== this.requestGeneration) return;
      await this.confirmWrite(operation, observedState);
    } catch (error) {
      if (generation !== this.requestGeneration) return;
      const status = errorStatus(error);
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
    this.pendingWrite = null;
    this.draft.initialPassword = '';
    this.payload = '';
    this.writeState.set('success');
    const message =
      operation.kind === 'master'
        ? 'Meu perfil concluído. Identidade e vínculo master preservados.'
        : operation.kind === 'membership'
          ? 'Vínculo inativado. Histórico preservado.'
          : (observedState || (operation.input.mode === 'partial' ? 'pending' : 'active')) ===
              'pending'
            ? 'Cadastro parcial concluído. Vínculo pendente, sem acesso.'
            : 'Cadastro concluído. Vínculo ativo.';
    this.writeMessage.set(
      this.previousMembership
        ? message + ' Feche para confirmar separadamente a inativação do vínculo anterior.'
        : message,
    );
    this.notice.set(message);
    if (operation.kind === 'membership') this.action.set(null);
    await this.load();
  }
  async checkWrite() {
    const operation = this.pendingWrite;
    if (!operation || this.busy()) return;
    const generation = this.requestGeneration;
    this.busy.set(true);
    this.writeState.set('checking');
    this.error.set('');
    try {
      const role =
        operation.kind === 'registration'
          ? operation.input.role
          : operation.kind === 'master'
            ? 'master'
            : operation.member.role;
      const data = await firstValueFrom(
        forkJoin({
          people: this.api.people(),
          memberships: this.api.memberships(),
          profiles: this.api.profiles(role),
        }),
      );
      if (generation !== this.requestGeneration) return;
      this.people.set(data.people);
      this.memberships.set(data.memberships);
      if (operation.kind === 'membership') {
        const current = data.memberships.find((m) => m.id === operation.member.id);
        if (!current) throw new Error('Vínculo não encontrado no contexto.');
        if (current.state === operation.state) {
          this.pendingWrite = null;
          if (current.state === 'pending') await this.prepareCompletion(current);
          else await this.confirmWrite(operation);
          return;
        }
        operation.member = current;
      } else {
        const email =
          operation.kind === 'master' ? operation.input.email : operation.input.credential.email;
        const member = data.memberships.find(
          (m) =>
            m.role === role &&
            (m.email || data.people.find((p) => p.id === m.personId)?.email) === email,
        );
        const fixed = this.previousMembership || this.completing();
        if (member && fixed && member.personId !== fixed.personId) {
          this.writeState.set('conflict');
          this.writeMessage.set(
            'A identidade consultada diverge do vínculo original. Nenhuma inativação será liberada.',
          );
          this.pendingWrite = null;
          return;
        }
        const person = data.people.find((p) => p.id === member?.personId);
        const profile = data.profiles.find((p) => p.personId === member?.personId);
        if (
          operation.kind === 'registration' &&
          operation.input.mode === 'partial' &&
          member &&
          member.state !== 'inactive'
        ) {
          await this.confirmWrite(operation, member.state);
          return;
        }
        const expectedPerson =
          operation.kind === 'master' ? operation.input : operation.input.person;
        const expectedProfile = operation.kind === 'master' ? {} : operation.input.profile;
        if (
          member?.state === 'active' &&
          person &&
          profile &&
          expectedPerson &&
          !Object.keys(personDiff(person, expectedPerson)).length &&
          !Object.keys(profileDiff(profile, expectedProfile || {})).length
        ) {
          await this.confirmWrite(operation);
          return;
        }
        if (
          member?.state === 'active' ||
          member?.state === 'inactive' ||
          (person && expectedPerson && Object.keys(personDiff(person, expectedPerson)).length)
        ) {
          this.writeState.set('conflict');
          this.writeMessage.set(
            'Consulta encontrou dados diferentes. Encerre esta operação e revise o registro vigente. Nenhuma escrita foi repetida.',
          );
          this.pendingWrite = null;
          return;
        }
      }
      this.writeState.set('verified');
      this.writeMessage.set(
        'Consulta confirmou a etapa pendente. Retome explicitamente somente esta operação.',
      );
    } catch (error) {
      if (generation === this.requestGeneration) {
        this.writeState.set('unknown');
        this.writeMessage.set(
          'A conferência falhou. O resultado continua desconhecido; nenhuma escrita pode ser repetida.',
        );
        this.error.set(errorMessage(error));
      }
    } finally {
      if (generation === this.requestGeneration) this.busy.set(false);
    }
  }
  async retryWrite() {
    if (this.writeState() === 'verified' && this.pendingWrite && !this.busy())
      await this.sendWrite(this.pendingWrite);
  }
  recover() {
    if (!this.pendingRecovery()) return;
    if (this.pendingWrite?.kind === 'membership' && this.pendingWrite.state === 'inactive') {
      this.action.set(this.pendingWrite.member);
      return;
    }
    if (this.closedDraft) this.draft = structuredClone(this.closedDraft);
    this.open.set(true);
  }
  async changeOwnPassword(form: HTMLFormElement) {
    if (!this.own || this.passwordBusy() || !form.reportValidity()) return;
    if (this.password !== this.passwordConfirmation) {
      this.passwordError.set('A confirmação da nova senha não coincide.');
      return;
    }
    const generation = this.requestGeneration;
    this.passwordBusy.set(true);
    this.passwordError.set('');
    try {
      await firstValueFrom(this.api.changePassword(this.ownEmail(), this.password));
      if (generation !== this.requestGeneration) return;
      this.password = this.passwordConfirmation = '';
      this.endPasswordSession('Senha alterada. Entre novamente com a nova senha.');
    } catch (error) {
      if (generation !== this.requestGeneration) return;
      this.password = this.passwordConfirmation = '';
      if (uncertainResult(errorStatus(error))) {
        this.passwordError.set(
          'Resultado desconhecido. Entre novamente com a nova senha para conferir antes de alterar outra vez.',
        );
        this.endPasswordSession(
          'Resultado da alteração de senha desconhecido. Entre com a nova senha para conferir antes de alterar outra vez.',
        );
      } else this.passwordError.set(errorMessage(error));
    } finally {
      if (generation === this.requestGeneration) this.passwordBusy.set(false);
    }
  }
  private endPasswordSession(message: string) {
    const logout = this.auth.logout();
    const generation = this.auth.generation;
    this.auth.message.set(message);
    logout.subscribe(() => {
      if (generation === this.auth.generation && !this.auth.context())
        this.auth.message.set(message);
    });
    void this.router.navigate(['/login'], { replaceUrl: true });
  }
  async check() {
    await this.edit.check();
    if (this.edit.state() === 'success') await this.load();
  }
  async retry() {
    await this.edit.retry();
    if (this.edit.state() === 'success') await this.load();
  }
  reviewConflict() {
    this.edit.review();
    this.step.set(0);
  }
  close(force = false) {
    this.open.set(false);
    if (
      this.pendingWrite ||
      ['saving', 'checking', 'unknown_result', 'partial_success', 'conflict'].includes(
        this.edit.state(),
      )
    ) {
      this.closedDraft = { ...this.draft, initialPassword: '' };
      this.draft = blank();
      return;
    }
    const previous = this.previousMembership;
    const succeeded = this.writeState() === 'success';
    this.resetModal();
    if (previous && succeeded) {
      this.previousMembership = null;
      this.requestAction(previous, 'inactive');
    }
  }
  trapFocus(event: Event) {
    if (!(event instanceof KeyboardEvent) || event.key !== 'Tab') return;
    const dialog = event.currentTarget as HTMLElement;
    const focusable = Array.from(
      dialog.querySelectorAll<HTMLElement>(
        'button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),a[href]',
      ),
    ).filter((e) => e.offsetParent !== null);
    if (!focusable.length) return;
    const first = focusable[0],
      last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }
  @HostListener('document:keydown.escape') escape() {
    if (this.element.nativeElement.querySelector?.('[popover]:popover-open')) {
      this.closeActions(true);
      return;
    }
    this.close();
    this.action.set(null);
  }
  requestAction(member: Membership, kind: 'inactive' | 'change') {
    if (!this.manager() || member.role === 'master' || this.pendingRecovery()) return;
    this.resetModal();
    this.reason = '';
    this.newRole = 'student';
    this.actionKind.set(kind);
    this.action.set(member);
    this.error.set('');
  }
  async performAction() {
    const member = this.action();
    if (
      !member ||
      this.busy() ||
      !this.reason.trim() ||
      this.writeState() !== 'ready' ||
      this.pendingRecovery()
    )
      return;
    if (this.actionKind() === 'change') {
      const person = this.person(member.personId);
      this.action.set(null);
      this.create();
      this.previousMembership = member;
      this.changing.set(member);
      this.draft.role = this.newRole;
      this.draft.credentialMode = 'existing';
      if (person) this.fillPerson(person);
      this.draft.email = member.email;
      this.notice.set(
        'Adicione o novo papel. A inativação do vínculo anterior exige confirmação separada.',
      );
      return;
    }
    await this.sendWrite({ kind: 'membership', member, state: 'inactive', reason: this.reason });
  }
}
