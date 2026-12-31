import service from "@/utils/requests/service";

export type DramaImportContent = "script" | "assets" | "media" | "timeline";
export type DramaImportGrouping =
  | "episode"
  | "assetType"
  | "hybrid"
  | "workflow"
  | "preserve"
  | "none";

export type DramaImportScope = {
  episodes: number[];
  content: DramaImportContent[];
  grouping: DramaImportGrouping;
};

export type DramaImportReport = {
  nodes: number;
  groups: number;
  relations: number;
  relations_omitted: number;
  scope_omissions: string[];
  gaps: string[];
  partial: boolean;
  episodes: number[];
  pending: string[];
  versions: number;
};

export type DramaImportPreview = {
  report: DramaImportReport;
  preview_token: string;
  report_digest: string;
  expires_at: string;
};

export type DramaImportJob = {
  id: string;
  drama_id?: string;
  canvas_id?: string;
  title: string;
  status: "queued" | "succeeded" | "failed" | "deleted";
  report: DramaImportReport;
  error_code?: number;
  created_at: string;
};

export type CreateDramaImport = DramaImportScope & {
  title: string;
  preview_token: string;
  report_digest: string;
  request_key: string;
};

export const previewDramaCanvasImport = (dramaId: string, scope: DramaImportScope) =>
  service.post<DramaImportPreview>(
    `/dramas/${encodeURIComponent(dramaId)}/canvas-imports/preview`,
    scope,
  );

export const createDramaCanvasImport = (dramaId: string, input: CreateDramaImport) =>
  service.post<DramaImportJob>(`/dramas/${encodeURIComponent(dramaId)}/canvas-imports`, input);

export const listDramaCanvasImports = (dramaId: string) =>
  service.get<DramaImportJob[]>(`/dramas/${encodeURIComponent(dramaId)}/canvas-imports`);

export const getDramaCanvasImport = (dramaId: string, jobId: string) =>
  service.get<DramaImportJob>(
    `/dramas/${encodeURIComponent(dramaId)}/canvas-imports/${encodeURIComponent(jobId)}`,
    undefined,
    { silent: true },
  );
