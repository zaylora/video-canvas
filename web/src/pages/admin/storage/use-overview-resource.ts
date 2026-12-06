import { useEffect, useMemo, useState } from "react";

/** 概览指标的读取结果。刷新失败时保留上次成功的数据。 */
export interface OverviewResource<Value> {
  /** 最近一次成功读取的值。 */
  data?: Value;
  /** 本轮读取尚未结束。 */
  loading: boolean;
  /** 最近一次已结束的读取是否失败。 */
  failed: boolean;
}

/** 各来源独立更新，同一视图中成功与失败的结果可并存。 */
export function useOverviewResource<Value>(
  active: boolean,
  revision: number,
  load: () => Promise<Value>,
): OverviewResource<Value> {
  const request = useMemo(() => (active ? { revision, load } : null), [active, revision, load]);
  const [snapshot, setSnapshot] = useState<{
    request: NonNullable<typeof request>;
    data?: Value;
    failed: boolean;
  }>();
  useEffect(() => {
    if (!request) return;
    let current = true;
    void request.load().then(
      (data) => {
        if (current) setSnapshot({ request, data, failed: false });
      },
      () => {
        if (current) setSnapshot((previous) => ({ request, data: previous?.data, failed: true }));
      },
    );
    return () => {
      current = false;
    };
  }, [request]);

  return {
    data: snapshot?.data,
    loading: request !== null && snapshot?.request !== request,
    failed: snapshot?.failed ?? false,
  };
}
