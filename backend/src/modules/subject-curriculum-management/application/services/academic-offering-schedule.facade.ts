import type { TokenData } from '@/modules/@shared/type/sharedTypes';
import type { AcademicStateGateway } from '../gateway/academic-state.gateway';
import { academicNotFound } from './academic-structure-operations';

/** Trusted scheduling participation after the caller authorizes the school and lesson. */
export class AcademicOfferingScheduleFacade {
  constructor(private readonly state: AcademicStateGateway) {}

  offering(context: TokenData, id: string) {
    return this.state.findOffering(context.masterId, id) ?? academicNotFound();
  }

  shift(context: TokenData, id: string) {
    return this.state.findShift(context.masterId, id) ?? academicNotFound();
  }

  offeringIds(context: TokenData, lessonId: string) {
    return this.state.offerIds(context.masterId, lessonId);
  }

  advanceOfferings(context: TokenData, offerings: readonly string[]) {
    for (const id of offerings) {
      const offering = this.offering(context, id);
      this.state.saveOffering(context.masterId, {
        ...offering,
        version: offering.version + 1,
      });
    }
  }
}
