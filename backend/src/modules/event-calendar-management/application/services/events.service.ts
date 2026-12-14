import { ErrorKindEnum } from '@/modules/@shared/enums/enums';
import { createHash, createHmac, randomBytes, randomUUID } from 'crypto';
import { UnitOfWork } from '@/modules/@shared/application/unit-of-work';
import type {
  PeopleIdentityFacade,
  PeopleReferencesFacade,
} from '@/modules/user-management/application/public';
import { PoliciesServiceInterface } from '@/modules/@shared/application/services/policies.service';
import { FunctionCalledEnum, ModulesNameEnum } from '@/modules/@shared/enums/enums';
import { FunctionCalled, TokenData } from '@/modules/@shared/type/sharedTypes';
import { validId } from '@/modules/@shared/utils/validations';
import { CalendarEventGateway } from '../gateway/calendar-event.gateway';
import {
  CalendarEvent,
  EventDetails as EventInput,
  EventSnapshot,
} from '../../domain/entity/calendar-event';
import { EventError } from '../../domain/errors/event.error';
import { ErrorKind } from '@/modules/@shared/type/sharedTypes';
import { AppError } from '@/modules/@shared/errors/errors';

const fail = (kind: ErrorKind, code: string, message: string): never => {
  throw new EventError(kind, code, message);
};
const bad = (): never =>
  fail(ErrorKindEnum.BAD_REQUEST, 'BAD_REQUEST', 'Pedido inválido.');
const days = [
  'sunday',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
];
const fields = ['name', 'occurredOn', 'weekday', 'startTime', 'type', 'place'] as const;
const replayRetentionMs = 24 * 60 * 60 * 1000;
const unavailableReplay = (): never =>
  fail(ErrorKindEnum.NOT_FOUND, 'EVENT_REPLAY_UNAVAILABLE', 'Recibo indisponível.');
