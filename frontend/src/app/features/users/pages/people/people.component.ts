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
  readonly sharedPersonFixed = computed(() => {
    const member = this.completing();
    return !!member && !!this.person(member.personId);
  });
  readonly busy = signal(false);
  readonly step = signal(0);
  readonly action = signal<Membership | null>(null);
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
          (!this.own || this.person(m.personId)?.email === this.ownEmail()),
      )
      .filter((m) => {
        const p = this.person(m.personId);
        return [p?.name.fullName, p?.email, this.labels[m.role], m.id]
          .join(' ')
          .toLowerCase()
          .includes(this.search().toLowerCase());
      }),
  );
  readonly locked = computed(
    () => this.busy() || !['ready', 'success'].includes(this.edit.state()),
  );
  readonly steps = () =>
    this.editing()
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
      this.people.set([]);
      this.memberships.set([]);
      this.open.set(false);
      this.action.set(null);
      this.draft = blank();
      this.reason = '';
      this.payload = '';
      this.busy.set(false);
      this.loading.set(false);
    });
  }
  changeContext() {
    this.auth.logout().subscribe();
    void this.router.navigate(['/login'], { replaceUrl: true });
  }
  ngAfterViewChecked() {
    const dialog = this.element.nativeElement.querySelector<HTMLElement>('.modal');
    if (dialog && dialog !== this.focusedDialog) {
      this.opener = document.activeElement as HTMLElement;
      this.focusedDialog = dialog;
      dialog
        .querySelector<HTMLElement>(
          'button:not(:disabled),input:not(:disabled),select:not(:disabled)',
        )
        ?.focus({ preventScroll: true });
    } else if (!dialog && this.focusedDialog) {
      this.focusedDialog = null;
      this.opener?.focus({ preventScroll: true });
      this.opener = null;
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
      if (generation === this.requestGeneration) this.error.set(errorMessage(e));
    } finally {
      if (generation === this.requestGeneration) this.loading.set(false);
    }
  }
  create() {
    if (!this.manager()) return;
    this.previousMembership = null;
    this.resetModal();
    this.open.set(true);
  }
  private resetModal() {
    this.edit.clear();
    this.draft = blank();
    this.editing.set(false);
    this.completing.set(null);
    this.step.set(0);
    this.notice.set('');
    this.error.set('');
    this.key = crypto.randomUUID();
    this.payload = '';
  }
  async completeMember(member: Membership) {
    if (!this.manager() || member.role === 'master' || member.state === 'active' || this.loading())
      return;
    const generation = this.requestGeneration;
    this.loading.set(true);
    this.error.set('');
    try {
      const person = this.person(member.personId);
      const profiles = await firstValueFrom(this.api.profiles(member.role));
      if (generation !== this.requestGeneration) return;
      this.resetModal();
      this.previousMembership = null;
      this.completing.set(member);
      this.draft.role = member.role;
      this.draft.mode = 'complete';
      this.draft.credentialMode = 'existing';
      if (person) this.fillPerson(person);
      const profile = profiles.find((p) => p.personId === member.personId);
      if (profile) this.fillProfile(profile);
      this.open.set(true);
    } catch (e) {
      if (generation === this.requestGeneration) this.error.set(errorMessage(e));
    } finally {
      if (generation === this.requestGeneration) this.loading.set(false);
    }
  }
  async editMember(member: Membership) {
    if (this.loading()) return;
    const generation = this.requestGeneration;
    this.loading.set(true);
    this.error.set('');
    try {
      const person = this.person(member.personId);
      if (!person) {
        this.resetModal();
        this.draft.role = member.role;
        this.draft.credentialMode = 'existing';
        this.open.set(true);
        return;
      }
      const profiles = await firstValueFrom(this.api.profiles(member.role));
      if (generation !== this.requestGeneration) return;
      const found = profiles.find((p) => p.personId === member.personId);
      if (!found) {
        this.resetModal();
        this.fillPerson(person);
        this.draft.role = member.role;
        this.draft.credentialMode = 'existing';
        this.open.set(true);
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
    if (this.draft.role === 'master') return;
    const completion = this.completing();
    if (completion) {
      if (!this.manager() || completion.role === 'master') return;
      this.draft.role = completion.role;
      this.draft.mode = 'complete';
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
    this.busy.set(true);
    try {
      const result = await firstValueFrom(this.api.register(input, this.key));
      if (generation !== this.requestGeneration) return;
      this.draft.initialPassword = '';
      this.payload = '';
      this.open.set(false);
      if (this.previousMembership) {
        this.action.set(this.previousMembership);
        this.actionKind.set('inactive');
        this.previousMembership = null;
        this.notice.set(
          'Novo papel adicionado. Confirme separadamente a inativação do vínculo anterior.',
        );
      } else
        this.notice.set(
          result.data.state === 'pending'
            ? 'Cadastro parcial concluído. Vínculo pendente, sem acesso.'
            : 'Cadastro concluído. Vínculo ativo.',
        );
      await this.load();
    } catch (e) {
      if (generation === this.requestGeneration) this.error.set(errorMessage(e));
    } finally {
      if (generation === this.requestGeneration) this.busy.set(false);
    }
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
    if (this.busy() || this.edit.state() === 'saving' || this.edit.state() === 'checking') return;
    if (this.locked() && !force) return;
    this.open.set(false);
    this.edit.clear();
    this.completing.set(null);
    this.draft = blank();
    this.payload = '';
  }
  trapFocus(event: Event) {
    if (!(event instanceof KeyboardEvent)) return;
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
    this.close();
    this.action.set(null);
  }
  requestAction(member: Membership, kind: 'inactive' | 'change') {
    if (!this.manager() || member.role === 'master') return;
    this.reason = '';
    this.newRole = 'student';
    this.actionKind.set(kind);
    this.action.set(member);
    this.error.set('');
  }
  async performAction() {
    const member = this.action();
    if (!member || this.busy() || !this.reason.trim()) return;
    if (this.actionKind() === 'change') {
      const person = this.person(member.personId);
      this.action.set(null);
      this.create();
      this.previousMembership = member;
      this.draft.role = this.newRole;
      this.draft.credentialMode = 'existing';
      if (person) this.fillPerson(person);
      this.notice.set(
        'Adicione o novo papel. A inativação do vínculo anterior exige confirmação separada.',
      );
      return;
    }
    const generation = this.requestGeneration;
    this.busy.set(true);
    try {
      await firstValueFrom(this.api.membership(member.id, 'inactive', this.reason, member.version));
      if (generation !== this.requestGeneration) return;
      this.action.set(null);
      this.notice.set('Vínculo inativado. Histórico preservado.');
      await this.load();
    } catch (e) {
      if (generation === this.requestGeneration) this.error.set(errorMessage(e));
    } finally {
      if (generation === this.requestGeneration) this.busy.set(false);
    }
  }
}
