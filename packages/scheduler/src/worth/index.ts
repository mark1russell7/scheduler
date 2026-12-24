/**
 * The entry `/worth`: the worth of each item over a graph of impacts.
 *
 * - The direct value of an item is its value points for each day times the days of the horizon, plus its one-time value.
 * - An item with an edge makes its target faster. The target then ships earlier, so its value starts earlier.
 *   The saved time of a target is its hours times `1 - 1 / factor`. The edge brings forward the value of the target for that time.
 * - The target can make other items faster too. Thus the worth goes along the paths: `gain = F (direct + damping x gain)`.
 *   The worth is the direct value plus the gain. The first edge of a path has no damping, and each later edge has it one time.
 * - The iteration starts at a gain of 0 and only goes up. No gain goes above the direct value of all items. Thus a cycle has an end.
 * - An edge names one item or a group. A group edge counts for each member of the group, and not for the item of the edge.
 * - A factor of 1 or less gives no gain, so an added edge does not lower a worth.
 * - The module is pure. The items, the groups and the edges are data, and the module reads no clock.
 *
 * This worth is a closed calculation over the hours of the items. The simulator of the entry `/simulate` gives another worth:
 * the value that a run loses when it does not have the item.
 */

const HOURS_PER_DAY = 24;

/** The default count of the days of the horizon of a worth. */
export const WORTH_HORIZON_DAYS = 30;

/** The part of the gain that each later edge of a path keeps. */
export const WORTH_DAMPING = 0.85;

/** An edge of the impact graph: the target gets faster by the factor. */
export interface WorthEdge {
  /** The ref of an item, or the id of a group. A ref wins when an item and a group have the same id. */
  readonly to: string;
  /** The new rate of the target divided by its old rate. */
  readonly factor: number;
}

/** A group of an item, for example its area. */
export interface WorthGroup {
  /** The id of the group. */
  readonly id: string;
  /** The part of the hours of the item that a faster group makes shorter, from 0 to 1. */
  readonly share: number;
}

/** One item of the graph. */
export interface WorthItem {
  /** The id of the item. Two items do not have the same ref. */
  readonly ref: string;
  /** The value points for each day after the item ships. */
  readonly value: number;
  /** The value points that come one time. */
  readonly valueOnce?: number | undefined;
  /** The hours of work of the item. It is above 0. */
  readonly hours: number;
  /** The groups of the item, each with its share. */
  readonly groups?: readonly WorthGroup[] | undefined;
  /** The edges of the item: the items and the groups that it makes faster. */
  readonly speeds?: readonly WorthEdge[] | undefined;
}

/** The math of one edge. */
export interface WorthEdgeMath extends WorthEdge {
  /** The kind of the target. An edge with the kind `none` has no target in the input, so it gives 0. */
  readonly kind: "item" | "group" | "none";
  /** The count of the items that get faster. */
  readonly targets: number;
  /** The sum of the saved hours of the targets. */
  readonly savedHours: number;
  /** The direct value that the edge brings forward in its targets. */
  readonly direct: number;
  /** The value that the targets bring forward in other items, along the paths after this edge. */
  readonly through: number;
}

/** The worth of one item, with its math. */
export interface ItemWorth {
  /** The id of the item. */
  readonly ref: string;
  /** The value of the item itself over the horizon. */
  readonly direct: number;
  /** The value that the item brings forward in other items. */
  readonly gain: number;
  /** The direct value plus the gain. */
  readonly worth: number;
  /** The hours of work of the item. */
  readonly hours: number;
  /** The worth divided by the hours. */
  readonly perHour: number;
  /** The math of each edge of the item, in the order of the input. */
  readonly edges: readonly WorthEdgeMath[];
}

/** The options of the calculation. */
export interface WorthOptions {
  /** The part of the gain that each later edge of a path keeps, from 0 to 1. The default is `WORTH_DAMPING`. */
  readonly damping?: number | undefined;
  /** The largest count of the steps of the iteration. The default is 200. */
  readonly maxSteps?: number | undefined;
  /** The iteration stops when no gain changes by more than this part of the direct value of all items. */
  readonly tolerance?: number | undefined;
}

