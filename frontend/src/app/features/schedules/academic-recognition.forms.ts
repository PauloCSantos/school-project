import { AbstractControl, FormArray, FormControl, FormGroup, Validators } from '@angular/forms';
import {
  academicDecimal,
  academicScaleMaximum,
  compareAcademicDecimals,
} from '../../shared/academic-decimal';
import { academicReason } from './academic-journey.forms';
import type {
  CoveredEvaluationVersion,
  EntryScoreWrite,
  ExternalAssessment,
  FullRecognition,
  RecognitionRevisionWrite,
  RecognitionSource,
  RecognitionWrite,
} from './academic-recognition-api.service';

function text(max: number, required = false, value = '') {
  const length = Validators.maxLength(max);
  return new FormControl(value, {
    nonNullable: true,
    validators: required ? [Validators.required, Validators.pattern(/\S/), length] : [length],
  });
}

function exactDecimal(control: AbstractControl<string>) {
  return control.value && academicDecimal(control.value) === null ? { decimal: true } : null;
}

function decimal(required = false, value = '') {
  return new FormControl(value, {
    nonNullable: true,
    validators: required ? [Validators.required, exactDecimal] : [exactDecimal],
  });
}

function sourceForm() {
  return new FormGroup({
    institution: text(200, true),
    reference: text(500, true),
    evidence: text(2000),
  });
}

export function externalAssessmentForm() {
  return new FormGroup({
    label: text(160, true),
    score: decimal(true),
    maximum: decimal(),
  });
}

export function recognitionForm() {
  return new FormGroup({
    obligationId: new FormControl('', { nonNullable: true, validators: Validators.required }),
    source: sourceForm(),
    assessments: new FormArray<ReturnType<typeof externalAssessmentForm>>([]),
    originResult: text(1000),
    manualFinal: decimal(true),
    finalAttendancePercent: decimal(),
    reason: academicReason(),
  });
}

export function recognitionRevisionForm(current?: FullRecognition) {
  return new FormGroup({
    manualFinal: decimal(true, current?.manualFinal),
    finalAttendancePercent: decimal(false, current?.finalAttendancePercent),
    reason: academicReason(),
  });
}

export function entryScoreForm() {
  return new FormGroup({
    source: sourceForm(),
    score: decimal(true),
    maximum: decimal(true),
    reason: academicReason(),
  });
}

function readSource(
  raw: ReturnType<ReturnType<typeof sourceForm>['getRawValue']>,
): RecognitionSource {
  const evidence = raw.evidence.trim();
  return {
    institution: raw.institution.trim(),
    reference: raw.reference.trim(),
    ...(evidence ? { evidence } : {}),
  };
}

function within(value: string, maximum: string): boolean {
  const comparison = compareAcademicDecimals(value, maximum);
  return comparison !== null && comparison <= 0;
}

function positive(value: string): boolean {
  return compareAcademicDecimals(value, '0') === 1;
}

function readAssessment(
  raw: ReturnType<ReturnType<typeof externalAssessmentForm>['getRawValue']>,
): ExternalAssessment | null {
  const score = academicDecimal(raw.score);
  const maximum = academicDecimal(raw.maximum);
  if (score === null || (maximum !== null && (!positive(maximum) || !within(score, maximum))))
    return null;
  return { label: raw.label.trim(), score, ...(maximum !== null ? { maximum } : {}) };
}

export function recognitionWrite(
  form: ReturnType<typeof recognitionForm>,
  journey: { id: string; version: number },
  ceiling: string,
): RecognitionWrite | null {
  if (form.invalid) return null;
  const raw = form.getRawValue();
  const destinationCeiling = academicScaleMaximum(ceiling);
  const manualFinal = academicDecimal(raw.manualFinal);
  const finalAttendancePercent = academicDecimal(raw.finalAttendancePercent);
  if (
    destinationCeiling === null ||
    manualFinal === null ||
    !within(manualFinal, destinationCeiling) ||
    (finalAttendancePercent !== null && !within(finalAttendancePercent, '100'))
  )
    return null;

  const assessments: ExternalAssessment[] = [];
  for (const value of raw.assessments) {
    const assessment = readAssessment(value);
    if (!assessment) return null;
    assessments.push(assessment);
  }
  const originResult = raw.originResult.trim();
  if (!assessments.length && !originResult) return null;

  return {
    journeyId: journey.id,
    journeyVersion: journey.version,
    obligationId: raw.obligationId,
    source: readSource(raw.source),
    ...(assessments.length ? { assessments } : {}),
    ...(originResult ? { originResult } : {}),
    manualFinal,
    destinationCeiling,
    ...(finalAttendancePercent !== null ? { finalAttendancePercent } : {}),
    reason: raw.reason.trim(),
  };
}

export function recognitionRevisionWrite(
  form: ReturnType<typeof recognitionRevisionForm>,
  current: FullRecognition,
): RecognitionRevisionWrite | null {
  if (form.invalid) return null;
  const raw = form.getRawValue();
  const manualFinal = academicDecimal(raw.manualFinal);
  const attendance = academicDecimal(raw.finalAttendancePercent);
  if (
    manualFinal === null ||
    !within(manualFinal, current.destinationCeiling) ||
    (attendance !== null && !within(attendance, '100'))
  )
    return null;

  const gradeChanged = compareAcademicDecimals(manualFinal, current.manualFinal) !== 0;
  const previous = current.finalAttendancePercent;
  const frequencyChanged =
    attendance === null
      ? previous !== undefined
      : previous === undefined || compareAcademicDecimals(attendance, previous) !== 0;
  if (!gradeChanged && !frequencyChanged) return null;

  return {
    reason: raw.reason.trim(),
    ...(gradeChanged ? { manualFinal } : {}),
    ...(frequencyChanged ? { finalAttendancePercent: attendance } : {}),
  };
}

export function entryScoreWrite(
  form: ReturnType<typeof entryScoreForm>,
  coveredEvaluationIds: readonly string[],
  evaluationVersions: readonly CoveredEvaluationVersion[],
): EntryScoreWrite | null {
  if (form.invalid || !coveredEvaluationIds.length) return null;
  const ids = new Set(coveredEvaluationIds);
  const versions = new Map(evaluationVersions.map((row) => [row.resourceId, row.version]));
  if (
    ids.size !== coveredEvaluationIds.length ||
    versions.size !== evaluationVersions.length ||
    versions.size !== ids.size ||
    coveredEvaluationIds.some((id) => !versions.has(id))
  )
    return null;

  const raw = form.getRawValue();
  const score = academicDecimal(raw.score);
  const maximum = academicDecimal(raw.maximum);
  if (score === null || maximum === null || !positive(maximum) || !within(score, maximum))
    return null;

  return {
    source: readSource(raw.source),
    score,
    maximum,
    coveredEvaluationIds: [...coveredEvaluationIds],
    evaluationVersions: evaluationVersions.map((row) => ({ ...row })),
    reason: raw.reason.trim(),
  };
}
