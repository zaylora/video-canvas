import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, ArrowRight, ChevronLeft, ChevronRight, Search, Sparkles } from "lucide-react";
import { Link, useLocation, useParams, useSearchParams } from "react-router";
import { useTranslation } from "react-i18next";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatNumber } from "@/i18n/format";
import { useLocale } from "@/i18n/use-locale";
import { filterSkills } from "@/utils/agent/skills";
import { useSkillCatalog } from "@/pages/canvas/agent/use-skill-catalog";
import { Cover, ExampleActions, examples, type Example } from "./examples";

/** 同一示例的推荐入口和列表卡片指向相同地址，返回时还需区分入口。 */
type ListPosition = { top: number; href: string; featured: boolean };

/** 广场里的示例和已启用的技能分别寻址，导入技能不能冒用示例内容。 */
export default function SkillsPage() {
  const { pathname } = useLocation();
  const position = useRef<ListPosition | null>(null);
  const [index, setIndex] = useState(0);
  return (
    <Gallery
      key={pathname}
      remember={(link) => {
        position.current = {
          top: document.documentElement.scrollTop,
          href: link.href,
          featured: link.hasAttribute("data-featured"),
        };
      }}
      restore={() => {
        const saved = position.current;
        position.current = null;
        return saved;
      }}
      featured={<Featured index={index} onChange={setIndex} />}
    />
  );
}

/** 详情重新获取目录，避免把上一次浏览时的可用状态带到详情。 */
function Gallery({
  remember,
  restore,
  featured,
}: {
  remember: (link: HTMLAnchorElement) => void;
  restore: () => ListPosition | null;
  featured: ReactNode;
}) {
  const { kind, name } = useParams();
  const { t, i18n } = useTranslation("home");
  const { search } = useLocation();
  const [params, setParams] = useSearchParams();
  const { skills, status, reload } = useSkillCatalog(kind !== "example");
  const list = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (kind) {
      document.documentElement.scrollTop = 0;
      return;
    }
    if (status === "loading") return;
    const saved = restore();
    if (!saved) return;
    const { top, href } = saved;
    document.documentElement.scrollTop = top;
    Array.from(list.current?.querySelectorAll("a") ?? [])
      .find((link) => link.href === href && link.hasAttribute("data-featured") === saved.featured)
      ?.focus({ preventScroll: true });
  }, [kind, status, restore]);
  const back = (
    <Link
      className="text-muted-foreground hover:text-foreground mb-6 inline-flex items-center gap-2 text-sm"
      to={"/skills" + search}
    >
      <ArrowLeft className="size-4" />
      {t("gallery.back")}
    </Link>
  );
  const notice =
    status === "loading" ? (
      <p role="status">{t("gallery.loading")}</p>
    ) : status === "error" ? (
      <div role="alert" className="flex items-center gap-3">
        {t("gallery.error")}
        <Button data-retry variant="outline" onClick={() => void reload()}>
          {t("gallery.retry")}
        </Button>
      </div>
    ) : null;
  const frame = "mx-auto w-full max-w-300 px-5 pt-5 pb-20 md:px-9";
  if (kind) {
    const example = examples.find((id) => id === name);
    const skill = skills.find((s) => s.name === name);
    return (
      <section className={frame}>
        {back}
        {kind === "skill" ? (
          (notice ??
          (skill ? (
            <article className="mx-auto max-w-2xl space-y-6 pt-8">
              <Sparkles className="text-muted-foreground size-9" aria-hidden />
              <h1 className="text-3xl font-semibold wrap-anywhere">{skill.title}</h1>
              <p className="text-muted-foreground leading-relaxed wrap-anywhere">
                {skill.description}
              </p>
              <p className="wrap-anywhere">{t("gallery.how", { title: skill.title })}</p>
              <Link className={buttonVariants({ className: "rounded-full" })} to="/canvases">
                {t("gallery.canvas")}
                <ArrowRight aria-hidden />
              </Link>
            </article>
          ) : (
            <p role="status">{t("gallery.unavailable")}</p>
          )))
        ) : kind === "example" && example ? (
          <article className="grid items-start gap-8 lg:grid-cols-[1.2fr_1fr]">
            <Cover key={example} id={example} />
            <div className="space-y-5">
              <h1 className="text-3xl font-semibold">{t(`gallery.${example}.title`)}</h1>
              <dl className="space-y-2">
                <dt className="text-muted-foreground text-sm">{t("gallery.input")}</dt>
                <dd>{t(`gallery.${example}.need`)}</dd>
                <dt className="text-muted-foreground pt-2 text-sm">{t("gallery.outcome")}</dt>
                <dd>{t(`gallery.${example}.result`)}</dd>
              </dl>
              <h2 className="text-sm font-medium">{t("gallery.prompt")}</h2>
              <blockquote className="bg-muted rounded-2xl p-5 leading-relaxed">
                {t(`gallery.${example}.text`)}
              </blockquote>
              <ExampleActions key={i18n.language} id={example} />
            </div>
          </article>
        ) : (
          <p role="status">{t("gallery.missing")}</p>
        )}
      </section>
    );
  }
  const filter = params.get("type");
  const tab = filter === "example" || filter === "skill" ? filter : "all";
  const query = params.get("q") ?? "";
  const keyword = query.trim().toLowerCase();
  const items = tab === "example" ? [] : filterSkills(skills, query);
  const cards =
    tab === "skill"
      ? []
      : examples.filter((id) =>
          [
            t(`gallery.${id}.title`),
            t(`gallery.${id}.need`),
            t(`gallery.${id}.alt`),
            t(`gallery.${id}.result`),
            t(`gallery.${id}.text`),
          ].some((value) => value.toLowerCase().includes(keyword)),
        );
  function update(field: string, value: string) {
    const next = new URLSearchParams(params);
    if (value) next.set(field, value);
    else next.delete(field);
    setParams(next, { replace: true });
  }
  return (
    <section
      className={frame}
      ref={list}
      onClickCapture={(event) => {
        if (event.metaKey || event.altKey || event.ctrlKey || event.shiftKey || event.button !== 0)
          return;
        const link = event.target instanceof Element && event.target.closest("a");
        if (link) remember(link);
      }}
    >
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-2xl font-semibold">{t("nav.skills")}</h1>
        <label className="relative w-full sm:w-72">
          <Search aria-hidden className="text-muted-foreground absolute top-2.5 left-3 size-4" />
          <Input
            type="search"
            className="rounded-full pl-9"
            value={query}
            aria-label={t("gallery.search")}
            placeholder={t("gallery.search")}
            onChange={(e) => update("q", e.target.value)}
          />
        </label>
      </div>
      {tab === "all" && !keyword && featured}
      <div className="my-6 flex flex-wrap gap-1">
        {(["all", "example", "skill"] as const).map((key) => (
          <Button
            className="rounded-full"
            key={key}
            data-filter={key}
            variant={tab === key ? "secondary" : "ghost"}
            aria-pressed={tab === key}
            onClick={() => update("type", key === "all" ? "" : key)}
          >
            {t(`gallery.${key}`)}
          </Button>
        ))}
      </div>
      <div className="grid grid-cols-1 gap-x-5 gap-y-7 sm:grid-cols-2 xl:grid-cols-3">
        {cards.map((id) => (
          <Card
            key={id}
            to={"/skills/example/" + id + search}
            title={t(`gallery.${id}.title`)}
            description={t(`gallery.${id}.result`)}
            id={id}
          />
        ))}
        {items.map((skill) => (
          <Card
            key={"skill/" + skill.name}
            to={"/skills/skill/" + encodeURIComponent(skill.name) + search}
            title={skill.title}
            description={skill.description}
            source={skill.source}
          />
        ))}
      </div>
      {tab !== "example" && notice && (
        <div className="text-muted-foreground mt-6 text-sm">{notice}</div>
      )}
      {!cards.length && !items.length && (tab === "example" || !notice) && (
        <div role="status" className="text-muted-foreground space-y-4 py-12 text-center">
          <p>{tab === "skill" && !skills.length ? t("gallery.none") : t("gallery.empty")}</p>
          <Button variant="outline" onClick={() => setParams({}, { replace: true })}>
            {t("gallery.clear")}
          </Button>
        </div>
      )}
    </section>
  );
}

