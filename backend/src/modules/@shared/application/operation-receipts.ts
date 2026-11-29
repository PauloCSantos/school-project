import { createHash, randomUUID } from 'crypto';
import { ErrorKindEnum } from '../enums/enums';
import { AppError } from '../errors/errors';
import { TokenData } from '../type/sharedTypes';
import { UnitOfWork } from './unit-of-work';

type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };
type ReceiptResult = { [key: string]: JsonValue };
type AcademicCommandMethod = 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface AcademicCommandAddress {
  key: string;
  method: AcademicCommandMethod;
  path: string;
}

export interface AcademicOperationReceipt {
  receiptId: string;
  operationId: string;
  state: 'committed';
  committedAt: string;
  expiresAt: string;
  resourceIds: string[];
  result: ReceiptResult;
  aggregateVersion?: number;
}

export interface StoredAcademicReceipt {
  addressHash: string;
  fingerprint: string;
  scope: string;
  expiresAt: number;
  receipt: AcademicOperationReceipt;
}

export interface AcademicReceiptRepository {
  findById(id: string): StoredAcademicReceipt | undefined;
  findByAddress(addressHash: string): StoredAcademicReceipt | undefined;
  save(receipt: StoredAcademicReceipt): void;
  removeExpired(now: number): void;
  afterWriteSettled(settle: () => void): void;
}

type CommandAuthorization = (context: TokenData) => Promise<void>;
type ReceiptAuthorization = (
  context: TokenData,
  resourceIds: readonly string[],
  result: Readonly<ReceiptResult>
) => Promise<void>;

export interface AcademicReceiptCommand {
  address: AcademicCommandAddress;
  operationId: string;
  payload: JsonValue;
  preconditions: JsonValue;
  /** Revalidate authority only. Mutable locks and versions belong in apply. */
  authorize: CommandAuthorization;
  apply: (receiptId: string) => Promise<{ resourceIds: string[]; result: ReceiptResult; aggregateVersion?: number }>;
}

const retentionMs = 24 * 60 * 60 * 1000;

export function isAcademicCommandMethod(value: unknown): value is AcademicCommandMethod {
  return value === 'POST' || value === 'PUT' || value === 'PATCH' || value === 'DELETE';
}

export function isAcademicCommandKey(value: unknown): value is string {
  return typeof value === 'string' && value.length >= 16 && value.length <= 128;
}

export function isAcademicCommandPath(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 512;
}

function unavailable(): never {
  throw new AppError(
    ErrorKindEnum.NOT_FOUND,
    'RECEIPT_UNAVAILABLE',
    'Recibo indisponível.'
  );
}

function canonicalJson(value: JsonValue): string {
  return JSON.stringify(value, (_key, item: unknown) => {
    if (item === null || typeof item === 'boolean' || typeof item === 'string')
      return item;
    if (typeof item === 'number' && Number.isFinite(item)) return item;
    if (Array.isArray(item)) return item;
    if (typeof item === 'object' && Object.getPrototypeOf(item) === Object.prototype) {
      return Object.fromEntries(
        Object.entries(item).sort(([first], [second]) => {
          if (first === second) return 0;
          return first < second ? -1 : 1;
        })
      );
    }
    throw new TypeError('Academic command data must be JSON');
  });
}

function hash(value: JsonValue): string {
  return createHash('sha256').update(canonicalJson(value)).digest('base64url');
}

/** Wrap each producer's whole command so its receipt and writes share one publication. */
export class AcademicOperationReceipts {
  private readonly authorizers = new Map<string, ReceiptAuthorization>();
  private readonly pending = new Map<string, CommandAuthorization>();

  constructor(
    private readonly repository: AcademicReceiptRepository,
    private readonly unitOfWork: UnitOfWork,
    private readonly personId: (context: TokenData) => Promise<string>,
    private readonly clock: () => Date = () => new Date()
  ) {}

  registerAuthorization(operationId: string, authorize: ReceiptAuthorization): void {
    if (this.authorizers.has(operationId))
      throw new Error('Receipt operation already registered');
    this.authorizers.set(operationId, authorize);
  }

  private async scope(context: TokenData): Promise<string> {
    return hash([await this.personId(context), context.masterId, context.role]);
  }