/** The worth of each item, with the facts of the iteration. */
export interface WorthResult {
  /** The days of the horizon. */
  readonly horizonDays: number;
  /** The damping of the calculation. */
  readonly damping: number;
  /** The items in the order of the input. */
  readonly items: readonly ItemWorth[];
  /** The count of the steps of the iteration. */
  readonly steps: number;
  /** The value `true` tells that the last step changed no gain by more than the tolerance. */
  readonly converged: boolean;
  /** The count of the items whose gain is at the limit: the direct value of all items. */
  readonly capped: number;
}

/** The options of the paths of an item. */
export interface WorthPathOptions {
  /** The part of the gain that each later edge of a path keeps, from 0 to 1. The default is `WORTH_DAMPING`. */
  readonly damping?: number | undefined;
  /** The largest count of the edges of a path, 1 or more. The default is 4. */
  readonly maxEdges?: number | undefined;
  /** The largest count of the paths. The default is 10. */
  readonly limit?: number | undefined;
}

/** One path from an item: its refs, and the direct value that the path brings forward at its end. The last ref can be a group. */
export interface WorthPath {
  /** The refs of the path, from the item. */
  readonly refs: readonly string[];
  /** The direct value that the path brings forward at its end. */
  readonly worth: number;
}

/** One edge that comes in to an item, with the value of this item that it brings forward. */
export interface WorthEdgeIn {
  /** The ref of the item that has the edge. */
  readonly from: string;
  /** The target of the edge: the item, or a group of the item. */
  readonly to: string;
  /** The factor of the edge. */
  readonly factor: number;
  /** The value of the item that the edge brings forward, with the gain of the item. */
  readonly worth: number;
}

const positive = (value: number | undefined): number => (value !== undefined && Number.isFinite(value) && value > 0 ? value : 0);
const within = (value: number, max: number): number => Math.min(max, positive(value));

/** This function gives the part of the time that a factor saves, from 0 to 1. A factor of 1 or less saves nothing. */
export function savedPart(factor: number): number {
  return factor > 1 ? 1 - 1 / factor : 0;
}

/**
 * This function gives the problems of the items of a graph. An empty list is a good graph.
 *
 * `worthOf` does not refuse a graph with a problem. It reads a bad number as 0, and an edge to a repeated ref goes to its last item.
 * An edge with no target is not a problem, because a caller can give a part of a graph.
 */
export function worthProblems(items: readonly WorthItem[]): string[] {
  const problems: string[] = [];
  const refs = new Set<string>();
  const good = (value: number): boolean => Number.isFinite(value) && value >= 0;
  for (const { ref, value, valueOnce, hours, groups = [], speeds = [] } of items) {
    if (refs.has(ref)) problems.push(`The item ${ref} is in the list two times.`);
    refs.add(ref);
    if (!good(value)) problems.push(`The item ${ref} needs a value of 0 or more.`);
    if (valueOnce !== undefined && !good(valueOnce)) problems.push(`The item ${ref} needs a one-time value of 0 or more.`);
    if (!good(hours) || hours === 0) problems.push(`The item ${ref} needs hours above 0.`);
    if (new Set(groups.map((group) => group.id)).size < groups.length) problems.push(`The item ${ref} has a group two times.`);
    for (const { id, share } of groups) if (!good(share) || share > 1) problems.push(`The item ${ref} needs a share from 0 to 1 in the group ${id}.`);
    for (const { to, factor } of speeds) if (!good(factor)) problems.push(`The edge of ${ref} to ${to} needs a factor of 0 or more.`);
  }
  for (const id of new Set(items.flatMap((item) => (item.groups ?? []).map((group) => group.id)))) {
    if (refs.has(id)) problems.push(`The id ${id} is the ref of an item and the id of a group.`);
  }
  return problems;
}