function Card({
  to,
  title,
  description,
  id,
  source,
}: {
  to: string;
  title: string;
  description: string;
  id?: Example;
  source?: "builtin" | "imported";
}) {
  const { t } = useTranslation("home");
  return (
    <Link className="group min-w-0 rounded-2xl" to={to}>
      {id ? (
        <Cover id={id} />
      ) : (
        <div className="bg-muted text-muted-foreground flex aspect-video flex-col items-center justify-center gap-3 rounded-2xl text-sm">
          <Sparkles aria-hidden className="size-8" />
          {source === "builtin" ? t("gallery.builtin") : t("gallery.team")}
        </div>
      )}
      <h2 className="mt-3 flex items-center justify-between gap-2 font-medium">
        <span className="truncate">{title}</span>
        <ArrowRight className="size-4 shrink-0 opacity-50 group-hover:opacity-100" aria-hidden />
      </h2>
      <p className="text-muted-foreground mt-1 line-clamp-2 text-sm wrap-anywhere">{description}</p>
    </Link>
  );
}

function Featured({ index, onChange }: { index: number; onChange: (index: number) => void }) {
  const { t } = useTranslation("home");
  const { locale } = useLocale();
  const id = examples[index]!;
  return (
    <div className="bg-muted/50 grid items-center overflow-hidden rounded-2xl lg:grid-cols-[2fr_3fr]">
      <div className="order-2 space-y-5 p-5 lg:order-1 lg:p-8">
        <h2 className="text-balance text-2xl font-semibold lg:text-3xl">
          {t(`gallery.${id}.title`)}
        </h2>
        <p className="text-muted-foreground">{t(`gallery.${id}.result`)}</p>
        <Link
          className={buttonVariants({ className: "rounded-full" })}
          data-featured
          to={"/skills/example/" + id}
        >
          {t("gallery.detail")}
          <ArrowRight aria-hidden />
        </Link>
        <div className="flex items-center gap-3">
          <Button
            variant="outline"
            size="icon-sm"
            className="rounded-full"
            aria-label={t("gallery.prev")}
            onClick={() => onChange((index + examples.length - 1) % examples.length)}
          >
            <ChevronLeft />
          </Button>
          <span aria-live="polite" className="text-muted-foreground text-xs tabular-nums">
            {t("gallery.position", {
              current: formatNumber(index + 1, locale),
              total: formatNumber(examples.length, locale),
            })}
          </span>
          <Button
            variant="outline"
            size="icon-sm"
            className="rounded-full"
            aria-label={t("gallery.next")}
            onClick={() => onChange((index + 1) % examples.length)}
          >
            <ChevronRight />
          </Button>
        </div>
      </div>
      <div className="order-1 lg:order-2">
        <Cover key={id} id={id} />
      </div>
    </div>
  );
}