export class EventsService {
  private readonly secret = randomBytes(32);
  constructor(
    private readonly unitOfWork: UnitOfWork,
    private readonly repository: CalendarEventGateway,
    private readonly people: PeopleIdentityFacade,
    private readonly policies: PoliciesServiceInterface,
    private readonly clock = () => new Date(),
    private readonly references: PeopleReferencesFacade
  ) {}
  private async actor(raw: string, action: FunctionCalled) {
    const actor = await this.people.resolveAuthenticatedPerson(raw);
    try {
      await this.policies.verifyPolicies(ModulesNameEnum.EVENT, action, actor.token);
    } catch (error) {
      if (error instanceof AppError && error.kind === ErrorKindEnum.FORBIDDEN)
        fail(ErrorKindEnum.FORBIDDEN, 'FORBIDDEN', 'Ação não autorizada.');
      throw error;
    }
    return actor;
  }
  private async find(token: TokenData, id: string) {
    if (!validId(id)) bad();
    return (
      (await this.repository.get(token.masterId, id)) ??
      fail(ErrorKindEnum.NOT_FOUND, 'NOT_FOUND', 'Recurso não encontrado.')
    );
  }
  private async present(token: TokenData, rows: EventSnapshot[]) {
    const creators = await this.references.authorizedEventCreatorDisplays(
      token,
      rows.map(row => row.creatorId)
    );
    return rows.map((row, index) => ({ ...row, creator: creators[index] }));
  }
  private date(value: unknown, write = false): string {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return bad();
    const d = new Date(value + 'T00:00:00.000Z');
    if (!Number.isFinite(d.getTime()) || d.toISOString().slice(0, 10) !== value) {
      if (write)
        fail(ErrorKindEnum.VALIDATION, 'INVALID_EVENT_DATE', 'Data civil inexistente.');
      return bad();
    }
    return value;
  }
  private today() {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Sao_Paulo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(this.clock());
    const part = (kind: string) => parts.find(p => p.type === kind)!.value;
    return `${part('year')}-${part('month')}-${part('day')}`;
  }
  private input(
    value: unknown,
    partial: boolean,
    invalidDateIsUnprocessable = true
  ): Partial<EventInput> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return bad();
    const data = value as Record<string, unknown>;
    if (
      !Object.keys(data).length ||
      Object.keys(data).some(k => !fields.some(field => field === k)) ||
      (!partial && fields.some(k => !(k in data)))
    )
      return bad();
    for (const [key, max] of [
      ['name', 160],
      ['type', 100],
      ['place', 300],
    ] as const) {
      if (
        key in data &&
        (typeof data[key] !== 'string' ||
          !(data[key] as string).trim() ||
          (data[key] as string).length > max)
      )
        bad();
    }
    if ('occurredOn' in data) this.date(data.occurredOn, invalidDateIsUnprocessable);
    if ('weekday' in data && !days.includes(data.weekday as string)) bad();
    if (
      'startTime' in data &&
      (typeof data.startTime !== 'string' ||
        !/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(data.startTime))
    )
      bad();
    return data as Partial<EventInput>;
  }
  private match(value: unknown, version: number) {
    if (typeof value !== 'string' || !/^"[1-9][0-9]*"$/.test(value)) bad();
    if (value !== `"${version}"`)
      fail(ErrorKindEnum.CONFLICT, 'VERSION_CONFLICT', 'O registro foi alterado.');
  }
  async get(raw: string, id: string) {
    return this.unitOfWork.read(async () => {
      const { token } = await this.actor(raw, FunctionCalledEnum.FIND);
      const data = (
        await this.present(token, [(await this.find(token, id)).snapshot])
      )[0];
      return { data, meta: { version: data.version } };
    });
  }
  async create(raw: string, value: unknown, key: unknown, legacyCreator?: unknown) {
    const input = this.input(value, false) as EventInput;
    const idempotencyKey = this.idempotencyKey(key);
    return this.unitOfWork.write(async () => {
      const { token, personId } = await this.actor(raw, FunctionCalledEnum.CREATE);
      if (legacyCreator !== undefined && legacyCreator !== personId)
        fail(ErrorKindEnum.FORBIDDEN, 'FORBIDDEN', 'Criador incompatível.');
      const replayKey = this.replayKey(token, personId, idempotencyKey);
      const digest = this.creationDigest(input);
      const previous = await this.retainedReplay(replayKey);
      if (previous) {
        this.requireMatchingDigest(previous.digest, digest);
        return previous.result;
      }
      const event = CalendarEvent.create(randomUUID(), personId, input, this.today());
      await this.repository.save(token.masterId, event);
      const data = (await this.present(token, [event.snapshot]))[0];
      const result = { data, meta: { version: data.version } };
      await this.repository.saveReplay(replayKey, {
        digest,
        result: structuredClone(result),
        expires: this.clock().getTime() + replayRetentionMs,
      });
      return result;
    });
  }
  async replayCreation(raw: string, value: unknown, key: unknown) {
    const input = this.input(value, false, false) as EventInput;
    const idempotencyKey = this.idempotencyKey(key);
    return this.unitOfWork.read(async () => {
      const { token, personId } = await this.actor(raw, FunctionCalledEnum.FIND);
      const replay = await this.retainedReplay(
        this.replayKey(token, personId, idempotencyKey)
      );
      if (!replay) return unavailableReplay();

      // Detail authority applies to the current event, including inactive events.
      const event = await this.repository.get(token.masterId, replay.result.data.id);
      if (!event) return unavailableReplay();
      this.requireMatchingDigest(replay.digest, this.creationDigest(input));
      return replay.result;
    });
  }
  private idempotencyKey(value: unknown) {
    if (typeof value !== 'string' || value.length < 16 || value.length > 128)
      return bad();
    return value;
  }
  private replayKey(token: TokenData, personId: string, key: string) {
    return JSON.stringify([token.masterId, personId, token.role, key]);
  }
  private creationDigest(input: EventInput) {
    return createHash('sha256')
      .update(JSON.stringify(fields.map(field => input[field])))
      .digest('hex');
  }
  private async retainedReplay(key: string) {
    const replay = await this.repository.replay(key);
    return replay && replay.expires > this.clock().getTime() ? replay : undefined;
  }
  private requireMatchingDigest(previous: string, requested: string) {
    if (previous !== requested)
      fail(
        ErrorKindEnum.CONFLICT,
        'IDEMPOTENCY_CONFLICT',
        'Chave reutilizada com dados diferentes.'
      );
  }
  async patch(
    raw: string,
    id: string,
    value: unknown,
    version: unknown,
    legacyCreator?: unknown
  ) {
    const patch = this.input(value, true);
    return this.unitOfWork.write(async () => {
      const { token, personId } = await this.actor(raw, FunctionCalledEnum.UPDATE);
      const event = await this.find(token, id);
      const record = event.snapshot;
      if (token.role === 'teacher' && record.creatorId !== personId)
        fail(ErrorKindEnum.FORBIDDEN, 'FORBIDDEN', 'Edite somente os próprios eventos.');
      if (legacyCreator !== undefined && legacyCreator !== record.creatorId)
        fail(ErrorKindEnum.FORBIDDEN, 'FORBIDDEN', 'Criador imutável.');
      this.match(version, record.version);
      event.update(patch, this.today());
      await this.repository.save(token.masterId, event);
      const data = (await this.present(token, [event.snapshot]))[0];
      return { data, meta: { version: data.version } };
    });
  }
  async remove(raw: string, id: string, version: unknown) {
    return this.unitOfWork.write(async () => {
      const { token } = await this.actor(raw, FunctionCalledEnum.DELETE);
      const event = await this.find(token, id);
      const record = event.snapshot;
      this.match(version, record.version);
      event.deactivate();
      await this.repository.save(token.masterId, event);
    });
  }
  async list(raw: string, query: Record<string, unknown>) {
    return this.unitOfWork.read(async () => {
      const { token, personId } = await this.actor(raw, FunctionCalledEnum.FIND_ALL);
      if (
        Object.keys(query).some(
          k => !['dateFrom', 'dateTo', 'page[size]', 'page[after]'].includes(k)
        )
      )
        bad();
      const from = query.dateFrom === undefined ? undefined : this.date(query.dateFrom),
        to = query.dateTo === undefined ? undefined : this.date(query.dateTo);
      if (from && to && from > to)
        fail(ErrorKindEnum.VALIDATION, 'INVALID_PERIOD', 'Intervalo inválido.');
      const sizeRaw = query['page[size]'] ?? '25';
      if (
        typeof sizeRaw !== 'string' ||
        !/^([1-9][0-9]*)$/.test(sizeRaw) ||
        Number(sizeRaw) > 100
      )
        bad();
      const size = Number(sizeRaw);
      const scope = JSON.stringify([
        token.masterId,
        personId,
        token.role,
        from ?? null,
        to ?? null,
        size,
      ]);
      let after = '';
      if (query['page[after]'] !== undefined) {
        try {
          const cursor = query['page[after]'];
          if (typeof cursor !== 'string' || cursor.length > 512) bad();
          const [payload, signature, ...extra] = (cursor as string).split('.');
          if (
            extra.length ||
            !payload ||
            !signature ||
            createHmac('sha256', this.secret).update(payload).digest('base64url') !==
              signature
          )
            bad();
          const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString());
          if (parsed.scope !== scope || typeof parsed.after !== 'string') bad();
          after = parsed.after;
        } catch {
          bad();
        }
      }
      const all = (await this.repository.list(token.masterId))
        .map(event => event.snapshot)
        .filter(
          r =>
            r.state === 'active' &&
            (!from || r.occurredOn >= from) &&
            (!to || r.occurredOn <= to) &&
            r.id > after
        )
        .sort((a, b) => (a.id < b.id ? -1 : 1));
      const data = await this.present(token, all.slice(0, size));
      let next: string | null = null;
      if (all.length > size) {
        const payload = Buffer.from(
          JSON.stringify({ scope, after: data[data.length - 1].id })
        ).toString('base64url');
        next =
          payload +
          '.' +
          createHmac('sha256', this.secret).update(payload).digest('base64url');
      }
      return { data, page: { next } };
    });
  }
}
