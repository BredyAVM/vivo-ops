export type B6Input = {
  clientId: number;
  advisorId?: string | null;
  orderId?: number | null;
  items: unknown[];
  extraFields: unknown;
  totalUsd: number;
  totalBs: number;
};
export type B6Decision = {
  memberId: number;
  apply: boolean;
  creditCents: number;
  creditBsCents: number;
  entryId?: string;
  variantKey?: string;
  requestId?: string;
};
export type B6Preview = Omit<B6Decision, 'apply' | 'requestId'> & {
  brand: 'vivo' | 'muerdeme';
  title: string;
  condition: string;
  reason: string | null;
  existing?: boolean;
};
