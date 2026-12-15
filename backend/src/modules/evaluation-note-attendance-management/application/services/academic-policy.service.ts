import { createHmac, randomBytes } from 'crypto';
import type { UnitOfWork } from '@/modules/@shared/application/unit-of-work';
import {
  AcademicOperationReceipts,
  isAcademicCommandKey,
} from '@/modules/@shared/application/operation-receipts';
import Id from '@/modules/@shared/domain/value-object/id.value-object';
import { ErrorKindEnum } from '@/modules/@shared/enums/enums';
import { AppError } from '@/modules/@shared/errors/errors';
import type { TokenData } from '@/modules/@shared/type/sharedTypes';
import {
  type AcademicPolicyCriteria,
  parseAcademicPolicyCriteria,
} from '../../domain/entity/academic-policy.entity';
import type { AcademicPolicyGateway } from '../gateway/academic-policy.gateway';
import type { AcademicPolicy, AcademicPolicyFacade } from '../public';

export const academicPolicyPath = '/api/v1/academic/policies';
const createOperation = 'createAcademicPolicy';
const uuidPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
function normalizePercent(value: string): string {
  const [integer, fraction = ''] = value.split('.');
  const significant = fraction.replace(/0+$/, '');
  return significant ? integer + '.' + significant : integer;
}

/** Canonical form compares exact decimal values while storing the original inputs. */
function policyFingerprintBody(criteria: AcademicPolicyCriteria | null) {
  if (!criteria) return null;
  const { minimumGradePercent, minimumAttendancePercent, ...flags } = criteria;
  return {
    ...flags,
    ...(minimumGradePercent === undefined
      ? {}
      : { minimumGradePercent: normalizePercent(minimumGradePercent) }),
    ...(minimumAttendancePercent === undefined
      ? {}
      : { minimumAttendancePercent: normalizePercent(minimumAttendancePercent) }),
  };
}

function badRequest(): never {
  throw new AppError(ErrorKindEnum.BAD_REQUEST, 'BAD_REQUEST', 'Pedido inválido.');
}

function notFound(): never {
  throw new AppError(ErrorKindEnum.NOT_FOUND, 'NOT_FOUND', 'Recurso não encontrado.');
}

function staleCursor(): never {
  throw new AppError(
    ErrorKindEnum.CONFLICT,
    'CURSOR_STALE',
    'O histórico mudou. Consulte a primeira página.'
  );
}

export class AcademicPolicyService implements AcademicPolicyFacade {
  private readonly cursorSecret = randomBytes(32);

  constructor(
    private readonly unitOfWork: UnitOfWork,
    private readonly policies: AcademicPolicyGateway,
    private readonly receipts: AcademicOperationReceipts,
    private readonly activePersonId: (context: TokenData) => Promise<string>,
    private readonly clock: () => Date = () => new Date(),
    private readonly visibleTeacherPolicy: (context: TokenData, id: string) => Promise<boolean>
  ) {
    this.receipts.registerAuthorization(createOperation, async (context, [policyId]) => {
      await this.authorize(context);
      if (!this.policies.find(context.masterId, policyId)) notFound();
    });
  }

  private async authorize(context: TokenData): Promise<string> {
    const personId = await this.activePersonId(context);
    if (context.role !== 'master' && context.role !== 'administrator')
      throw new AppError(ErrorKindEnum.FORBIDDEN, 'FORBIDDEN', 'Ação não permitida.');
    return personId;
  }

  current(context: TokenData): Promise<AcademicPolicy> {
    return this.unitOfWork.read(async () => {
      await this.authorize(context);
      const policy = this.policies.current(context.masterId);
      if (!policy)
        throw new AppError(
          ErrorKindEnum.NOT_FOUND,
          'POLICY_MISSING',
          'A escola ainda não definiu uma política acadêmica.'
        );
      return policy;
    });
  }

