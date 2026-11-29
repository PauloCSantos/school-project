import type { UnitOfWork } from '@/modules/@shared/application/unit-of-work';
import Id from '@/modules/@shared/domain/value-object/id.value-object';
import type { TokenData } from '@/modules/@shared/type/sharedTypes';
import type { AcademicShift } from '../../domain/entity/academic-structure.entity';
import type { AcademicStateGateway } from '../gateway/academic-state.gateway';
import {
  type AcademicStructureOperations,
  academicBadRequest,
  academicConflict,
  academicId,
  academicInvalid,
  academicNotFound,
  checkVersion,
  integerInRange,
  nonblankText,
  recordWithFields,
  shiftPath,
} from './academic-structure-operations';

function shiftInput(raw: unknown) {
  const input = recordWithFields(raw, ['name', 'startMinute', 'endMinute']);
  if (
    !input ||
    !nonblankText(input.name, 160) ||
    !integerInRange(input.startMinute, 0, 1440) ||
    !integerInRange(input.endMinute, 0, 1440)
  )
    return null;
  return { name: input.name, startMinute: input.startMinute, endMinute: input.endMinute };
}

export class AcademicShiftsService {
  constructor(
    private readonly unitOfWork: UnitOfWork,
    private readonly state: AcademicStateGateway,
    private readonly operations: AcademicStructureOperations
  ) {
    const check = async (context: TokenData, [id]: readonly string[]) => {
      this.shift(context, id);
    };
    this.operations.register('createAcademicShift', check);
    this.operations.register('updateUnusedAcademicShift', check);
  }

  private shift(context: TokenData, id: string): AcademicShift {
    if (!academicId(id)) return academicBadRequest();
    return this.state.findShift(context.masterId, id.toLowerCase()) ?? academicNotFound();
  }

  get(context: TokenData, id: string): Promise<AcademicShift> {
    return this.unitOfWork.read(async () => {
      await this.operations.management(context);
      return this.shift(context, id);
    });
  }

  list(context: TokenData, query: Record<string, unknown>) {
    return this.unitOfWork.read(async () => {
      const person = await this.operations.management(context);
      const rows = this.state
        .listShifts(context.masterId)
        .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
      return this.operations.page(rows, query, [
        person,
        context.masterId,
        context.role,
        'shifts',
      ]);
    });
  }

  write(context: TokenData, raw: unknown, key: unknown, id?: string, match?: unknown) {
    return this.unitOfWork.write(async () => {
      await this.operations.management(context);
      const previous = id === undefined ? undefined : this.shift(context, id);
      const input = shiftInput(raw);
      return this.operations.publish(context, {
        operationId: previous ? 'updateUnusedAcademicShift' : 'createAcademicShift',
        method: previous ? 'PUT' : 'POST',
        path: id === undefined ? shiftPath : shiftPath + '/' + id,
        key,
        payload: input,
        match,
        authorize: previous
          ? async active => {
              this.shift(active, previous.id);
            }
          : undefined,
        apply: async () => {
          if (!input) return academicBadRequest();
          if (previous?.frozen)
            return academicConflict(
              'SHIFT_FROZEN',
              'O turno utilizado deve permanecer inalterado.'
            );
          if (previous) checkVersion(match, previous.version);
          if (input.startMinute >= input.endMinute)
            return academicInvalid(
              'INVALID_SHIFT_RANGE',
              'O início deve preceder o término no mesmo dia.'
            );
          const next: AcademicShift = {
            ...input,
            id: previous?.id ?? Id.create().value,
            version: (previous?.version ?? 0) + 1,
            frozen: false,
          };
          this.state.saveShift(context.masterId, next);
          return { resourceIds: [next.id], result: next };
        },
      });
    });
  }
}
