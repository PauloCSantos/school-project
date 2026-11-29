import { createHmac, randomBytes } from 'crypto';
import {
  type AcademicReceiptCommand,
  AcademicOperationReceipts,
  isAcademicCommandKey,
} from '@/modules/@shared/application/operation-receipts';
import { ErrorKindEnum } from '@/modules/@shared/enums/enums';
import type { TokenData } from '@/modules/@shared/type/sharedTypes';
import { AcademicError } from '../errors/academic.error';

export const academicBase = '/api/v1';
export const shiftPath = academicBase + '/academic/shifts';
export const offeringPath = academicBase + '/academic/offerings';
export const readyCurriculumPath = academicBase + '/academic/curriculum-options';
export const curriculumStructurePath = (id: string) =>
  academicBase + '/curricula/' + id + '/academic-structure';

const uuidPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
export function academicId(value: unknown): value is string {
  return typeof value === 'string' && value.length === 36 && uuidPattern.test(value);
}

export function academicBadRequest(): never {
  throw new AcademicError(ErrorKindEnum.BAD_REQUEST, 'BAD_REQUEST', 'Pedido inválido.');
}

export function academicNotFound(): never {
  throw new AcademicError(
    ErrorKindEnum.NOT_FOUND,
    'NOT_FOUND',
    'Recurso não encontrado.'
  );
}

export function academicConflict(code: string, message: string): never {
  throw new AcademicError(ErrorKindEnum.CONFLICT, code, message);
}

export function academicInvalid(code: string, message: string): never {
  throw new AcademicError(ErrorKindEnum.VALIDATION, code, message);
}

export function checkVersion(expected: unknown, current: number): void {
  if (typeof expected !== 'string' || !/^"[1-9][0-9]*"$/.test(expected))
    return academicBadRequest();
  if (expected !== '"' + current + '"')
    academicConflict('VERSION_CONFLICT', 'Versão desatualizada. Consulte novamente.');
}

export function recordWithFields(
  input: unknown,
  fields: readonly string[]
): Record<string, unknown> | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  if (Object.keys(input).some(key => !fields.includes(key))) return null;
  return input as Record<string, unknown>;
}

export function integerInRange(
  value: unknown,
  min: number,
  max: number
): value is number {
  return (
    typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
  );
}

export function nonblankText(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.trim().length > 0 && [...value].length <= max;
}

type Json = AcademicReceiptCommand['payload'];
type Effect = Awaited<ReturnType<AcademicReceiptCommand['apply']>>;
type ReceiptCheck = (context: TokenData, ids: readonly string[]) => Promise<void>;
type Command<T extends Effect['result']> = {
  operationId: string;
  method: AcademicReceiptCommand['address']['method'];
  path: string;
  key: unknown;
  payload: Json;
  match?: unknown;
  authorize?: (context: TokenData) => Promise<void>;
  apply(): Promise<{ resourceIds: string[]; result: T }>;
};

/** Authority, receipt publication and snapshot cursor for this module's commands and reads. */
export class AcademicStructureOperations {
  private readonly cursorSecret = randomBytes(32);
  constructor(
    private readonly receipts: AcademicOperationReceipts,
    private readonly activePerson: (context: TokenData) => Promise<string>
  ) {}

  identity(context: TokenData): Promise<string> {
    return this.activePerson(context);
  }

  async management(context: TokenData): Promise<string> {
    const personId = await this.identity(context);
    if (context.role !== 'master' && context.role !== 'administrator')
      throw new AcademicError(
        ErrorKindEnum.FORBIDDEN,
        'FORBIDDEN',
        'Ação não permitida.'
      );
    return personId;
  }

  register(operation: string, check: ReceiptCheck): void {
    this.receipts.registerAuthorization(operation, async (context, ids) => {
      await this.management(context);
      await check(context, ids);
    });
  }

  async publish<T extends Effect['result']>(context: TokenData, command: Command<T>) {
    const key = command.key;
    if (!isAcademicCommandKey(key)) return academicBadRequest();
    const receipt = await this.receipts.execute(context, {
      address: { key, method: command.method, path: command.path },
      operationId: command.operationId,
      payload: command.payload,
      preconditions: typeof command.match === 'string' ? command.match : null,
      authorize: async active => {
        await this.management(active);
        await command.authorize?.(active);
      },
      apply: command.apply,
    });
    return { data: receipt.result as T, receiptId: receipt.receiptId };
  }

  page<T>(
    rows: readonly T[],
    query: Record<string, unknown>,
    scope: readonly unknown[],
    otherKeys: readonly string[] = []
  ) {
    const size = query['page[size]'] ?? '25';
    if (
      Object.keys(query).some(
        key => key !== 'page[after]' && key !== 'page[size]' && !otherKeys.includes(key)
      ) ||
      typeof size !== 'string' ||
      !/^[1-9][0-9]{0,2}$/.test(size) ||
      Number(size) > 100
    )
      return academicBadRequest();
    const sign = (text: string) =>
      createHmac('sha256', this.cursorSecret).update(text).digest('base64url');
    const audience = sign(JSON.stringify([scope, size]));
    const snapshot = sign(JSON.stringify(rows));
    let offset = 0;
    const cursor = query['page[after]'];
    if (cursor !== undefined) {
      if (typeof cursor !== 'string' || cursor.length > 512) return academicBadRequest();
      const [payload, signature, extra] = cursor.split('.');
      if (extra !== undefined || sign(payload) !== signature) return academicBadRequest();
      const decoded: unknown = JSON.parse(Buffer.from(payload, 'base64url').toString());
      if (
        !Array.isArray(decoded) ||
        decoded[0] !== audience ||
        !Number.isInteger(decoded[2])
      )
        return academicBadRequest();
      if (decoded[1] !== snapshot)
        return academicConflict(
          'CURSOR_STALE',
          'O resultado mudou. Consulte a primeira página.'
        );
      offset = decoded[2];
    }
    const data = rows.slice(offset, offset + Number(size));
    const nextOffset = offset + data.length;
    if (nextOffset >= rows.length) return { data, page: { next: null } };
    const payload = Buffer.from(
      JSON.stringify([audience, snapshot, nextOffset])
    ).toString('base64url');
    return { data, page: { next: payload + '.' + sign(payload) } };
  }
}
