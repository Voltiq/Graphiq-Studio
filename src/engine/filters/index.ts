/* Every filter, and lookups by id. */

import type { Params } from "../adjust";
import type { FilterDef, FilterId } from "../filter";
import { BLUR_FILTERS } from "./blur";
import { DETAIL_FILTERS } from "./detail";
import { NOISE_FILTERS } from "./noise";
import { STYLISE_FILTERS } from "./stylise";
import { DISTORT_FILTERS } from "./distort";
import { RENDER_FILTERS } from "./render";

export const FILTERS: FilterDef[] = [...BLUR_FILTERS, ...DETAIL_FILTERS, ...NOISE_FILTERS, ...STYLISE_FILTERS, ...DISTORT_FILTERS, ...RENDER_FILTERS];

export const FILTER: Record<FilterId, FilterDef> = Object.fromEntries(FILTERS.map((d) => [d.id, d])) as Record<FilterId, FilterDef>;

export function filterDefaults(d: FilterDef): Params {
  return Object.fromEntries(d.params.map((p) => [p.key, p.default]));
}