interface Node {
  readonly item: WorthItem;
  readonly direct: number;
  readonly hours: number;
  /** The hours of the item as a part of the horizon, 1 at most. */
  readonly span: number;
  /** The share of the item in each of its groups. */
  readonly shares: ReadonlyMap<string, number>;
}

interface Graph {
  readonly nodes: readonly Node[];
  readonly byRef: ReadonlyMap<string, Node>;
  readonly groups: ReadonlyMap<string, readonly Node[]>;
}

/** This function gives the graph of the items: its nodes, the node of each ref and the members of each group. */
function graphOf(items: readonly WorthItem[], horizonDays: number): Graph {
  const nodes = items.map((item): Node => {
    const hours = positive(item.hours);
    return {
      item,
      direct: positive(item.value) * horizonDays + positive(item.valueOnce),
      hours,
      span: horizonDays > 0 ? Math.min(1, hours / HOURS_PER_DAY / horizonDays) : 0,
      shares: new Map((item.groups ?? []).map((group) => [group.id, within(group.share, 1)])),
    };
  });
  const groups = new Map<string, Node[]>();
  for (const node of nodes) {
    for (const id of node.shares.keys()) {
      const members = groups.get(id);
      if (members) members.push(node);
      else groups.set(id, [node]);
    }
  }
  return { nodes, byRef: new Map(nodes.map((node) => [node.item.ref, node])), groups };
}

/** This function gives the sum of a number over the targets of an edge, each with its share. The item of the edge is not a target. */
function overTargets(graph: Graph, from: Node, to: string, sums: ReadonlyMap<string, number>, of: (node: Node) => number): number {
  const target = graph.byRef.get(to);
  if (target !== undefined) return target === from ? 0 : of(target);
  const own = from.shares.get(to);
  return Math.max(0, (sums.get(to) ?? 0) - (own === undefined ? 0 : own * of(from)));
}

/** This function gives the sum of a number over each group, so a group edge needs no walk over its members. */
function groupSums(graph: Graph, of: (node: Node) => number): Map<string, number> {
  return new Map([...graph.groups].map(([id, members]) => [id, members.reduce((sum, node) => sum + (node.shares.get(id) ?? 0) * of(node), 0)]));
}

/** This function gives the worth of each item over the horizon, with the math of each edge. The module text gives the rules. */
export function worthOf(items: readonly WorthItem[], horizonDays: number = WORTH_HORIZON_DAYS, options: WorthOptions = {}): WorthResult {
  const damping = within(options.damping ?? WORTH_DAMPING, 1);
  const maxSteps = options.maxSteps ?? 200;
  const days = positive(horizonDays);
  const graph = graphOf(items, days);
  const limit = graph.nodes.reduce((sum, node) => sum + node.direct, 0);
  const tolerance = (options.tolerance ?? 1e-9) * limit;
  let gains = new Map<Node, number>(graph.nodes.map((node) => [node, 0]));
  let steps = 0;
  let converged = false;
  while (!converged && steps < maxSteps) {
    const flow = (node: Node): number => node.span * (node.direct + damping * (gains.get(node) ?? 0));
    const sums = groupSums(graph, flow);
    const next = new Map<Node, number>();
    let change = 0;
    for (const node of graph.nodes) {
      let gain = 0;
      for (const edge of node.item.speeds ?? []) gain += savedPart(edge.factor) * overTargets(graph, node, edge.to, sums, flow);
      gain = Math.min(limit, gain);
      change = Math.max(change, Math.abs(gain - (gains.get(node) ?? 0)));
      next.set(node, gain);
    }
    gains = next;
    steps += 1;
    converged = change <= tolerance;
  }
  const directFlow = (node: Node): number => node.span * node.direct;
  const throughFlow = (node: Node): number => node.span * damping * (gains.get(node) ?? 0);
  const hoursOf = (node: Node): number => node.hours;
  const sums = { direct: groupSums(graph, directFlow), through: groupSums(graph, throughFlow), hours: groupSums(graph, hoursOf) };
  const worths = graph.nodes.map((node): ItemWorth => {
    const edges = (node.item.speeds ?? []).map((edge): WorthEdgeMath => {
      const part = savedPart(edge.factor);
      const members = graph.byRef.has(edge.to) ? null : graph.groups.get(edge.to);
      const kind = members === null ? "item" : members === undefined ? "none" : "group";
      const targets = members ? members.length - Number(node.shares.has(edge.to)) : Number(kind === "item" && graph.byRef.get(edge.to) !== node);
      return {
        to: edge.to,
        factor: edge.factor,
        kind,
        targets,
        savedHours: part * overTargets(graph, node, edge.to, sums.hours, hoursOf),
        direct: part * overTargets(graph, node, edge.to, sums.direct, directFlow),
        through: part * overTargets(graph, node, edge.to, sums.through, throughFlow),
      };
    });
    const gain = gains.get(node) ?? 0;
    const worth = node.direct + gain;
    return { ref: node.item.ref, direct: node.direct, gain, worth, hours: node.hours, perHour: node.hours > 0 ? worth / node.hours : 0, edges };
  });
  return { horizonDays: days, damping, items: worths, steps, converged, capped: limit > 0 ? [...gains.values()].filter((gain) => gain >= limit).length : 0 };
}

