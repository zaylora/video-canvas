import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export function useCursorPage<Row, Cursor>(
  load: (cursor?: Cursor) => Promise<Row[]>,
  getCursor: (row: Row) => Cursor,
  size: number,
  revision = 0,
  initialCursors?: (Cursor | undefined)[],
) {
  const initialPage = useRef({ load, revision, cursors: initialCursors });
  const [rows, setRows] = useState<Row[]>([]);
  const [cursors, setCursors] = useState<(Cursor | undefined)[]>([undefined]);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState(false);
  const [more, setMore] = useState(false);
  const request = useRef(0);
  const lastTarget = useRef<{ cursors: (Cursor | undefined)[]; forward: boolean }>({
    cursors: [undefined],
    forward: false,
  });

  const fetchPage = useCallback(
    async (target: (Cursor | undefined)[], forward = false) => {
      const token = ++request.current;
      lastTarget.current = { cursors: target, forward };
      setBusy(true);
      setError(false);
      try {
        const next = await load(target.at(-1));
        if (token !== request.current) return;
        if (next.length || !forward) {
          setRows(next);
          setCursors(target);
        }
        setMore(next.length === size);
      } catch {
        if (token === request.current) setError(true);
      } finally {
        if (token === request.current) setBusy(false);
      }
    },
    [load, size],
  );

  useEffect(() => {
    const initial = initialPage.current;
    const restored =
      initial.load === load && initial.revision === revision ? initial.cursors : undefined;
    void fetchPage(restored ?? [undefined]);
    return () => {
      request.current += 1;
    };
  }, [fetchPage, load, revision]);

  return {
    rows,
    busy,
    error,
    page: cursors.length,
    cursors,
    previous: cursors.length > 1 ? () => void fetchPage(cursors.slice(0, -1)) : undefined,
    next:
      more && rows.length
        ? () => void fetchPage([...cursors, getCursor(rows[rows.length - 1])], true)
        : undefined,
    refresh: () => void fetchPage(cursors),
    retry: () => void fetchPage(lastTarget.current.cursors, lastTarget.current.forward),
  };
}

export function CursorPage({
  busy,
  error,
  page,
  previous,
  next,
  retry,
  top = false,
  rowCount,
  children,
}: {
  busy: boolean;
  error: boolean;
  page: number;
  previous?: () => void;
  next?: () => void;
  retry: () => void;
  top?: boolean;
  rowCount?: number;
  children?: ReactNode;
}) {
  const anchor = useRef<HTMLDivElement>(null);
  function navigate(action?: () => void) {
    if (busy || !action) return;
    if (top) anchor.current?.scrollIntoView?.({ block: "nearest" });
    action();
  }
  return (
    <>
      {top && <div ref={anchor} />}
      <div
        className={cn(
          "flex shrink-0 flex-wrap items-center justify-between gap-2 px-3 py-2",
          top ? "bg-background sticky top-0 z-10 rounded-t-xl border-b" : "border-t",
        )}
      >
        <span role="status" className="text-muted-foreground text-sm">
          第 {page} 页{rowCount !== undefined && ` · 本页 ${rowCount} 项`}
          {busy && " · 加载中"}
          {error && " · 加载失败"}
        </span>
        <div className="flex flex-wrap items-center gap-2">
          {children}
          {error && (
            <Button variant="outline" size="sm" onClick={() => navigate(retry)}>
              重试
            </Button>
          )}
          <Button
            variant="outline"
            size="sm"
            disabled={busy || !previous}
            focusableWhenDisabled
            className="aria-disabled:opacity-50"
            onClick={() => navigate(previous)}
          >
            上一页
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={busy || !next}
            focusableWhenDisabled
            className="aria-disabled:opacity-50"
            onClick={() => navigate(next)}
          >
            下一页
          </Button>
        </div>
      </div>
    </>
  );
}
