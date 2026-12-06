import { describe, expect, test } from "bun:test";

import type { QuotaPolicies, QuotaPolicy } from "@/api/storage-quota";
import { policyEdit, policyPayload } from "@/pages/admin/storage/quota-policy-form";
import { quotaBytes, quotaGiB, quotaStatus } from "@/utils/storage/quota";

describe("storage quota", () => {
  test("round-trips exact bytes beyond JavaScript's safe integer range", () => {
    for (const bytes of ["0", "1", "1610612736", "9223372036854775807"]) {
      expect(quotaBytes(quotaGiB(bytes))).toBe(bytes);
    }
  });

  test("distinguishes inherited and zero limits and rejects invalid input", () => {
    expect(quotaBytes(" ")).toBeNull();
    expect(quotaBytes("0")).toBe("0");
    expect(quotaBytes("0.1")).toBe("107374182");
    for (const invalid of ["-1", "1e3", "8589934592", "abc"]) {
      expect(() => quotaBytes(invalid)).toThrow();
    }
  });

  test("counts pending bytes towards quota and distinguishes observation mode", () => {
    expect(
      quotaStatus({ limit_bytes: "100", used_bytes: "70", reserved_bytes: "31", enforced: true }),
    ).toBe("已超额");
    expect(
      quotaStatus({ limit_bytes: "100", used_bytes: "70", reserved_bytes: "30", enforced: true }),
    ).toBe("已用尽");
    expect(
      quotaStatus({ limit_bytes: "100", used_bytes: "70", reserved_bytes: "30", enforced: false }),
    ).toBe("观察中");
  });

  test("keeps the active and draft versions that the edits started from", () => {
    const active: QuotaPolicy = {
      id: 3,
      state: "published",
      base_id: 1,
      default_bytes: "10",
      plans: {},
      actor_id: 17,
      reason: "initial",
      effective_at: "2026-12-03T00:00:00Z",
    };
    const draft: QuotaPolicy = { ...active, id: 4, state: "draft", base_id: 3 };
    const policies: QuotaPolicies = { active, draft, pending: null, history: [active] };
    const edit = { ...policyEdit(draft, policies), limit: "1" };
    const next = {
      ...policies,
      draft: { ...draft, id: 5 },
    };
    expect(policyPayload(edit)).toMatchObject({ base_id: 3, draft_id: 4 });
    expect(policyPayload(policyEdit(active, next))).toMatchObject({ base_id: 3, draft_id: 5 });
  });
});
