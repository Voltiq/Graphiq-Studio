/* Every filter, and lookups by id. */

import type { Params } from "../adjust";
import type { FilterDef, FilterId } from "../filter";
import { BLUR_FILTERS } from "./blur";
import { DETAIL_FILTERS } from "./detail";

export const FILTERS: FilterDef[] = [...BLUR_FILTERS, ...DETAIL_FILTERS];

export const FILTER: Record<FilterId, FilterDef> = Object.fromEntries(FILTERS.map((d) => [d.id, d])) as Record<FilterId, FilterDef>;

export function filterDefaults(d: FilterDef): Params {
  return Object.fromEntries(d.params.map((p) => [p.key, p.default]));
}
