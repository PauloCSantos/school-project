import {
  isAcademicCommandKey,
  type AcademicOperationReceipts,
} from '@/modules/@shared/application/operation-receipts';
import type { UnitOfWork } from '@/modules/@shared/application/unit-of-work';
import { ErrorKindEnum, RoleUsersEnum } from '@/modules/@shared/enums/enums';
import { AppError } from '@/modules/@shared/errors/errors';
import type { TokenData } from '@/modules/@shared/type/sharedTypes';
import {
  academicMaximum,
  distribution,
} from '@/modules/evaluation-note-attendance-management/application/services/academic-distribution.service';
import type {
  AcademicDistribution,
  AcademicPolicy,
} from '@/modules/evaluation-note-attendance-management/application/public';
import type { OfferingLessonFacade } from '@/modules/schedule-lesson-management/application/public';
import {
  academicBadRequest,
  academicConflict,
  academicId,
  academicInvalid,
  academicNotFound,
  checkVersion,
  recordWithFields,
  type AcademicOfferingScheduleFacade,
  type AcademicStructureFacade,
} from '@/modules/subject-curriculum-management/application/public';

type Evaluations = AcademicDistribution['evaluations'];
type Version = { id: string; version: number };
type DistributionEnvelope = { data: AcademicDistribution; meta: { version: number } };

interface DistributionRecords {
  distributionEvaluations(
    context: TokenData,
    lessonId: string,
    linked: boolean
  ): Promise<Evaluations>;
  replaceDistributionMaxima(
    context: TokenData,
    lessonId: string,
    evaluations: Evaluations
  ): Promise<void>;
}

const operation = 'replaceAcademicDistribution';

function version(raw: unknown, key: string, fields: readonly string[]) {
  const value = recordWithFields(raw, [key, 'version', ...fields]);
  if (!value) return academicBadRequest();
  const id = value[key];
  if (
    !academicId(id) ||
    typeof value.version !== 'number' ||
    !Number.isSafeInteger(value.version) ||
    value.version < 1
  )
    return academicBadRequest();
  return { id: id.toLowerCase(), version: value.version, value };
}

function writeBody(raw: unknown) {
  const value = recordWithFields(raw, ['evaluations', 'offeringVersions']);
  if (
    !value ||
    !Array.isArray(value.evaluations) ||
    !value.evaluations.length ||
    !Array.isArray(value.offeringVersions) ||
    !value.offeringVersions.length
  )
    return academicBadRequest();

  const evaluations = value.evaluations
    .map(entry => {
      const {
        id,
        version: currentVersion,
        value,
      } = version(entry, 'evaluationId', ['maximum']);
      if (typeof value.maximum !== 'string') return academicBadRequest();
      return {
        evaluationId: id,
        version: currentVersion,
        maximum: academicMaximum(value.maximum).publish().toString(),
      };
    })
    .sort((a, b) => a.evaluationId.localeCompare(b.evaluationId));

  const offeringVersions: Version[] = value.offeringVersions.map(entry => {
    const { id, version: currentVersion } = version(entry, 'resourceId', []);
    return { id, version: currentVersion };
  });
  offeringVersions.sort((a, b) => a.id.localeCompare(b.id));

  if (
    new Set(evaluations.map(row => row.evaluationId)).size !== evaluations.length ||
    new Set(offeringVersions.map(row => row.id)).size !== offeringVersions.length
  )
    return academicInvalid(
      'INVALID_DISTRIBUTION',
      'A distribuição tem referências duplicadas.'
    );

  return { evaluations, offeringVersions };
}

export class AcademicDistributionCoordinator {
  constructor(
    private readonly unitOfWork: UnitOfWork,
    private readonly lessons: Pick<OfferingLessonFacade, 'getOfferingLesson'>,
    private readonly structure: Pick<AcademicStructureFacade, 'get'>,
    private readonly offerings: Pick<
      AcademicOfferingScheduleFacade,
      'offeringIds' | 'offering' | 'advanceOfferings'
    >,
    private readonly boundPolicy: (
      context: TokenData,
      policyId: string
    ) => Promise<AcademicPolicy>,
    private readonly advanceLesson: (
      context: TokenData,
      lessonId: string
    ) => Promise<number>,
    private readonly records: DistributionRecords,
    private readonly receipts: AcademicOperationReceipts,
    private readonly visibleGradingOfferings: (
      context: TokenData,
      lessonId: string
    ) => Promise<ReadonlySet<string>>
  ) {
    receipts.registerAuthorization(operation, async (context, [lessonId]) => {
      await this.authorizeWrite(context, lessonId);
    });
  }

  private authorizeWrite(context: TokenData, lessonId: string) {
    if (
      context.role !== RoleUsersEnum.MASTER &&
      context.role !== RoleUsersEnum.ADMINISTRATOR &&
      context.role !== RoleUsersEnum.TEACHER
    )
      throw new AppError(ErrorKindEnum.FORBIDDEN, 'FORBIDDEN', 'Ação não permitida.');

    return this.lessons.getOfferingLesson(context, lessonId);
  }