  private addressHash(scope: string, address: AcademicCommandAddress): string {
    return hash([scope, address.key, address.method, address.path]);
  }

  private async checkVisibility(authorize: () => Promise<void>): Promise<void> {
    try {
      await authorize();
    } catch (error) {
      if (
        error instanceof AppError &&
        (error.kind === ErrorKindEnum.FORBIDDEN || error.kind === ErrorKindEnum.NOT_FOUND)
      ) {
        unavailable();
      }
      throw error;
    }
  }

  private async visible(
    record: StoredAcademicReceipt | undefined,
    scope: string,
    context: TokenData
  ): Promise<AcademicOperationReceipt> {
    if (!record || record.scope !== scope || record.expiresAt <= this.clock().getTime()) {
      return unavailable();
    }
    const authorize = this.authorizers.get(record.receipt.operationId);
    if (!authorize) return unavailable();
    const receipt = structuredClone(record.receipt);
    await this.checkVisibility(() =>
      authorize(context, receipt.resourceIds, receipt.result)
    );
    return receipt;
  }

  get(context: TokenData, receiptId: string): Promise<AcademicOperationReceipt> {
    return this.unitOfWork.read(async () =>
      this.visible(
        this.repository.findById(receiptId),
        await this.scope(context),
        context
      )
    );
  }

  find(
    context: TokenData,
    address: AcademicCommandAddress
  ): Promise<AcademicOperationReceipt> {
    return this.unitOfWork.read(async () => {
      const scope = await this.scope(context);
      const addressHash = this.addressHash(scope, address);
      const running = this.pending.get(addressHash);
      if (running) {
        await this.checkVisibility(() => running(context));
        // A commit during reauthorization is outside this read snapshot.
        throw new AppError(
          ErrorKindEnum.CONFLICT,
          'OPERATION_PENDING',
          'Operação em andamento.'
        );
      }
      return this.visible(this.repository.findByAddress(addressHash), scope, context);
    });
  }

  execute(
    context: TokenData,
    command: AcademicReceiptCommand
  ): Promise<AcademicOperationReceipt> {
    const { address, operationId, authorize, apply } = command;
    return this.unitOfWork.write(async () => {
      if (
        !isAcademicCommandKey(address.key) ||
        !isAcademicCommandMethod(address.method) ||
        !isAcademicCommandPath(address.path)
      ) {
        throw new AppError(ErrorKindEnum.BAD_REQUEST, 'BAD_REQUEST', 'Pedido inválido.');
      }
      const scope = await this.scope(context);
      await authorize(context);
      const addressHash = this.addressHash(scope, address);
      const fingerprint = hash([operationId, command.payload, command.preconditions]);
      this.repository.removeExpired(this.clock().getTime());
      const previous = this.repository.findByAddress(addressHash);
      if (previous) {
        const receipt = await this.visible(previous, scope, context);
        if (previous.fingerprint !== fingerprint) {
          throw new AppError(
            ErrorKindEnum.CONFLICT,
            'IDEMPOTENCY_KEY_REUSED',
            'Chave de operação já utilizada.'
          );
        }
        return receipt;
      }

      const authorizeReceipt = this.authorizers.get(operationId);
      if (!authorizeReceipt) throw new Error('Unknown receipt operation');
      this.repository.afterWriteSettled(() => this.pending.delete(addressHash));
      this.pending.set(addressHash, authorize);
      const receiptId = randomUUID();
      const effect = await apply(receiptId);
      // Keep a JSON snapshot separate from the producer's returned object.
      const result: ReceiptResult = JSON.parse(canonicalJson(effect.result));
      await authorizeReceipt(context, effect.resourceIds, structuredClone(result));
      const committed = this.clock().getTime();
      const expiresAt = committed + retentionMs;
      const receipt: AcademicOperationReceipt = {
        receiptId,
        operationId,
        state: 'committed',
        committedAt: new Date(committed).toISOString(),
        expiresAt: new Date(expiresAt).toISOString(),
        resourceIds: [...effect.resourceIds],
        result,
        ...(effect.aggregateVersion === undefined ? {} : { aggregateVersion: effect.aggregateVersion }),
      };
      this.repository.save({ addressHash, fingerprint, scope, expiresAt, receipt });
      return structuredClone(receipt);
    });
  }
}
