import { useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

/**
 * 自定义题材 / 画风的填写弹窗。只在打开时挂载，初值来自调用方。
 * 题材留空提交等于「不指定」；画风必须写描述，否则确定不可点。
 */
export function CustomTextDialog({
  title,
  hint,
  placeholder,
  initial = "",
  maxLength = 120,
  multiline,
  allowEmpty,
  onConfirm,
  onClose,
}: {
  title: string;
  /** 一行说明，不写成长段落 */
  hint?: string;
  placeholder: string;
  initial?: string;
  maxLength?: number;
  /** 画风描述要多行 */
  multiline?: boolean;
  /** 允许留空（题材留空 = 不指定） */
  allowEmpty?: boolean;
  onConfirm: (text: string) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState(initial);
  const ready = allowEmpty || text.trim() !== "";
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent className="flex flex-col gap-4 p-5 sm:max-w-md" variant="chrome">
        <DialogHeader className="gap-1">
          <DialogTitle>{title}</DialogTitle>
          {hint && <p className="text-muted-foreground text-[13px] leading-5">{hint}</p>}
        </DialogHeader>
        {multiline ? (
          <Textarea
            autoFocus
            value={text}
            onChange={(event) => setText(event.target.value)}
            maxLength={maxLength}
            placeholder={placeholder}
            className="min-h-24 text-sm"
          />
        ) : (
          <Input
            autoFocus
            value={text}
            onChange={(event) => setText(event.target.value)}
            maxLength={maxLength}
            placeholder={placeholder}
          />
        )}
        <DialogFooter className="m-0 border-0 bg-transparent p-0">
          <Button variant="ghost" className="rounded-full" onClick={onClose}>
            取消
          </Button>
          <Button
            className="rounded-full px-6"
            disabled={!ready}
            onClick={() => onConfirm(text.trim())}
          >
            确定
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