  get(context: TokenData, policyId: string): Promise<AcademicPolicy> {
    return this.unitOfWork.read(async () => {
      if (context.role === 'teacher') await this.activePersonId(context);
      else await this.authorize(context);
      if (policyId.length !== 36 || !uuidPattern.test(policyId)) return badRequest();
      const id = policyId.toLowerCase();
      if (context.role === 'teacher' && !(await this.visibleTeacherPolicy(context, id))) return notFound();
      return this.policies.find(context.masterId, id) ?? notFound();
    });
  }

  private sign(value: string): string {
    return createHmac('sha256', this.cursorSecret).update(value).digest('base64url');
  }

  private readCursor(cursor: unknown, scope: string): { version: number; after: number } {
    if (typeof cursor !== 'string' || cursor.length > 512) return badRequest();
    const [payload, signature, extra] = cursor.split('.');
    if (extra !== undefined || this.sign(payload) !== signature) return badRequest();
    const parsed: unknown = JSON.parse(Buffer.from(payload, 'base64url').toString());
    if (
      !Array.isArray(parsed) ||
      parsed[0] !== scope ||
      typeof parsed[1] !== 'number' ||
      typeof parsed[2] !== 'number'
    )
      return badRequest();
    return { version: parsed[1], after: parsed[2] };
  }

  list(context: TokenData, query: Record<string, unknown>) {
    return this.unitOfWork.read(async () => {
      const personId = await this.authorize(context);
      const sizeInput = query['page[size]'] ?? '25';
      if (
        Object.keys(query).some(key => key !== 'page[size]' && key !== 'page[after]') ||
        typeof sizeInput !== 'string' ||
        !/^[1-9][0-9]{0,2}$/.test(sizeInput) ||
        Number(sizeInput) > 100
      )
        return badRequest();

      const size = Number(sizeInput);
      const scope = this.sign(
        JSON.stringify([personId, context.masterId, context.role, size])
      );
      const version = this.policies.current(context.masterId)?.version ?? 0;
      const cursorInput = query['page[after]'];
      const cursor =
        cursorInput === undefined ? undefined : this.readCursor(cursorInput, scope);
      if (cursor && cursor.version !== version) return staleCursor();

      const history = this.policies.history(context.masterId).reverse();
      const remaining = cursor
        ? history.filter(policy => policy.version < cursor.after)
        : history;
      const data = remaining.slice(0, size);
      let next: string | null = null;
      if (remaining.length > size) {
        const payload = Buffer.from(
          JSON.stringify([scope, version, data[data.length - 1].version])
        ).toString('base64url');
        next = payload + '.' + this.sign(payload);
      }
      return { data, page: { next } };
    });
  }

  create(context: TokenData, raw: unknown, key: unknown) {
    return this.unitOfWork.write(async () => {
      await this.authorize(context);
      if (!isAcademicCommandKey(key)) return badRequest();
      const criteria = parseAcademicPolicyCriteria(raw);
      const receipt = await this.receipts.execute(context, {
        address: { key, method: 'POST', path: academicPolicyPath },
        operationId: createOperation,
        payload: policyFingerprintBody(criteria),
        preconditions: null,
        authorize: async requester => {
          await this.authorize(requester);
        },
        apply: async () => {
          if (!criteria)
            throw new AppError(
              ErrorKindEnum.VALIDATION,
              'INVALID_POLICY',
              'Informe critérios, percentuais e recuperação válidos.'
            );
          const policy: AcademicPolicy = {
            ...criteria,
            id: Id.create().value,
            version: (this.policies.current(context.masterId)?.version ?? 0) + 1,
            createdAt: this.clock().toISOString(),
          };
          this.policies.append(context.masterId, policy);
          return { resourceIds: [policy.id], result: policy };
        },
      });
      const policy =
        this.policies.find(context.masterId, receipt.resourceIds[0]) ?? notFound();
      return { policy, receiptId: receipt.receiptId };
    });
  }
}
