import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ExternalLink, Link2 } from "lucide-react";
import { toast } from "sonner";

import {
  beginBinding,
  checkMarket,
  dismissPrompt,
  shouldPrompt,
  type Connection,
} from "@/api/product-plugins/market";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/admin-ui/dialog";
import { Button } from "@/components/ui/button";
import { getRole } from "@/utils/storage/token";

/** 首页只提示一次；商城每次进入重新检查，关闭提示不影响免费安装。 */
export function MarketConnection({ home = false }: { home?: boolean }) {
  const { t } = useTranslation("admin");
  const [open, setOpen] = useState(false);
  const [connection, setConnection] = useState<Connection>();
  const [pending, setPending] = useState("");
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    async function load() {
      if (home && (getRole() !== "super_admin" || !(await shouldPrompt()).show)) return;
      const status = await checkMarket();
      if (!active) return;
      setConnection(status);
      if (!status.bound) {
        setOpen(true);
        void dismissPrompt().catch(() => undefined);
      }
    }
    void load().catch(() => {
      if (active) setFailed(true);
    });
    return () => {
      active = false;
    };
  }, [home]);
  useEffect(() => {
    if (!pending) return;
    let active = true;
    let timer: number;
    const until = Date.now() + 600000;
    async function poll() {
      if (Date.now() > until) {
        setPending("");
        setFailed(true);
        return;
      }
      try {
        const result = await checkMarket();
        if (!active) return;
        if (result.bound) {
          setConnection(result);
          setPending("");
          setOpen(false);
          setFailed(false);
          toast.success(t("market.linked"));
          return;
        }
      } catch {
        if (active) setFailed(true);
      }
      if (active) timer = window.setTimeout(() => void poll(), 5000);
    }
    timer = window.setTimeout(() => void poll(), 5000);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [pending, t]);
  async function begin(register: boolean) {
    setBusy(true);
    setFailed(false);
    try {
      const current = await checkMarket();
      setConnection(current);
      if (current.bound) {
        setOpen(false);
        return;
      }
      const result = await beginBinding();
      const url = new URL(result.url);
      if (register) url.searchParams.set("register", "1");
      setPending(url.toString());
      window.open(url.toString(), "_blank", "noopener,noreferrer");
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  if (home && !open) return null;
  return (
    <>
      {!home && (
        <Button variant="outline" disabled={!!connection?.bound} onClick={() => setOpen(true)}>
          <Link2 />
          {connection?.bound
            ? t("market.account", { account: connection.account })
            : t("market.connect")}
        </Button>
      )}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("market.connect")}</DialogTitle>
            <DialogDescription>{t("market.intro")}</DialogDescription>
          </DialogHeader>
          {connection && (
            <div className="bg-muted rounded-xl p-4 text-sm">
              {t("market.instance")} <strong className="font-mono">{connection.instance}</strong>
            </div>
          )}
          {pending ? (
            <div className="grid gap-3 text-sm">
              <p role="status">{t("market.waiting")}</p>
              <a className="underline" href={pending} target="_blank" rel="noopener noreferrer">
                {t("market.reopen")}
              </a>
            </div>
          ) : (
            <div className="grid gap-3">
              <Button disabled={busy} onClick={() => void begin(false)}>
                {t("market.login")}
                <ExternalLink />
              </Button>
              <Button variant="outline" disabled={busy} onClick={() => void begin(true)}>
                {t("market.register")}
              </Button>
            </div>
          )}
          <p className="text-muted-foreground text-xs">{t("market.permanent")}</p>
          {failed && (
            <p role="alert" className="text-destructive text-sm">
              {t("market.unavailable")}
            </p>
          )}
          <DialogFooter>
            {pending && (
              <Button variant="outline" onClick={() => setPending("")}>
                {t("market.restart")}
              </Button>
            )}
            <Button variant="ghost" onClick={() => setOpen(false)}>
              {t("market.skip")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
