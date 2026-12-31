import { z } from "zod";

export const CATALOG_MODES = ["sync", "live"] as const;
export const catalogModeSchema = z.enum(CATALOG_MODES);
export type CatalogMode = z.infer<typeof catalogModeSchema>;
