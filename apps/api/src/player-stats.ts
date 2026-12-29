import type { Stat } from "@metis/contracts";

export { type Stat, statKeys } from "@metis/contracts";
export type PlayerStatVector = Readonly<Record<Stat, number>>;
