/** Manual counterparts of the selected canonical Subject/Curriculum schemas. */
export type Kind = 'subjects' | 'curricula';
export type Subject = {
  id: string;
  name: string;
  description: string;
  state: 'active' | 'inactive' | 'pending';
  version: number;
};
export type Curriculum = {
  id: string;
  name: string;
  yearsToComplete: number;
  subjectIds: string[];
  state: 'active' | 'inactive' | 'pending';
  version: number;
};
export type RecordData = Subject | Curriculum;
export type SubjectWrite = { name: string; description: string };
export type SubjectPatch = Partial<SubjectWrite>;
export type CurriculumWrite = { name: string; yearsToComplete: number; subjectIds?: string[] };
export type CurriculumPatch = Partial<Pick<CurriculumWrite, 'name' | 'yearsToComplete'>>;
export type Write = SubjectWrite | CurriculumWrite;
export type Patch = SubjectPatch | CurriculumPatch;
export type Envelope<T> = { data: T; meta: { version: number } };
export type Page<T> = { data: T[]; page: { next: string | null } };
