/** 只判断旧编辑器能否打开原始存档。版本化数据只读，不能用默认场景替代。 */
export function storedStageNotice(value: unknown) {
  if (value === undefined) return;
  if (!isRecord(value) || !Number.isSafeInteger(value.version) || Number(value.version) < 1)
    return "nodeBody.unreadable" as const;
  if (value.version !== 1 && value.version !== 2) return "nodeBody.unsupported" as const;
  if (
    !Array.isArray(value.actors) ||
    !Array.isArray(value.props) ||
    !Array.isArray(value.cameras) ||
    !Number.isFinite(value.duration) ||
    Number(value.duration) <= 0 ||
    typeof value.activeCameraId !== "string" ||
    !value.cameras.every(
      (camera) =>
        isRecord(camera) &&
        typeof camera.id === "string" &&
        (camera.keys === undefined || Array.isArray(camera.keys)),
    )
  ) {
    return "nodeBody.unreadable" as const;
  }
  return "nodeBody.unsupported" as const;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