/**
 * This function gives the paths of the item `ref` that bring forward the most value, the largest first.
 * A path goes over items and does not go to an item two times. A group ends a path, with the direct value of all its members.
 */
export function worthPaths(items: readonly WorthItem[], ref: string, horizonDays: number = WORTH_HORIZON_DAYS, options: WorthPathOptions = {}): WorthPath[] {
  const damping = within(options.damping ?? WORTH_DAMPING, 1);
  const maxEdges = options.maxEdges ?? 4;
  const graph = graphOf(items, positive(horizonDays));
  const flow = (node: Node): number => node.span * node.direct;
  const sums = groupSums(graph, flow);
  const paths: WorthPath[] = [];
  const walk = (node: Node, refs: readonly string[], part: number): void => {
    for (const edge of node.item.speeds ?? []) {
      const next = part * savedPart(edge.factor);
      if (next <= 0 || refs.includes(edge.to)) continue;
      const worth = next * overTargets(graph, node, edge.to, sums, flow);
      const path = [...refs, edge.to];
      if (worth > 0) paths.push({ refs: path, worth });
      const target = graph.byRef.get(edge.to);
      if (target !== undefined && path.length <= maxEdges) walk(target, path, next * target.span * damping);
    }
  };
  const start = graph.byRef.get(ref);
  if (start !== undefined) walk(start, [ref], 1);
  return paths.sort((a, b) => b.worth - a.worth || a.refs.length - b.refs.length).slice(0, options.limit ?? 10);
}

/**
 * This function gives the edges of other items that make the item `ref` faster, the largest first.
 * The input `result` is the worth of the same items.
 * Edges of the same value go in the code-unit order of their items. Thus the locale of the host does not change the list.
 */
export function worthEdgesIn(items: readonly WorthItem[], ref: string, result: WorthResult): WorthEdgeIn[] {
  const graph = graphOf(items, result.horizonDays);
  const target = graph.byRef.get(ref);
  const own = result.items.find((item) => item.ref === ref);
  if (target === undefined || own === undefined) return [];
  const flow = target.span * (own.direct + result.damping * own.gain);
  const shareOf = (to: string): number => (to === ref ? 1 : graph.byRef.has(to) ? 0 : (target.shares.get(to) ?? 0));
  return graph.nodes
    .filter((node) => node !== target)
    .flatMap((node) =>
      (node.item.speeds ?? []).flatMap((edge): WorthEdgeIn[] => {
        const share = shareOf(edge.to);
        return share > 0 ? [{ from: node.item.ref, to: edge.to, factor: edge.factor, worth: savedPart(edge.factor) * share * flow }] : [];
      }),
    )
    .sort((a, b) => b.worth - a.worth || (a.from < b.from ? -1 : Number(a.from > b.from)));
}
