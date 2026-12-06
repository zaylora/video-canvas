import type { StorageQuota } from "@/api/storage-usage";
import service from "@/utils/requests/service";

export interface QuotaPlan {
  name: string;
  bytes: string;
  archived: boolean;
}

export interface QuotaPolicy {
  id: number;
  state: "draft" | "published" | "cancelled";
  base_id: number;
  default_bytes: string | null;
  plans: Record<string, QuotaPlan>;
  actor_id: number;
  reason: string;
  effective_at: string | null;
}

export interface QuotaPolicies {
  active: QuotaPolicy;
  draft: QuotaPolicy | null;
  pending: QuotaPolicy | null;
  history: QuotaPolicy[];
}

export interface QuotaPreview {
  id: string;
  effective_at: string | null;
  expires_at: string;
  affected: number;
  newly_over_limit: number;
  with_in_flight: number;
}

export interface QuotaEntitlement {
  revision: number;
  plan_key: string;
  override_bytes: string | null;
  grant_bytes: string;
  grant_expires_at: string | null;
}

export interface QuotaAccount {
  entitlement: QuotaEntitlement;
  quota: StorageQuota;
}

export interface QuotaAudit {
  id: number;
  target_user_id: number | null;
  actor_id: number;
  action: string;
  reason: string;
  created_at: string;
  before_value: Record<string, unknown> | null;
  after_value: Record<string, unknown> | null;
}

const policies = "/admin/storage-policies";
const account = (id: number) => `/admin/users/${id}/storage`;

export const getQuotaPolicies = () => service.get<QuotaPolicies>(policies);

export const getQuotaHistory = (beforeId?: number) =>
  service.get<QuotaPolicy[]>(`${policies}/history`, beforeId ? { before_id: beforeId } : undefined);

export const saveQuotaDraft = (
  draft: Pick<QuotaPolicy, "base_id" | "default_bytes" | "plans" | "reason"> & { draft_id: number },
) => service.put<QuotaPolicy>(`${policies}/draft`, draft);

export const previewQuotaPolicy = (draft_id: number, effective_at: string | null) =>
  service.post<QuotaPreview>(`${policies}/preview`, { draft_id, effective_at });

export const publishQuotaPolicy = (draft_id: number, preview_id: string, reason: string) =>
  service.post<QuotaPolicy>(`${policies}/publish`, { draft_id, preview_id, reason });

export const cancelQuotaPolicy = (id: number, reason: string) =>
  service.post<void>(`${policies}/${id}/cancel`, { reason });

export const getQuotaAccount = (id: number) =>
  service.get<QuotaAccount>(account(id), undefined, { silent: true });

export const setQuotaAccount = (
  id: number,
  entitlement: QuotaEntitlement,
  reason: string,
  policyId: number,
) =>
  service.put<QuotaEntitlement>(account(id), {
    ...entitlement,
    reason,
    expected_policy_id: policyId,
  });

export const getQuotaAudit = (userId?: number, beforeId?: number, action?: string) =>
  service.get<QuotaAudit[]>(
    userId === undefined ? "/admin/storage-audit" : `${account(userId)}/audit`,
    {
      before_id: beforeId,
      action,
    },
  );
