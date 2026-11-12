import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import {
  FormControl,
  FormGroup,
  ReactiveFormsModule,
  ValidatorFn,
  Validators,
} from '@angular/forms';
import { ContextBadgeComponent } from '../../shared/ui/context-badge/context-badge.component';
import {
  PresentationState,
  StateBannerComponent,
} from '../../shared/ui/state-banner/state-banner.component';
import { RecordListComponent } from '../../shared/ui/record-list/record-list.component';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { HttpErrorResponse } from '@angular/common/http';
import { Subscription } from 'rxjs';
import { AuthService } from '../../core/services/auth.service';
import { ApiError } from '../../core/interceptors/api-error.interceptor';
import {
  AcademicPeriod,
  AcademicRow,
  AcademicViewApi,
  InvalidAcademicResponse,
  civilDate,
} from './academic-view-api.service';

const civilDateValidator: ValidatorFn = (control) =>
  typeof control.value === 'string' && civilDate(control.value) ? null : { civilDate: true };
const orderedPeriod: ValidatorFn = (control) => {
  const from: unknown = control.get('dateFrom')?.value;
  const to: unknown = control.get('dateTo')?.value;
  return typeof from === 'string' && typeof to === 'string' && from > to
    ? { periodOrder: true }
    : null;
};

type State =
  | 'ready'
  | 'loading'
  | 'result'
  | 'empty'
  | 'invalid'
  | 'denied'
  | 'expired'
  | 'conflict'
  | 'error'
  | 'unknown';
@Component({
  selector: 'app-academic-view',
  standalone: true,
  imports: [ReactiveFormsModule, ContextBadgeComponent, StateBannerComponent, RecordListComponent],
  templateUrl: './academic-view.component.html',
  styleUrl: './academic-view.component.scss',
})
export class AcademicViewComponent {
  private readonly api = inject(AcademicViewApi);
  readonly auth = inject(AuthService);
  readonly allowed = computed(() =>
    ['master', 'administrator', 'teacher', 'student'].includes(this.auth.context()?.role ?? ''),
  );
  readonly rows = signal<AcademicRow[]>([]);
  readonly next = signal<string | null>(null);
  readonly state = signal<State>('ready');
  readonly message = signal('Informe o início e o fim do período para consultar.');
  readonly form = new FormGroup(
    {
      dateFrom: new FormControl('', {
        nonNullable: true,
        validators: [Validators.required, civilDateValidator],
      }),
      dateTo: new FormControl('', {
        nonNullable: true,
        validators: [Validators.required, civilDateValidator],
      }),
    },
    { validators: orderedPeriod },
  );
  readonly presentation = computed<PresentationState>(() => {
    const state = this.state();
    return state === 'result' ? 'ready' : state === 'invalid' ? 'error' : state;
  });
  private request?: Subscription;
  private revision = 0;
  private period: AcademicPeriod | null = null;
  constructor() {
    const destroy = inject(DestroyRef);
    this.auth.contextChanged.pipe(takeUntilDestroyed(destroy)).subscribe(() => {
      this.reset();
      this.form.reset(undefined, { emitEvent: false });
      this.state.set('expired');
      this.message.set('O contexto foi encerrado. Entre novamente ou consulte no contexto atual.');
    });
    this.form.valueChanges.pipe(takeUntilDestroyed(destroy)).subscribe(() => this.changeDates());
    destroy.onDestroy(() => this.reset());
  }
  changeDates() {
    this.reset();
    this.state.set('ready');
    this.message.set('Período alterado. Consulte novamente para atualizar o recorte.');
  }
  consult() {
    this.reset();
    if (!this.allowed()) {
      this.state.set(this.auth.context() ? 'denied' : 'expired');
      this.message.set(
        this.auth.context()
          ? 'Consulta não permitida neste contexto.'
          : 'Sua sessão terminou. Entre novamente.',
      );
      return;
    }
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      this.state.set('invalid');
      this.message.set('Informe datas válidas; o início deve ser anterior ou igual ao fim.');
      return;
    }
    this.period = this.form.getRawValue();
    this.load();
  }
  nextPage() {
    if (this.state() === 'loading' || !this.next() || !this.period || !this.allowed()) return;
    const cursor = this.next()!;
    this.load(cursor);
  }
  private reset() {
    this.revision++;
    this.request?.unsubscribe();
    this.request = undefined;
    this.rows.set([]);
    this.next.set(null);
    this.period = null;
  }
  private load(cursor?: string) {
    if (!this.period) return;
    const revision = ++this.revision;
    const generation = this.auth.generation;
    const context = this.auth.context();
    this.request?.unsubscribe();
    this.rows.set([]);
    this.next.set(null);
    this.state.set('loading');
    this.message.set('Consultando o recorte autorizado…');
    const current = () =>
      revision === this.revision &&
      generation === this.auth.generation &&
      context?.organizationId === this.auth.context()?.organizationId &&
      context?.role === this.auth.context()?.role;
    this.request = this.api.query(this.period, cursor).subscribe({
      next: (page) => {
        if (!current()) return;
        this.rows.set(page.data);
        this.next.set(page.page.next);
        this.state.set(page.data.length ? 'result' : 'empty');
        this.message.set(
          page.data.length
            ? 'Página consultada no seu recorte autorizado.'
            : 'Nenhum resultado para o recorte autorizado.',
        );
      },
      error: (error: unknown) => {
        if (!current()) return;
        this.rows.set([]);
        this.next.set(null);
        this.period = null;
        const status =
          error instanceof ApiError
            ? error.envelope.statusCode
            : error instanceof HttpErrorResponse
              ? error.status
              : 0;
        if (status === 401) {
          this.state.set('expired');
          this.message.set('Sua sessão terminou. Entre novamente.');
        } else if (status === 403 || status === 404) {
          this.state.set('denied');
          this.message.set('Consulta não permitida ou recurso indisponível neste contexto.');
        } else if (status === 409) {
          this.state.set('conflict');
          this.message.set(
            'Os dados ou a atuação mudaram. Consulte novamente para reiniciar a paginação.',
          );
        } else if (error instanceof InvalidAcademicResponse) {
          this.state.set('unknown');
          this.message.set('Não foi possível reconhecer a resposta. Consulte novamente.');
        } else {
          this.state.set('error');
          this.message.set(
            'Não foi possível concluir a consulta. Confira o período e consulte novamente.',
          );
        }
      },
    });
  }
}
