import { createHash, createHmac, randomBytes, randomUUID } from 'crypto';
import { MemoryDatabase } from '@/modules/@shared/infraestructure/memory/memory-database';
import type { PeopleIdentityFacade } from '@/modules/user-management/application/public';
import { PoliciesService } from '@/modules/@shared/application/services/policies.service';
import { FunctionCalledEnum, ModulesNameEnum } from '@/modules/@shared/enums/enums';
import { FunctionCalled, TokenData } from '@/modules/@shared/type/sharedTypes';
import { DisplayReferenceService } from '@/modules/@shared/application/services/display-reference.service';
import { validId } from '@/modules/@shared/utils/validations';
import MemoryEventRepository from '../../infrastructure/repositories/memory-repository/event.repository';
import { EventMapperProps } from '../../infrastructure/mapper/event.mapper';

export class EventHttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string
  ) {
    super(message);
  }
}
const fail = (status: number, code: string, message: string): never => {
  throw new EventHttpError(status, code, message);
};
const bad = (): never => fail(400, 'BAD_REQUEST', 'Pedido inválido.');
const days = [
  'sunday',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
];
const fields = ['name', 'occurredOn', 'weekday', 'startTime', 'type', 'place'];
type EventInput = {
  name: string;
  occurredOn: string;
  weekday: string;
  startTime: string;
  type: string;
  place: string;
};
export class EventsService {
  private readonly secret = randomBytes(32);
  constructor(
    private readonly database: MemoryDatabase,
    readonly repository: MemoryEventRepository,
    private readonly people: PeopleIdentityFacade,
    private readonly policies: PoliciesService,
    private readonly clock = () => new Date(),
    private readonly display = new DisplayReferenceService(database)
  ) {}
  private async actor(raw: string, action: FunctionCalled) {
    const actor = await this.people.resolveAuthenticatedPerson(raw);
    try {
      await this.policies.verifyPolicies(ModulesNameEnum.EVENT, action, actor.token);
    } catch {
      fail(403, 'FORBIDDEN', 'Ação não autorizada.');
    }
    return actor;
  }
  private view(token: TokenData, record: EventMapperProps) {
    return {
      id: record.id,
      creatorId: record.creator,
      name: record.name,
      occurredOn: record.date.toISOString().slice(0, 10),
      weekday: record.day,
      startTime: record.hour,
      type: record.type,
      place: record.place,
      state: record.state ?? 'active',
      version: this.repository.version(token.masterId, record.id),
    };
  }
  private find(token: TokenData, id: string) {
    if (!validId(id)) bad();
    return (
      this.repository.records(token.masterId).find(r => r.id === id) ??
      fail(404, 'NOT_FOUND', 'Recurso não encontrado.')
    );
  }
  private present(rows: ReturnType<EventsService['view']>[]) {
    const creators = this.display.people(rows.map(row => row.creatorId));
    return rows.map((row, index) => ({ ...row, creator: creators[index] }));
  }
  private date(value: unknown, write = false): string {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return bad();
    const d = new Date(value + 'T00:00:00.000Z');
    if (!Number.isFinite(d.getTime()) || d.toISOString().slice(0, 10) !== value) {
      if (write) fail(422, 'INVALID_EVENT_DATE', 'Data civil inexistente.');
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
  private input(value: unknown, partial: boolean): Partial<EventInput> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return bad();
    const data = value as Record<string, unknown>;
    if (
      !Object.keys(data).length ||
      Object.keys(data).some(k => !fields.includes(k)) ||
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
    if ('occurredOn' in data) this.date(data.occurredOn, true);
    if ('weekday' in data && !days.includes(data.weekday as string)) bad();
    if (
      'startTime' in data &&
      (typeof data.startTime !== 'string' ||
        !/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(data.startTime))
    )
      bad();
    return data as Partial<EventInput>;
  }
  private temporal(next: EventInput, current?: EventInput) {
    const today = this.today();
    const changed = (['occurredOn', 'weekday', 'startTime'] as const).some(
      k => current?.[k] !== next[k]
    );
    if (current && current.occurredOn < today && changed)
      fail(
        422,
        'PAST_EVENT_LOCKED',
        'Dados temporais do evento passado estão bloqueados.'
      );
    if ((!current || current.occurredOn >= today) && next.occurredOn < today)
      fail(422, 'EVENT_DATE_PAST', 'A data deve ser hoje ou futura.');
    if (days[new Date(next.occurredOn + 'T00:00:00Z').getUTCDay()] !== next.weekday)
      fail(422, 'WEEKDAY_MISMATCH', 'Dia incompatível com a data.');
  }
  private match(value: unknown, version: number) {
    if (typeof value !== 'string' || !/^"[1-9][0-9]*"$/.test(value)) bad();
    if (value !== `"${version}"`)
      fail(409, 'VERSION_CONFLICT', 'O registro foi alterado.');
  }
  async get(raw: string, id: string) {
    return this.database.read(async () => {
      const { token } = await this.actor(raw, FunctionCalledEnum.FIND);
      const data = this.present([this.view(token, this.find(token, id))])[0];
      return { data, meta: { version: data.version } };
    });
  }
  async create(raw: string, value: unknown, key: unknown, legacyCreator?: unknown) {
    const input = this.input(value, false) as EventInput;
    if (typeof key !== 'string' || key.length < 16 || key.length > 128) bad();
    return this.database.write(async () => {
      const { token, personId } = await this.actor(raw, FunctionCalledEnum.CREATE);
      if (legacyCreator !== undefined && legacyCreator !== personId)
        fail(403, 'FORBIDDEN', 'Criador incompatível.');
      const digest = createHash('sha256')
        .update(JSON.stringify(fields.map(k => input[k as keyof EventInput])))
        .digest('hex');
      const replays = this.database.collection(
        'eventReplays',
        () =>
          new Map<
            string,
            {
              digest: string;
              result: {
                data: ReturnType<EventsService['present']>[number];
                meta: { version: number };
              };
              expires: number;
            }
          >()
      );
      const replayKey = JSON.stringify([token.masterId, personId, token.role, key]);
      const previous = replays.get(replayKey);
      if (previous && previous.expires > this.clock().getTime()) {
        if (previous.digest !== digest)
          fail(409, 'IDEMPOTENCY_CONFLICT', 'Chave reutilizada com dados diferentes.');
        return structuredClone(previous.result);
      }
      this.temporal(input);
      const record: EventMapperProps = {
        id: randomUUID(),
        creator: personId,
        name: input.name,
        date: new Date(input.occurredOn + 'T00:00:00Z'),
        hour: input.startTime,
        day: input.weekday,
        type: input.type,
        place: input.place,
        state: 'active',
      };
      this.repository.saveRecord(token.masterId, record);
      const data = this.present([this.view(token, record)])[0];
      const result = { data, meta: { version: data.version } };
      replays.set(replayKey, {
        digest,
        result: structuredClone(result),
        expires: this.clock().getTime() + 86400000,
      });
      return result;
    });
  }
  async patch(
    raw: string,
    id: string,
    value: unknown,
    version: unknown,
    legacyCreator?: unknown
  ) {
    const patch = this.input(value, true);
    return this.database.write(async () => {
      const { token, personId } = await this.actor(raw, FunctionCalledEnum.UPDATE);
      const record = this.find(token, id);
      if (token.role === 'teacher' && record.creator !== personId)
        fail(403, 'FORBIDDEN', 'Edite somente os próprios eventos.');
      if (legacyCreator !== undefined && legacyCreator !== record.creator)
        fail(403, 'FORBIDDEN', 'Criador imutável.');
      const current = this.view(token, record);
      this.match(version, current.version);
      const next = { ...current, ...patch };
      this.temporal(next, current);
      this.repository.saveRecord(token.masterId, {
        ...record,
        name: next.name,
        type: next.type,
        place: next.place,
        date: new Date(next.occurredOn + 'T00:00:00Z'),
        day: next.weekday,
        hour: next.startTime,
      });
      const data = this.present([this.view(token, this.find(token, id))])[0];
      return { data, meta: { version: data.version } };
    });
  }
  async remove(raw: string, id: string, version: unknown) {
    return this.database.write(async () => {
      const { token } = await this.actor(raw, FunctionCalledEnum.DELETE);
      const record = this.find(token, id);
      this.match(version, this.repository.version(token.masterId, id));
      this.repository.saveRecord(token.masterId, { ...record, state: 'inactive' });
    });
  }
  async list(raw: string, query: Record<string, unknown>) {
    return this.database.read(async () => {
      const { token, personId } = await this.actor(raw, FunctionCalledEnum.FIND_ALL);
      if (
        Object.keys(query).some(
          k => !['dateFrom', 'dateTo', 'page[size]', 'page[after]'].includes(k)
        )
      )
        bad();
      const from = query.dateFrom === undefined ? undefined : this.date(query.dateFrom),
        to = query.dateTo === undefined ? undefined : this.date(query.dateTo);
      if (from && to && from > to) fail(422, 'INVALID_PERIOD', 'Intervalo inválido.');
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
      const all = this.repository
        .records(token.masterId)
        .map(r => this.view(token, r))
        .filter(
          r =>
            r.state === 'active' &&
            (!from || r.occurredOn >= from) &&
            (!to || r.occurredOn <= to) &&
            r.id > after
        )
        .sort((a, b) => (a.id < b.id ? -1 : 1));
      const data = this.present(all.slice(0, size));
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
