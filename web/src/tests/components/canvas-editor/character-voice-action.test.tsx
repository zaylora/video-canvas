import { expect, spyOn, test } from "bun:test";
import i18n from "i18next";
import { toast } from "sonner";

import type { VoiceGeneration } from "@/hooks/use-voice-generation";
import { installDom } from "@/tests/helpers/dom";
import type { CanvasNode } from "@/types";
import { applyVoiceAudio, emptyCharacter } from "@/utils/characters/node-character";
import service from "@/utils/requests/service";

const generation: VoiceGeneration = {
  models: [],
  options: [],
  modelsStatus: "idle",
  model: undefined,
  unavailable: undefined,
  selectModel: () => {},
  task: { phase: "idle" },
  blockedReason: () => null,
  submitting: false,
  error: null,
  submit: async () => null,
  cancel: async () => {},
};

for (const origin of ["library", "generated", "upload"] as const) {
  test(`角色详情 · ${origin} 等来源确认后显示对应操作，切换语言不改变操作`, async () => {
    const dom = await installDom();
    const { ReactFlowProvider, useNodes } = await import("@xyflow/react");
    const { CharacterDetailDialog } =
      await import("@/components/canvas-editor/character-detail-dialog");
    const asset = { id: "238", url: "/voice.mp3", fileName: "A", kind: "audio", source: origin };
    const node: CanvasNode = {
      id: "c",
      type: "canvas",
      position: { x: 0, y: 0 },
      data: {
        kind: "character",
        label: "A",
        character: applyVoiceAudio(emptyCharacter("A"), asset, origin),
      },
    };
    let confirmSource!: () => void;
    const pending = new Promise<typeof asset>((resolve) => {
      confirmSource = () => resolve(asset);
    });
    const get = spyOn(service, "get").mockReturnValue(pending);
    const success = spyOn(toast, "success").mockReturnValue("ok");
    function Detail() {
      const [current] = useNodes<CanvasNode>();
      return (
        <CharacterDetailDialog
          open
          id={current.id}
          data={current.data}
          voiceGen={generation}
          onOpenChange={() => {}}
        />
      );
    }
    const view = await dom.mount(
      <ReactFlowProvider defaultNodes={[node]}>
        <Detail />
      </ReactFlowProvider>,
    );
    const button = (name: string) => dom.win.document.querySelector(`button[aria-label="${name}"]`);
    try {
      expect(!!button("取消音色")).toBe(false);
      expect(!!button("删除音色")).toBe(false);
      await dom.act(async () => {
        confirmSource();
      });
      const upload = origin === "upload";
      expect(button(upload ? "删除音色" : "取消音色")?.getAttribute("title")).toBe(
        upload ? "删除音色（连同素材一起删除）" : "取消音色",
      );
      await dom.act(async () => {
        await i18n.changeLanguage("en-US");
      });
      if (upload) {
        expect(button("Delete voice")?.getAttribute("title")).toBe("Delete voice and audio asset");
        expect(!!button("Unlink voice")).toBe(false);
      } else {
        expect(!!button("Delete voice")).toBe(false);
        const unlink = button("Unlink voice");
        expect(unlink?.getAttribute("title")).toBe("Unlink voice");
        await dom.click(unlink);
        expect(success).toHaveBeenCalledWith("Voice unlinked");
        expect(dom.win.document.body.textContent).toContain("No voice yet");
        expect(get).toHaveBeenCalledTimes(1);
      }
    } finally {
      await view.unmount();
      get.mockRestore();
      success.mockRestore();
      await i18n.changeLanguage("zh-CN");
      dom.restore();
    }
  });
}
