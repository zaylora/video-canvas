import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";

import { getMeStorageUsage } from "@/api/me";
import type { StorageUsage } from "@/api/storage-usage";

type PersonalStorageUsage = {
  usage?: StorageUsage;
  loading: boolean;
  failed: boolean;
  refresh: () => void;
  revision: number;
};

const PersonalStorageUsageContext = createContext<PersonalStorageUsage | null>(null);

export function PersonalStorageUsageProvider({ children }: { children: ReactNode }) {
  const [request, setRequest] = useState({ revision: 0, foreground: true });
  const [usage, setUsage] = useState<StorageUsage>();
  const [result, setResult] = useState<{ revision: number; failed: boolean }>();
  const fetching = result?.revision !== request.revision;
  const loading = fetching && (request.foreground || !usage);
  const refresh = useCallback(() => {
    setRequest((value) => ({ revision: value.revision + 1, foreground: true }));
  }, []);

  useEffect(() => {
    let stale = false;
    void getMeStorageUsage().then(
      (next) => {
        if (stale) return;
        if (next) setUsage(next);
        setResult({ revision: request.revision, failed: next === null });
      },
      () => {
        if (!stale) setResult({ revision: request.revision, failed: true });
      },
    );
    return () => {
      stale = true;
    };
  }, [request]);

  useEffect(() => {
    if (fetching) return;
    const sync = () => {
      if (document.hidden) return;
      setRequest((value) => ({ revision: value.revision + 1, foreground: false }));
    };
    const timer = window.setTimeout(sync, 15_000);
    document.addEventListener("visibilitychange", sync);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", sync);
    };
  }, [fetching]);

  return (
    <PersonalStorageUsageContext.Provider
      value={{
        usage,
        loading,
        failed: !loading && Boolean(result?.failed),
        refresh,
        revision: request.revision,
      }}
    >
      {children}
    </PersonalStorageUsageContext.Provider>
  );
}

export function usePersonalStorageUsage() {
  const value = useContext(PersonalStorageUsageContext);
  if (!value) throw new Error("Missing PersonalStorageUsageProvider");
  return value;
}
