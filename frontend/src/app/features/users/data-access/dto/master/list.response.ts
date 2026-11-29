import { BaseProfileListItemDto } from '../base/list.response';
export type MasterItemResponseDto = BaseProfileListItemDto & { readonly cnpj: string };
