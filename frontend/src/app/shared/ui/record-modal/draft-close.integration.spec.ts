import { HttpClient, provideHttpClient, withInterceptors } from '@angular/common/http';
import {
  HttpTestingController,
  TestRequest,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { Component, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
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
      [draftChanged]="opened() && comparison.hasChanges(value())"
      [fallbackFocus]="fallback"
      [state]="state()"
      [message]="message()"
      recoveryLabel="Consultar situação"
      (recoveryRequested)="checkPerson()"
      (closeRequested)="opened.set(false)"
      (closed)="clearDraft()"
    >
      <p modalSteps>Etapa {{ step() }} de 2</p>
      <form [formGroup]="form" (submit)="$event.preventDefault()">
        @if (step() === 1) {
          <label>Nome <input data-modal-initial-focus formControlName="name" /></label>
          <button class="next" type="button" (click)="step.set(2)">Continuar</button>
        } @else {
          <label>Cidade <input data-modal-initial-focus formControlName="city" /></label>
          @if (form.controls.city.value) {
            <label>Número <input type="number" formControlName="number" /></label>
          }
        }
      </form>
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
    }
  `,
})
class DraftCloseConsumer {
  private readonly api = inject(PeopleApi);
  private readonly http = inject(HttpClient);
  private readonly auth = inject(AuthService);
  private current = person;
  readonly form = new FormGroup({
    name: new FormControl('', { nonNullable: true }),
    city: new FormControl('', { nonNullable: true }),
    number: new FormControl<number | null>(null),
  });
  readonly comparison = new DraftCloseState();
  readonly canEdit = signal(true);
  readonly opened = signal(false);
  readonly step = signal(1);
  readonly state = signal<PresentationState>('ready');
  readonly message = signal('');
  readonly pendingReceipt = signal<string | null>(null);

  constructor() {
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

  open(): void {
    this.form.setValue({
      name: this.current.name.fullName,
      city: this.current.address.city,
      number: this.current.address.number,
    });
    this.comparison.captureBaseline(this.confirmedValue(this.current));
    this.opened.set(true);
  }

  clearDraft(): void {
    this.form.reset();
    this.comparison.clear();
    this.step.set(1);
    this.state.set('ready');
    this.message.set('');
  }

  revokeEdit(): void {
    this.canEdit.set(false);
    this.opened.set(false);
    this.pendingReceipt.set(null);
    this.clearDraft();
  }

  save(): void {
    const { name, address } = this.value();
    const [firstName, ...lastNames] = name.split(' ');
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
          this.current = data;
          this.comparison.captureBaseline(this.confirmedValue(data));
          this.state.set('ready');
          this.message.set('Registro salvo.');
        },
        error: (error: ApiError) => {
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

  checkPerson(): void {
    this.api.person(this.current.id).subscribe(({ data }) => {
      this.current = data;
      this.comparison.captureBaseline(this.confirmedValue(data));
      this.state.set('ready');
      this.message.set('');
    });
  }

  checkReceipt(): void {
    this.http.get(`/api/v1/operation-receipts/${this.pendingReceipt()}`).subscribe({
      error: (error: ApiError) => this.message.set(error.envelope.body.message),
    });
  }
}

describe('FEAT-010 F01 — local draft closure on the shared Angular dialog', () => {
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
      reject(receipt, 404, 'Not Found', 'NOT_FOUND', 'Recibo indisponível.');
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
        expect(element<HTMLButtonElement>('.save').disabled).toBeFalse();
        expect(element('app-state-banner').textContent?.trim()).toBe('');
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
