import { X } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { DURATION, EASE_OUT_CSS, ms } from "@/lib/motion";
import { cn } from "@/lib/utils";

const guideMotion = {
  "--guide-enter": ms(DURATION.slow),
  "--guide-ease": EASE_OUT_CSS,
} as CSSProperties;

function GuideSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="grid gap-2 border-t py-4">
      <h3 className="font-semibold">{title}</h3>
      <div className="text-muted-foreground grid gap-2 leading-relaxed">{children}</div>
    </section>
  );
}

export function StorageGuide({
  id,
  stacked,
  onClose,
}: {
  id: string;
  stacked: boolean;
  onClose: () => void;
}) {
  const headingId = `${id}-heading`;
  return (
    <aside
      id={id}
      aria-labelledby={headingId}
      className={cn(
        "bg-card flex h-full min-w-0 flex-col text-sm duration-(--guide-enter) ease-(--guide-ease) motion-safe:animate-in motion-safe:fade-in",
        stacked ? "motion-safe:slide-in-from-bottom-4" : "motion-safe:slide-in-from-right-4",
      )}
      style={guideMotion}
    >
      <header className="flex shrink-0 items-start justify-between gap-2 px-4 pt-4 pb-2">
        <div className="min-w-0 space-y-1">
          <h2 id={headingId} className="text-base font-semibold">
            存储管理使用说明
          </h2>
          <p className="text-muted-foreground">
            按「用户空间、云空间、清理与释放」处理账号额度、写入服务和素材清理；先看概览，再进入对应事项。
          </p>
        </div>
        <Button variant="ghost" size="icon-sm" aria-label="关闭使用说明" onClick={onClose}>
          <X />
        </Button>
      </header>
      <div
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset"
        tabIndex={0}
        aria-label="说明正文"
      >
        <GuideSection title="从哪里开始">
          <p>先看概览顶部的当前写入状态和「待处理」清单，再按问题进入三个管理单元：</p>
          <ul className="list-disc space-y-1 pl-5">
            <li>用户空间：查看账号用量、额度来源、超额情况和临时扩容。</li>
            <li>云空间：进入云存储列表，管理存储配置、默认写入位置和检测结果。</li>
            <li>清理与释放：跟进删除失败、处理进度、清理规则和用量核对。</li>
          </ul>
          <p>
            概览中的“待处理”会把异常直接连到对应账号、存储详情或任务列表。点击“刷新概览”重新读取状态；若提示采集失败，页面可能保留上次结果，请先确认采集时间，不要把旧状态当成实时结果。
          </p>
        </GuideSection>
        <GuideSection title="用户空间：查用量与额度">
          <ol className="list-decimal space-y-1 pl-5">
            <li>点击“管理用户空间”，按账号搜索，或从概览进入超额账号、临时扩容账号筛选结果。</li>
            <li>
              先核对已用空间、当前额度、额度来源和在途预留；预留是已分配给进行中操作的空间，不等同于已写入素材。
            </li>
            <li>
              需要调整全站默认额度或套餐时，回到概览点击“配额策略”；只处理一个账号时，从该账号的存储详情调整。
            </li>
          </ol>
          <p>
            额度按“单用户覆盖优先于套餐，套餐优先于全站默认”确定；有效临时扩容会叠加到有限额度上。用户达到可用额度后，新的占用操作可能被拒绝，已存素材不会因此自动删除。临时扩容到期后额度会回落，调整前要核对到期后的额度和在途预留。
          </p>
        </GuideSection>
        <GuideSection title="配额策略：先预览，再发布">
          <ol className="list-decimal space-y-1 pl-5">
            <li>在“策略配置”编辑默认额度或套餐，填写调整原因并保存草稿。</li>
            <li>
              点击“预览影响”，检查受影响账号及额度变化；若草稿或生效版本已变化，重新加载并再次预览。
            </li>
            <li>
              确认无误后选择立即生效或定时生效。已有定时发布可查看或取消；历史版本可对比并载入，操作记录用于追溯变更。
            </li>
          </ol>
          <p>
            保存草稿不会立即改变用户额度；只有发布生效后才会应用。发布前请重点检查降额对当前用量和在途操作的影响。
          </p>
        </GuideSection>
        <GuideSection title="云空间：检查、添加和管理存储">
          <ol className="list-decimal space-y-1 pl-5">
            <li>点击“管理云空间”进入“云存储列表”。通过列表查看存储用途、当前状态及可执行操作。</li>
            <li>
              点击“新建存储”，选择服务商并填写连接信息；可先点“测试连接”检查配置，再保存。测试未通过仍可保存，但修复并测试通过前不能设为默认。
            </li>
            <li>
              点击存储行的详情图标查看配置摘要、健康检测、容量和告警；本地磁盘没有云服务商容量查询，相关项可能显示“不适用”。
            </li>
            <li>需要停止使用某个云桶时，先查看退役依赖检查和提示，再确认退役。</li>
          </ol>
          <p>
            编辑连接或更换凭证后应重新测试；修改存储位置不会搬运已有文件。页面中的登记用量是本应用素材记录的统计值，服务商显示的对象容量或账单可能采用不同口径。退役不会删除配置、凭证或云端对象，但该桶不能再被设为默认写入；退役前请确认历史素材仍可读取并已准备备份恢复方案。
          </p>
        </GuideSection>
        <GuideSection title="切换默认写入或回切">
          <ol className="list-decimal space-y-1 pl-5">
            <li>在目标存储行选择“设为默认写入”；若存在可用回切目标，按钮会显示“回切至此桶”。</li>
            <li>
              运行预检，逐项检查阻断原因、原存储和目标存储；有阻断或信息不完整时先处理问题，不要绕过核验。
            </li>
            <li>
              确认切换后回到概览查看当前写入卡和切换进度；有服务尚未同步时，从“查看切换进度”跟进。
            </li>
          </ol>
          <p>
            切换默认写入不会搬运历史素材。后续新写入使用目标桶，已开始的任务继续写入原先分配的桶，历史素材仍按原桶读取。回切也只影响后续写入。迁移素材需单独规划，迁移完成并验证读取前，必须保留原桶及其访问权限。
          </p>
        </GuideSection>
        <GuideSection title="清理与释放：检查后再处理">
          <ol className="list-decimal space-y-1 pl-5">
            <li>进入“清理与释放”查看任务状态；概览“待处理”中的删除异常可直接跳到待重试列表。</li>
            <li>
              点击“清理规则”设置适用账号、临时生成素材保留天数、回收站保留天数和到期处理方式。规则当前最多指定一个账号；规则生效前的旧素材默认保留。
            </li>
            <li>
              在“清理检查”查看候选素材及保留原因；只有检查通过的素材才可纳入处理。按规则处理旧素材时，须先在规则中允许纳入，再逐项检查并确认范围。
            </li>
            <li>
              提交前复核素材名称、账号、数量和处理方式；系统会再次核验状态。规则或素材状态变化、确认过期时，返回列表刷新并重新检查。
            </li>
          </ol>
          <p>
            到期处理可设为仅查看、移入回收站、管理员确认后删除或保留期满后自动删除。回收站中的素材仍占空间；只有原文件经确认删除后才计为释放。素材仍被项目、历史版本或任务引用，或系统无法确认引用情况时会继续保留。自动删除也会再次检查保护条件。
          </p>
        </GuideSection>
        <GuideSection title="删除失败、核对与权限">
          <p>
            对“删除待重试”的项目先点击“核对任务”查看素材、原存储和失败原因。按提示检查原存储可访问性、删除权限或版本控制后再重试；原文件是否删除尚未确认时，系统仍会计入用量。云存储对账用于核对登记记录和云端对象，发现差异后先检查证据与影响，再决定是否处理。
          </p>
          <p>
            本页的云存储配置、配额策略、清理规则和空间释放等写操作需要 super_admin
            权限。若页面显示只读提示，仍可查看已有信息，但不能执行对应写操作；请联系
            super_admin。任何永久删除均不可恢复，确认前务必检查素材和影响范围。
          </p>
        </GuideSection>
      </div>
    </aside>
  );
}
