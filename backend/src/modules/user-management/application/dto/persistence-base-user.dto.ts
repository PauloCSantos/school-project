export interface IFindUserOutput {
  id: string;
  name: { fullName: string; shortName: string };
  address: {
    street: string;
    city: string;
    zip: string;
    number: number;
    avenue: string;
    state: string;
  };
  email: string;
  birthday: Date;
}

/** Structured values are stored independently of historical display names. */
export type PersonNameParts = {
  firstName: string;
  middleName?: string;
  lastName: string;
};
export type StoredBaseUser = {
  id?: string;
  email?: string | null;
  name?: Partial<IFindUserOutput['name']> | null;
  nameParts?: { [K in keyof PersonNameParts]?: PersonNameParts[K] | null } | null;
  address?:
    | { [K in keyof IFindUserOutput['address']]?: IFindUserOutput['address'][K] | null }
    | null;
  birthday?: Date | string | null;
};
