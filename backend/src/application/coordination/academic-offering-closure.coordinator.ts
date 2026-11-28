import type { UnitOfWork } from '@/modules/@shared/application/unit-of-work';
import { ErrorKindEnum } from '@/modules/@shared/enums/enums';
import { AppError } from '@/modules/@shared/errors/errors';
import type { TokenData } from '@/modules/@shared/type/sharedTypes';
import type { ClosedOfferingResultsGateway } from '@/modules/evaluation-note-attendance-management/application/public';
import type { AcademicPendingService } from '@/modules/evaluation-note-attendance-management/application/services/academic-pending.service';
import {
  academicBadRequest,
  academicConflict,
  checkVersion,
  recordWithFields,
  type AcademicStructureOperations,
} from '@/modules/subject-curriculum-management/application/public';
import type { AcademicOfferingsService } from '@/modules/subject-curriculum-management/application/services/academic-offerings.service';

const operation = 'closeAcademicOffering';

export class AcademicOfferingClosureCoordinator {
  constructor(
    private readonly unitOfWork: UnitOfWork,
    private readonly operations: AcademicStructureOperations,
    private readonly offerings: Pick<
      AcademicOfferingsService,
      'get' | 'closureScope' | 'conclude'
    >,
    private readonly pending: AcademicPendingService,
    private readonly results: ClosedOfferingResultsGateway,
    private readonly clock: () => Date = () => new Date()
  ) {
    this.operations.register(operation, async (context, [id]) => {
      await this.offerings.get(context, id);
    });
  }

  summary(context: TokenData, id: string) {
    return this.unitOfWork.read(async () => {
      const { offering, lessons, linkedCount } = await this.offerings.closureScope(
        context,
        id
      );
      const { items } = await this.pending.scan(context, offering, lessons, linkedCount);
      return {
        data: {
          offeringId: offering.id,
          pendingCount: items.length,
          canClose:
            (context.role === 'master' || context.role === 'administrator') &&
            offering.state === 'open' &&
            !items.length,
        },
        meta: { version: offering.version },
      };
    });
  }

  list(context: TokenData, id: string, query: Record<string, unknown>) {
    return this.unitOfWork.read(async () => {
      const { person, offering, lessons, linkedCount } =
        await this.offerings.closureScope(context, id);
      const { items } = await this.pending.scan(context, offering, lessons, linkedCount);
      return this.operations.page(items, query, [
        person,
        context.masterId,
        context.role,
        operation,
        offering.id,
      ]);
    });
  }

  close(context: TokenData, id: string, raw: unknown, match: unknown, key: unknown) {
    return this.unitOfWork.write(async () => {
      await this.operations.management(context);
      const target = await this.offerings.get(context, id);
      const body = recordWithFields(raw, ['reason']);
      const reason = body?.reason;
      if (
        !body ||
        (reason !== undefined &&
          (typeof reason !== 'string' || !reason.trim() || [...reason].length > 500))
      )
        return academicBadRequest();

      return this.operations.publish(context, {
        operationId: operation,
        method: 'POST',
        path: '/api/v1/academic/offerings/' + target.id + '/close',
        payload: typeof reason === 'string' ? { reason: reason.trim() } : {},
        match,
        key,
        authorize: async active => {
          await this.offerings.get(active, target.id);
        },
        apply: async () => {
          const { offering, lessons, linkedCount } = await this.offerings.closureScope(
            context,
            target.id
          );
          checkVersion(match, offering.version);
          if (offering.state !== 'open')
            return academicConflict(
              'OFFERING_CONCLUDED',
              'A realização já foi concluída.'
            );
          const { items, snapshots } = await this.pending.scan(
            context,
            offering,
            lessons,
            linkedCount,
            true
          );
          if (items.length)
            throw new AppError(
              ErrorKindEnum.VALIDATION,
              'OFFERING_PENDING',
              'Resolva as pendências antes de fechar a realização.',
              items.map(item => ({ field: item.resourceId, reason: item.code }))
            );
          for (const snapshot of snapshots)
            this.results.save(context.masterId, offering.id, snapshot);
          return {
            resourceIds: [offering.id],
            result: this.offerings.conclude(
              context,
              offering,
              this.clock().toISOString()
            ),
          };
        },
      });
    });
  }
}
