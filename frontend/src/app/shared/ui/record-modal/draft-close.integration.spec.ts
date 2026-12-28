import { HttpClient, provideHttpClient, withInterceptors, withXhr } from '@angular/common/http';
import {
  HttpTestingController,
  TestRequest,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { Component, inject, signal, ChangeDetectionStrategy } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { provideRouter } from '@angular/router';
import { ApiError, apiErrorInterceptor } from '../../../core/interceptors/api-error.interceptor';
import { authInterceptor } from '../../../core/interceptors/auth.interceptor';
import { baseUrlInterceptor } from '../../../core/interceptors/base-url.interceptor';
import { AuthService, SessionResponse } from '../../../core/services/auth.service';
import { API_BASE_URL } from '../../../core/tokens/api-base-url.token';
import { PeopleApi, Person } from '../../../features/users/data-access/people-api.service';
import { PresentationState } from '../state-banner/state-banner.component';
import { DraftCloseState } from './draft-close.state';
import { RecordModalComponent } from './record-modal.component';

const origin = 'https://escola.example.test';
const personId = '537c7dd5-5c4e-4273-ac68-9914fc9b0000';
const personUrl = `${origin}/api/v1/people/${personId}`;
const otherPersonId = '537c7dd5-5c4e-4273-ac68-9914fc9b0001';
const receiptId = '9914fc9b-62de-4e5d-a8bd-5e90103d9f80';
const receiptPath = `/api/v1/operation-receipts/${receiptId}`;
const requestId = 'a0db1c83-49e3-43bf-bbae-bd1d84b938a0';
const person: Person = {
  id: personId,
  name: { fullName: 'Ana Martins', shortName: 'Ana' },
  email: 'ana@example.test',
  birthday: '1990-01-30',
  address: {
    street: 'Rua Escola',
    avenue: 'Centro',
    city: 'São Paulo',
    zip: '01001000',
    number: 12,
    state: 'SP',
  },
  state: 'active',
  version: 1,
};
const session: SessionResponse = {
  accessToken: 'synthetic-access',
  expiresIn: 300,
  context: { organizationId: 'dc2dc7e9-eeb0-427d-b5fe-7977867f664e', role: 'administrator' },
};

function reject(
  request: TestRequest,
  status: number,
  statusText: string,
  code: string,
  message: string,
): void {
  request.flush(
    { error: { code, message, requestId } },
    { status, statusText, headers: { 'X-Request-Id': requestId, 'Cache-Control': 'no-store' } },
  );
}

@Component({
  selector: 'app-draft-close-consumer',
  imports: [RecordModalComponent, ReactiveFormsModule],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `
    <h1 #fallback tabindex="-1">Pessoas</h1>
    @if (canEdit()) {
      <button class="opener" type="button" (click)="open()">Editar</button>
    }
    <app-record-modal
      #modal
      identity="person-edit"
      title="Editar pessoa"
      context="Escola sintética"
      variant="wizard"
      [opened]="opened()"
      [draftChanged]="opened() && comparison.hasChanges(value(), editedAfterSubmission())"
      [fallbackFocus]="fallback"
      [state]="state()"
      [message]="message()"
      [recoveryLabel]="state() === 'unknown' || state() === 'conflict' ? 'Consultar situação' : ''"
      (recoveryRequested)="checkPerson()"
      (closeRequested)="opened.set(false)"
      (closed)="clearDraft()"
    >
      <p modalSteps>Etapa {{ step() }} de 2</p>
      @if (comparison.baselinePending()) {
        <p role="status">Atualização do registro pendente.</p>
      }
      <form [formGroup]="form" (submit)="$event.preventDefault()">
        @if (step() === 1) {
          <label>Nome <input data-modal-initial-focus formControlName="name" /></label>
          <button class="next" type="button" (click)="step.set(2)">Continuar</button>
        } @else {
          <label>
            Cidade
            <input
              data-modal-initial-focus
              formControlName="city"
              [attr.aria-invalid]="cityInvalid() ? 'true' : null"
              [attr.aria-describedby]="cityInvalid() ? 'city-required' : null"
            />
          </label>
          @if (form.controls.city.value) {
            <label>Número <input type="number" formControlName="number" /></label>
          }
        }
      </form>
      @if (cityInvalid()) {
        <p modalValidation id="city-required" role="alert">Informe a cidade.</p>
      }
      <button modalActions class="cancel-wizard" type="button" (click)="modal.requestClose()">
        Cancelar
      </button>
      <button
        modalActions
        class="save"
        type="button"
        [disabled]="state() === 'loading' || state() === 'unknown' || state() === 'conflict'"
        (click)="save()"
      >
        Salvar
      </button>
    </app-record-modal>
    @if (pendingReceipt()) {
      <button class="receipt" type="button" (click)="checkReceipt()">Consultar recibo</button>
      @if (receiptNotice()) {
        <p class="receipt-notice" role="status">{{ receiptNotice() }}</p>
      }
    }
  `,
})
class DraftCloseConsumer {
  private readonly api = inject(PeopleApi);
  private readonly http = inject(HttpClient);
  private readonly auth = inject(AuthService);
  private current = person;
  private flow = Symbol();
  private submittedOperation: symbol | null = null;
  private confirmedOperation: symbol | null = null;
  readonly form = new FormGroup({
    name: new FormControl('', { nonNullable: true }),
    city: new FormControl('', { nonNullable: true, validators: Validators.required }),
    number: new FormControl<number | null>(null),
  });
  readonly comparison = new DraftCloseState();
  readonly canEdit = signal(true);
  readonly opened = signal(false);
  readonly step = signal(1);
  readonly state = signal<PresentationState>('ready');
  readonly message = signal('');
  readonly pendingReceipt = signal<string | null>(null);
  readonly receiptNotice = signal('');
  readonly validated = signal(false);
  private saved = false;
  private readonly editRevision = signal(0);
  private submittedRevision = 0;

  constructor() {
    this.form.valueChanges.pipe(takeUntilDestroyed()).subscribe(() => {
      this.editRevision.update((revision) => revision + 1);
      if (this.saved) {
        this.saved = false;
        this.message.set('');
      }
    });
    this.auth.contextChanged.pipe(takeUntilDestroyed()).subscribe(() => this.revokeEdit());
  }

  value() {
    const { name, city, number } = this.form.getRawValue();
    return { name: name.trim(), address: { city: city.trim(), number } };
  }

  private confirmedValue(record: Person) {
    return {
      name: record.name.fullName.trim(),
      address: { city: record.address.city.trim(), number: record.address.number },
    };
  }

  editedAfterSubmission(): boolean {
    return this.editRevision() > this.submittedRevision;
  }

  resume(): void {
    this.open(this.current, this.flow);
  }

  open(record = this.current, flow = Symbol()): void {
    if (flow !== this.flow || record.id !== this.current.id) {
      this.submittedOperation = null;
      this.submittedRevision = this.editRevision();
    }
    this.flow = flow;
    this.current = record;
    this.form.setValue({
      name: this.current.name.fullName,
      city: this.current.address.city,
      number: this.current.address.number,
    }, { emitEvent: false });
    this.comparison.captureBaseline(this.confirmedValue(this.current));
    this.opened.set(true);
  }

  cityInvalid(): boolean {
    return this.validated() && this.form.controls.city.invalid;
  }

  clearDraft(): void {
    this.saved = false;
    this.validated.set(false);
    this.form.reset(undefined, { emitEvent: false });
    this.comparison.clear();
    this.step.set(1);
    this.state.set('ready');
    this.message.set('');
  }

  revokeEdit(): void {
    this.submittedOperation = null;
    this.flow = Symbol();
    this.canEdit.set(false);
    this.opened.set(false);
    this.pendingReceipt.set(null);
    this.receiptNotice.set('');
    this.clearDraft();
  }

  save(): void {
    this.validated.set(true);
    if (this.form.invalid) return;
    const { name, address } = this.value();
    const [firstName, ...lastNames] = name.split(' ');
    const target = this.current.id;
    const flow = this.flow;
    const operation = Symbol();
    this.submittedOperation = operation;
    this.submittedRevision = this.editRevision();
    this.state.set('loading');
    this.api
      .patchPerson(
        this.current.id,
        {
          name: { firstName, lastName: lastNames.join(' ') },
          address: { ...this.current.address, ...address, number: address.number ?? 0 },
        },
        this.current.version,
      )
      .subscribe({
        next: ({ data }) => {
          if (!this.isCurrentEditor(target, flow, operation)) return;
          this.current = data;
          this.comparison.captureBaseline({ name, address });
          this.state.set('ready');
          this.saved = !this.comparison.hasChanges(this.value());
          this.message.set('Registro salvo.');
        },
        error: (error: ApiError) => {
          if (!this.isCurrentEditor(target, flow, operation)) return;
          const { statusCode, body } = error.envelope;
          if (statusCode === 403) {
            this.revokeEdit();
            return;
          }
          this.state.set(statusCode === 0 ? 'unknown' : statusCode === 409 ? 'conflict' : 'error');
          this.message.set(body.message);
        },
      });
  }

  private isCurrentEditor(target: string, flow: symbol, operation: symbol | null): boolean {
    return this.opened() && target === this.current.id &&
      flow === this.flow && operation === this.submittedOperation;
  }

  confirmOriginal(): void {
    this.confirmedOperation = this.submittedOperation;
    this.message.set('Operação original confirmada.');
  }

  checkPerson(): void {
    const target = this.current.id;
    const flow = this.flow;
    const operation = this.submittedOperation;
    this.api.person(target).subscribe({
      next: ({ data }) => {
        if (!this.isCurrentEditor(target, flow, operation)) return;
        this.current = data;
        const confirmed = operation !== null && this.confirmedOperation === operation;
        if (confirmed || this.state() === 'conflict') {
          this.comparison.captureBaseline(this.confirmedValue(data));
          this.state.set('ready');
          if (!confirmed) this.message.set('');
        }
      },
      error: (error: ApiError) => {
        if (!this.isCurrentEditor(target, flow, operation)) return;
        if (error.envelope.statusCode === 403) this.revokeEdit();
        else if (operation !== null && this.confirmedOperation === operation) {
          this.comparison.markBaselinePending();
        }
      },
    });
  }

  checkReceipt(): void {
    const receipt = this.pendingReceipt();
    if (!receipt || !this.canEdit()) return;
    this.http.get(`/api/v1/operation-receipts/${receipt}`).subscribe({
      error: (error: ApiError) => {
        if (this.canEdit() && this.pendingReceipt() === receipt) {
          this.receiptNotice.set(error.envelope.body.message);
        }
      },
    });
  }
}

describe('FEAT-017 F04 — local draft closure on the shared Angular dialog', () => {
  let fixture: ComponentFixture<DraftCloseConsumer>;
  let consumer: DraftCloseConsumer;
  let http: HttpTestingController;
  let auth: AuthService;

  function element<T extends HTMLElement>(selector: string): T {
    return fixture.nativeElement.querySelector(selector) as T;
  }

  async function render(): Promise<void> {
    fixture.detectChanges();
    await fixture.whenStable();
    await new Promise<void>((resolve) => setTimeout(resolve));
    fixture.detectChanges();
    await fixture.whenStable();
  }

  async function click(selector: string): Promise<void> {
    const button = element<HTMLButtonElement>(selector);
    button.focus();
    button.click();
    await render();
  }

  function change(selector: string, value: string): void {
    const field = element<HTMLInputElement>(selector);
    field.focus();
    field.value = value;
    field.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function escape(selector: string): void {
    const event = new Event('cancel', { cancelable: true });
    element<HTMLDialogElement>(selector).dispatchEvent(event);
    expect(event.defaultPrevented).toBeTrue();
  }

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [DraftCloseConsumer],
      providers: [
        provideRouter([{ path: 'login', component: DraftCloseConsumer }]),
        provideHttpClient(
          withXhr(),
          withInterceptors([baseUrlInterceptor, apiErrorInterceptor, authInterceptor]),
        ),
        provideHttpClientTesting(),
        { provide: API_BASE_URL, useValue: origin },
      ],
    }).compileComponents();
    auth = TestBed.inject(AuthService);
    auth.setSession(session);
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(DraftCloseConsumer);
    consumer = fixture.componentInstance;
    await render();
    await click('.opener');
  });

  afterEach(() => {
    http.verify();
    fixture.destroy();
  });

  describe('PRD', () => {
    it('AC-003: starts at the marked field and wraps Tab in the active dialog only', async () => {
      const input = element('[formControlName=name]');
      const close = element('.close-button');
      const save = element('.save');
      expect(document.activeElement).toBe(input);

      function tabFrom(from: HTMLElement, shiftKey: boolean, expected: HTMLElement): void {
        from.focus();
        const event = new KeyboardEvent('keydown', {
          key: 'Tab', shiftKey, bubbles: true, cancelable: true,
        });
        from.dispatchEvent(event);
        expect(event.defaultPrevented).toBeTrue();
        expect(document.activeElement).toBe(expected);
      }

      tabFrom(save, false, close);
      tabFrom(close, true, save);
      change('[formControlName=name]', 'Nome revisado');
      await render();
      escape('dialog.record-modal');
      await render();
      const keep = element('.keep-editing');
      const discard = element('.danger');
      expect(document.activeElement).toBe(keep);
      tabFrom(keep, true, discard);
      tabFrom(discard, false, keep);
      escape('app-discard-confirmation dialog');
      await render();
      expect(document.activeElement).toBe(input);
    });

    it('AC-001: displays field validation and confirmed failure within the current wizard step', async () => {
      await click('.next');
      change('[formControlName=city]', '');
      await click('.save');
      const dialog = element('dialog.record-modal');
      const city = element<HTMLInputElement>('[formControlName=city]');
      expect(city.getAttribute('aria-invalid')).toBe('true');
      expect(dialog.querySelector('#city-required')?.textContent).toBe('Informe a cidade.');
      http.expectNone(personUrl);

      change('[formControlName=city]', 'Recife');
      await click('.save');
      expect(city.getAttribute('aria-invalid')).toBeNull();
      reject(http.expectOne({ method: 'PATCH', url: personUrl }),
        400, 'Bad Request', 'INVALID_INPUT', 'Revise os dados enviados.');
      await render();
      expect(dialog.querySelector('[role=alert]')?.textContent).toContain('Revise os dados enviados.');
      await click('.cancel-wizard');
      await click('.keep-editing');
      expect(consumer.step()).toBe(2);
      expect(city.value).toBe('Recife');
      expect(dialog.matches(':modal')).toBeTrue();
    });

    it('AC-003: keeps a confirmed success until a new edit creates a draft', async () => {
      change('[formControlName=name]', 'Ana Martins Costa');
      await click('.save');
      http.expectOne({ method: 'PATCH', url: personUrl }).flush({
        data: { ...person, name: { ...person.name, fullName: 'Ana Martins Costa' }, version: 2 },
        meta: { version: 2 },
      });
      await render();
      expect(element('dialog[open] [role=status]').textContent).toContain('Registro salvo.');
      change('[formControlName=name]', 'Ana Martins Lima');
      await render();
      expect(element('dialog[open]').textContent).not.toContain('Registro salvo.');
      await click('.close-button');
      expect(element<HTMLDialogElement>('app-discard-confirmation dialog').open).toBeTrue();
    });

    for (const finalName of ['Nome posterior', 'Nome enviado']) {
      it(`AC-001: compara "${finalName}" com a base confirmada do envio`, async () => {
        change('[formControlName=name]', 'Nome enviado');
        await click('.save');
        const write = http.expectOne({ method: 'PATCH', url: personUrl });
        change('[formControlName=name]', 'Nome posterior');
        change('[formControlName=name]', finalName);
        write.flush({ data: { ...person, name: { ...person.name, fullName: 'Nome enviado' }, version: 2 } });
        await render();
        expect(element<HTMLInputElement>('[formControlName=name]').value).toBe(finalName);
        await click('.close-button');
        const dirty = finalName !== 'Nome enviado';
        expect(element<HTMLDialogElement>('dialog.record-modal').open).toBe(dirty);
        expect(element<HTMLDialogElement>('app-discard-confirmation dialog').open).toBe(dirty);
      });
    }

    it('AC-001: conserva edição posterior em base provisória e recalcula pela leitura atual', async () => {
      change('[formControlName=name]', 'Nome enviado');
      await click('.save');
      const write = http.expectOne({ method: 'PATCH', url: personUrl });
      change('[formControlName=name]', person.name.fullName);
      write.error(new ProgressEvent('error'));
      await render();
      consumer.confirmOriginal();
      await render();
      await click('app-state-banner button');
      reject(http.expectOne({ method: 'GET', url: personUrl }),
        503, 'Service Unavailable', 'UNAVAILABLE', 'Consulta indisponível.');
      await render();
      expect(element('dialog[open]').textContent).toContain('Atualização do registro pendente.');
      await click('.close-button');
      expect(element<HTMLDialogElement>('app-discard-confirmation dialog').open).toBeTrue();
      await click('.keep-editing');
      await click('app-state-banner button');
      http.expectOne({ method: 'GET', url: personUrl }).flush({
        data: { ...person, version: 3 },
        meta: { version: 3 },
      });
      await render();
      expect(element('dialog[open]').textContent).not.toContain('Atualização do registro pendente.');
      expect(element<HTMLInputElement>('[formControlName=name]').value).toBe(person.name.fullName);
      await click('.close-button');
      expect(element<HTMLDialogElement>('dialog.record-modal').open).toBeFalse();
    });

    it('AC-001: reabre o mesmo alvo e compara a edição posterior com a leitura corrente', async () => {
      change('[formControlName=name]', 'Nome enviado');
      await click('.save');
      http.expectOne({ method: 'PATCH', url: personUrl }).error(new ProgressEvent('error'));
      await render();
      await click('.close-button');
      await click('.danger');
      consumer.resume();
      await render();
      change('[formControlName=name]', 'Nome autorizado atual');
      consumer.state.set('unknown');
      consumer.confirmOriginal();
      await render();
      await click('app-state-banner button');
      http.expectOne({ method: 'GET', url: personUrl }).flush({
        data: { ...person, name: { ...person.name, fullName: 'Nome autorizado atual' }, version: 3 },
        meta: { version: 3 },
      });
      await render();
      expect(element<HTMLInputElement>('[formControlName=name]').value).toBe('Nome autorizado atual');
      await click('.close-button');
      expect(element<HTMLDialogElement>('dialog.record-modal').open).toBeFalse();
      http.expectNone((request) => request.method !== 'GET');
    });

    it('AC-001/003: perda de acesso durante releitura fecha o editor e o descarte', async () => {
      change('[formControlName=name]', 'Edição posterior');
      consumer.pendingReceipt.set(receiptId);
      consumer.state.set('unknown');
      consumer.message.set('Consultar situação da operação original.');
      await render();
      await click('app-state-banner button');
      const read = http.expectOne({ method: 'GET', url: personUrl });
      await click('.close-button');
      expect(element('app-discard-confirmation dialog[open]')).not.toBeNull();
      reject(read, 403, 'Forbidden', 'FORBIDDEN', 'Acesso ao alvo retirado.');
      await render();
      expect(element('dialog[open]')).toBeNull();
      expect(element('.receipt')).toBeNull();
      expect(consumer.form.controls.name.value).toBe('');
      expect(document.activeElement).toBe(element('h1'));
    });

    for (const response of [200, 400, 403, 409]) {
      it(`AC-001: desfecho ${response} de X preserva editor, foco e descarte de Y`, async () => {
        change('[formControlName=name]', 'Mesmo valor B');
        await click('.save');
        const write = http.expectOne({ method: 'PATCH', url: personUrl });
        await click('.close-button');
        await click('.danger');
        consumer.open({ ...person, id: otherPersonId });
        await render();
        change('[formControlName=name]', 'Mesmo valor B');
        consumer.message.set('Feedback de Y');
        await render();
        escape('dialog.record-modal');
        await render();
        if (response === 200) {
          write.flush({ data: { ...person, name: { ...person.name, fullName: 'Mesmo valor B' } } });
        } else {
          reject(write, response, 'Rejected', 'REJECTED', 'Resultado de X.');
        }
        await render();
        expect(element<HTMLInputElement>('[formControlName=name]').value).toBe('Mesmo valor B');
        expect(consumer.comparison.hasChanges(consumer.value())).toBeTrue();
        expect(consumer.message()).toBe('Feedback de Y');
        expect(element<HTMLDialogElement>('app-discard-confirmation dialog').open).toBeTrue();
        expect(document.activeElement).toBe(element('.keep-editing'));
        http.expectNone((request) => request.method !== 'GET');
      });
    }

    it('AC-001: ignora resultado de outro fluxo ao reabrir o mesmo alvo', async () => {
      change('[formControlName=name]', 'Mesmo valor B');
      await click('.save');
      const write = http.expectOne({ method: 'PATCH', url: personUrl });
      await click('.close-button');
      await click('.danger');
      await click('.opener');
      change('[formControlName=name]', 'Mesmo valor B');
      await render();
      write.flush({
        data: { ...person, name: { ...person.name, fullName: 'Mesmo valor B' }, version: 2 },
      });
      await render();
      expect(consumer.message()).toBe('');
      expect(document.activeElement).toBe(element('[formControlName=name]'));
      await click('.close-button');
      expect(element<HTMLDialogElement>('app-discard-confirmation dialog').open).toBeTrue();
    });

    it('AC-001: informa a falha do envio anterior e só envia o valor atual mediante confirmação', async () => {
      await click('.next');
      change('[formControlName=city]', 'Cidade enviada');
      await click('.save');
      const first = http.expectOne({ method: 'PATCH', url: personUrl });
      change('[formControlName=city]', 'Recife');
      reject(first, 400, 'Bad Request', 'INVALID_INPUT', 'A cidade enviada foi recusada.');
      await render();
      expect(element('dialog[open] [role=alert]').textContent).toContain('A cidade enviada foi recusada.');
      expect(element('[formControlName=city]').getAttribute('aria-invalid')).toBeNull();
      expect(element<HTMLInputElement>('[formControlName=city]').value).toBe('Recife');
      http.expectNone(personUrl);
      await click('.save');
      const next = http.expectOne({ method: 'PATCH', url: personUrl });
      expect(next.request.body.address.city).toBe('Recife');
      next.flush({ data: { ...person, address: { ...person.address, city: 'Recife' }, version: 2 } });
      await render();
    });

    it('AC-R12-001-01/02/03: guards all three close intents and preserves wizard values and focus until discard', async () => {
      change('[formControlName=name]', 'Ana Martins Costa');
      await click('.next');
      change('[formControlName=city]', 'Recife');
      await click('.close-button');
      const confirmation = element<HTMLDialogElement>('app-discard-confirmation dialog');
      expect(confirmation.matches(':modal')).toBeTrue();
      expect(confirmation.textContent).toContain('Um pedido já enviado não é cancelado.');
      expect(document.activeElement).toBe(element('app-discard-confirmation .keep-editing'));
      await click('app-discard-confirmation .keep-editing');
      expect(document.activeElement).toBe(element('.close-button'));

      await click('.cancel-wizard');
      expect(confirmation.open).toBeTrue();
      escape('app-discard-confirmation dialog');
      await render();
      expect(confirmation.open).toBeFalse();
      expect(document.activeElement).toBe(element('.cancel-wizard'));
      expect(consumer.step()).toBe(2);
      expect(consumer.form.getRawValue()).toEqual({
        name: 'Ana Martins Costa',
        city: 'Recife',
        number: 12,
      });

      escape('dialog.record-modal');
      await render();
      expect(confirmation.open).toBeTrue();
      await click('app-discard-confirmation .danger');
      expect(element<HTMLDialogElement>('dialog.record-modal').open).toBeFalse();
      expect(document.activeElement).toBe(element('.opener'));
      await click('.opener');
      expect(consumer.step()).toBe(1);
      expect(consumer.form.controls.name.value).toBe('Ana Martins');
      http.expectNone(personUrl);
    });

    it('AC-R12-001-04: accepts normalized return to baseline and updates it on confirmed success', async () => {
      change('[formControlName=name]', 'Name edited');
      change('[formControlName=name]', ' Ana Martins ');
      await click('.close-button');
      expect(element<HTMLDialogElement>('app-discard-confirmation dialog').open).toBeFalse();
      await click('.opener');
      change('[formControlName=name]', 'Ana Martins Costa');
      await click('.save');
      const request = http.expectOne({ method: 'PATCH', url: personUrl });
      expect(request.request.headers.get('If-Match')).toBe('"1"');
      expect(request.request.headers.get('Authorization')).toBe('Bearer synthetic-access');
      expect(request.request.headers.get('Content-Type')).toBe('application/merge-patch+json');
      expect(request.request.body.name).toEqual({ firstName: 'Ana', lastName: 'Martins Costa' });
      request.flush(
        {
          data: { ...person, name: { ...person.name, fullName: 'Ana Martins Costa' }, version: 2 },
          meta: { version: 2 },
        },
        { headers: { ETag: '"2"' } },
      );
      await render();
      expect(element<HTMLDialogElement>('dialog.record-modal').open).toBeTrue();
      await click('.close-button');
      expect(element<HTMLDialogElement>('dialog.record-modal').open).toBeFalse();
      expect(element<HTMLDialogElement>('app-discard-confirmation dialog').open).toBeFalse();
    });

    for (const endContext of [
      {
        reason: 'switching context',
        run: () =>
          auth.setSession({
            ...session,
            context: { organizationId: '0223855b-fdc8-4bde-960c-f70eca7e236c', role: 'master' },
          }),
      },
      { reason: 'session expiration', run: () => auth.expire() },
    ]) {
      it(`AC-R12-002-01: ${endContext.reason} closes both dialogs and clears stale data and responses`, async () => {
        change('[formControlName=name]', 'Nome anterior');
        await click('.save');
        const write = http.expectOne({ method: 'PATCH', url: personUrl });
        await click('.close-button');
        expect(element<HTMLDialogElement>('app-discard-confirmation dialog').open).toBeTrue();
        endContext.run();
        await render();
        expect(write.cancelled).toBeTrue();
        expect(element<HTMLDialogElement>('dialog.record-modal').open).toBeFalse();
        expect(element<HTMLDialogElement>('app-discard-confirmation dialog').open).toBeFalse();
        expect(consumer.form.controls.name.value).toBe('');
        expect(consumer.message()).toBe('');
        expect(document.activeElement).toBe(element('h1'));
      });
    }

    it('AC-R12-002-01: server denial also removes editing and returns focus to the still-visible list', async () => {
      change('[formControlName=name]', 'Nome anterior');
      await click('.save');
      const write = http.expectOne({ method: 'PATCH', url: personUrl });
      await click('.close-button');
      reject(write, 403, 'Forbidden', 'FORBIDDEN', 'Acesso negado.');
      await render();
      expect(consumer.canEdit()).toBeFalse();
      expect(consumer.form.controls.name.value).toBe('');
      expect(element<HTMLDialogElement>('app-discard-confirmation dialog').open).toBeFalse();
      expect(element<HTMLDialogElement>('dialog.record-modal').open).toBeFalse();
      expect(document.activeElement).toBe(element('h1'));
    });

    it('AC-R12-002-02: discards only local editing and leaves the same receipt available for an explicit GET', async () => {
      change('[formControlName=name]', 'Edição em curso');
      consumer.pendingReceipt.set(receiptId);
      consumer.state.set('unknown');
      await click('.close-button');
      await click('app-discard-confirmation .danger');
      expect(document.activeElement).toBe(element('.opener'));
      http.expectNone(`${origin}${receiptPath}`);
      expect(consumer.pendingReceipt()).toBe(receiptId);
      await click('.receipt');
      const receipt = http.expectOne({ method: 'GET', url: `${origin}${receiptPath}` });
      expect(receipt.request.headers.get('Authorization')).toBe('Bearer synthetic-access');
      consumer.open({ ...person, id: otherPersonId });
      consumer.message.set('Feedback de Y.');
      await render();
      reject(receipt, 404, 'Not Found', 'NOT_FOUND', 'Recibo indisponível.');
      await render();
      expect(consumer.receiptNotice()).toBe('Recibo indisponível.');
      expect(element('dialog[open] app-state-banner').textContent).toContain('Feedback de Y.');
      http.expectNone(personUrl);
      expect(consumer.pendingReceipt()).toBe(receiptId);
    });

    for (const response of ['unknown', 'conflict'] as const) {
      it(`AC-R12-002-02/03: recovers the local form after ${response} without retrying the write`, async () => {
        await click('.next');
        change('[formControlName=city]', 'Recife');
        change('[formControlName=number]', '22');
        await click('.save');
        const write = http.expectOne({ method: 'PATCH', url: personUrl });
        if (response === 'unknown') {
          write.error(new ProgressEvent('error'));
        } else {
          reject(write, 409, 'Conflict', 'VERSION_CONFLICT', 'Versão desatualizada.');
        }
        await render();
        expect(element<HTMLButtonElement>('.save').disabled).toBeTrue();
        await click('app-state-banner button');
        const read = http.expectOne({ method: 'GET', url: personUrl });
        const current = { ...person, version: 2 };
        read.flush({ data: current, meta: { version: 2 } });
        await render();
        expect(element<HTMLInputElement>('[formControlName=city]').value).toBe('Recife');
        expect(element<HTMLInputElement>('[formControlName=number]').value).toBe('22');
        expect(element<HTMLButtonElement>('.save').disabled).toBe(response === 'unknown');
        if (response === 'unknown') {
          expect(consumer.state()).toBe('unknown');
          expect(element('app-state-banner button')).not.toBeNull();
        } else {
          expect(element('app-state-banner').textContent?.trim()).toBe('');
        }
        http.expectNone(personUrl);
        await click('.cancel-wizard');
        expect(element<HTMLDialogElement>('app-discard-confirmation dialog').open).toBeTrue();
      });
    }

    it('AC-R12-002-03: a confirmed refusal leaves the draft and its error available after continuing to edit', async () => {
      change('[formControlName=name]', 'Nome ainda em edição');
      await click('.save');
      reject(
        http.expectOne({ method: 'PATCH', url: personUrl }),
        404,
        'Not Found',
        'NOT_FOUND',
        'Registro indisponível.',
      );
      await render();
      expect(element('app-state-banner [role=alert]').textContent).toContain(
        'Registro indisponível.',
      );
      await click('.cancel-wizard');
      expect(element<HTMLDialogElement>('app-discard-confirmation dialog').open).toBeTrue();
      await click('app-discard-confirmation .keep-editing');
      expect(element<HTMLInputElement>('[formControlName=name]').value).toBe(
        'Nome ainda em edição',
      );
      expect(document.activeElement).toBe(element('.cancel-wizard'));
      expect(element('app-state-banner [role=alert]').textContent).toContain(
        'Registro indisponível.',
      );
      http.expectNone(personUrl);
    });
  });

  describe('EDGE CASES', () => {
    it('does not bypass dirty protection when the parent dialog closes natively', async () => {
      change('[formControlName=name]', 'Ana Martins Costa');
      await render();
      const dialog = element<HTMLDialogElement>('dialog.record-modal');
      const closed = new Promise<void>((resolve) =>
        dialog.addEventListener('close', () => resolve(), { once: true }),
      );
      dialog.close();
      await closed;
      await render();
      expect(dialog.open).toBeTrue();
      expect(element<HTMLDialogElement>('app-discard-confirmation dialog').open).toBeTrue();
      await click('app-discard-confirmation .keep-editing');
      expect(consumer.form.controls.name.value).toBe('Ana Martins Costa');
      expect(dialog.open).toBeTrue();
    });

    it('returns to the available current field if the previous control disappeared during confirmation', async () => {
      change('[formControlName=name]', 'Nome ainda em edição');
      await render();
      escape('dialog.record-modal');
      await render();
      consumer.step.set(2);
      await render();
      await click('app-discard-confirmation .keep-editing');
      expect(document.activeElement).toBe(element('[formControlName=city]'));
      expect(consumer.form.controls.name.value).toBe('Nome ainda em edição');
    });
  });
});

describe('DraftCloseState — AC-001', () => {
  it('uses the confirmed or current authorized baseline provided by the consumer', () => {
    const draft = new DraftCloseState();
    draft.captureBaseline({ name: 'B' });
    expect(draft.hasChanges({ name: 'C' })).toBeTrue();
    expect(draft.hasChanges({ name: 'B' })).toBeFalse();
    draft.captureBaseline({ name: 'C' });
    expect(draft.hasChanges({ name: 'C' })).toBeFalse();
    expect(draft.hasChanges({ name: 'B' })).toBeTrue();
  });

  it('protects an edit equal to a pending baseline until it receives the authorized value', () => {
    const draft = new DraftCloseState();
    draft.captureBaseline('A');
    draft.markBaselinePending();
    expect(draft.baselinePending()).toBeTrue();
    expect(draft.hasChanges('A')).toBeFalse();
    expect(draft.hasChanges('A', true)).toBeTrue();
    draft.captureBaseline('A');
    expect(draft.baselinePending()).toBeFalse();
    expect(draft.hasChanges('A', true)).toBeFalse();
    draft.markBaselinePending();
    draft.clear();
    expect(draft.baselinePending()).toBeFalse();
    expect(draft.hasChanges(undefined)).toBeFalse();
  });
});