  private async scope(context: TokenData, lessonId: string, subjectId: string) {
    const linked = this.offerings.offeringIds(context, lessonId);
    const visible =
      context.role === RoleUsersEnum.STUDENT && linked.length
        ? await this.visibleGradingOfferings(context, lessonId)
        : undefined;
    const ids = linked.filter(id => !visible || visible.has(id)).sort();
    if (linked.length && !ids.length) return academicNotFound();
    const offerings = ids.map(id => this.offerings.offering(context, id));
    const ceiling = offerings.length
      ? offerings[0].subjects.find(subject => subject.subjectId === subjectId)
          ?.gradeCeiling
      : (await this.structure.get(context, 'subjects', subjectId)).data.gradeCeiling;
    if (ceiling === undefined) {
      return academicInvalid(
        'ACADEMIC_SCALE_MAPPING_REQUIRED',
        'A aula precisa de um teto associado.'
      );
    }

    const maximum = academicMaximum(ceiling);
    for (const offering of offerings) {
      const scale = offering.subjects.find(subject => subject.subjectId === subjectId)
        ?.gradeCeiling;
      if (scale === undefined || academicMaximum(scale).compare(maximum) !== 0) {
        return academicInvalid(
          'ACADEMIC_SCALE_MAPPING_REQUIRED',
          'As realizações têm escalas incompatíveis.'
        );
      }
    }
    return { offerings, ceiling };
  }

  get(context: TokenData, lessonId: string): Promise<DistributionEnvelope> {
    return this.unitOfWork.read(async () => {
      const lesson = await this.lessons.getOfferingLesson(context, lessonId);
      const { offerings, ceiling } = await this.scope(
        context,
        lesson.id,
        lesson.subjectId
      );
      const evaluations = await this.records.distributionEvaluations(
        context,
        lesson.id,
        offerings.length > 0
      );
      const criteria = await Promise.all(
        offerings.map(async ({ id, version, policyId }) => ({
          id,
          version,
          policy: await this.boundPolicy(context, policyId),
        }))
      );
      return {
        data: distribution(lesson.id, ceiling, evaluations, criteria),
        meta: { version: lesson.version },
      };
    });
  }

  replace(
    context: TokenData,
    lessonId: string,
    raw: unknown,
    match: unknown,
    key: unknown
  ): Promise<DistributionEnvelope & { receiptId: string }> {
    return this.unitOfWork.write(async () => {
      if (!academicId(lessonId) || !isAcademicCommandKey(key))
        return academicBadRequest();
      const lesson = await this.authorizeWrite(context, lessonId.toLowerCase());
      const body = writeBody(raw);
      const receipt = await this.receipts.execute(context, {
        address: {
          key,
          method: 'PUT',
          path: '/api/v1/lessons/' + lesson.id + '/academic-distribution',
        },
        operationId: operation,
        payload: body,
        preconditions: typeof match === 'string' ? match : null,
        authorize: async active => {
          await this.authorizeWrite(active, lesson.id);
        },
        apply: async () => {
          checkVersion(match, lesson.version);
          const { offerings, ceiling } = await this.scope(
            context,
            lesson.id,
            lesson.subjectId
          );
          if (!offerings.length)
            return academicInvalid(
              'ACADEMIC_MAPPING_REQUIRED',
              'Associe a aula a uma realização.'
            );
          if (offerings.some(offer => offer.state !== 'open')) {
            return academicConflict(
              'OFFERING_CONCLUDED',
              'A realização concluída permanece preservada.'
            );
          }
          const versions = new Map(
            body.offeringVersions.map(row => [row.id, row.version])
          );
          if (
            versions.size !== offerings.length ||
            offerings.some(offer => versions.get(offer.id) !== offer.version)
          ) {
            return academicConflict(
              'VERSION_CONFLICT',
              'Versão desatualizada. Consulte novamente.'
            );
          }
          distribution(lesson.id, ceiling, body.evaluations, []);
          await this.records.replaceDistributionMaxima(
            context,
            lesson.id,
            body.evaluations
          );
          await this.advanceLesson(context, lesson.id);
          const ids = offerings.map(offer => offer.id);
          this.offerings.advanceOfferings(context, ids);
          const result = await this.get(context, lesson.id);
          return {
            resourceIds: [lesson.id, ...ids],
            result: {
              ...result.data,
              evaluations: [...result.data.evaluations],
              offerings: [...result.data.offerings],
            },
            aggregateVersion: result.meta.version,
          };
        },
      });

      return {
        data: receipt.result as unknown as AcademicDistribution,
        meta: { version: receipt.aggregateVersion! },
        receiptId: receipt.receiptId,
      };
    });
  }
}
