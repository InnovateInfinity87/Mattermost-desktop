// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

// The leaf standing for the channel (the active tab); every other leaf is a view id
export const TAB_LEAF = 'tab';

export type Direction = 'left' | 'right' | 'up' | 'down';

// 'h' lays children out left-to-right, 'v' top-to-bottom; sizes are fractions summing to 1
export type Split = {dir: 'h' | 'v'; children: LayoutNode[]; sizes: number[]};
export type LayoutNode = string | Split;
export type Rect = {x: number; y: number; width: number; height: number};

// The smallest fraction of the whole layout a resize leaves to a child of the split it divides
export type MinSize = (child: LayoutNode) => number;
export type Gutter = {path: number[]; index: number; direction: Split['dir']; bounds: Rect};

const AXES: Record<Direction, {dir: Split['dir']; step: 1 | -1}> = {
    left: {dir: 'h', step: -1},
    right: {dir: 'h', step: 1},
    up: {dir: 'v', step: -1},
    down: {dir: 'v', step: 1},
};

function pathTo(node: LayoutNode, id: string): number[] | undefined {
    if (typeof node === 'string') {
        return node === id ? [] : undefined;
    }
    for (let i = 0; i < node.children.length; i++) {
        const path = pathTo(node.children[i], id);
        if (path) {
            return [i, ...path];
        }
    }
    return undefined;
}

export function nodeAt(root: LayoutNode, path: number[]) {
    return path.reduce<LayoutNode | undefined>((node, i) => (typeof node === 'string' ? undefined : node?.children[i]), root);
}

function splitAt(root: LayoutNode, path: number[]) {
    return nodeAt(root, path) as Split;
}

function replaceAt(root: LayoutNode, path: number[], node: LayoutNode): LayoutNode {
    if (!path.length) {
        return node;
    }
    const split = root as Split;
    return {...split, children: split.children.with(path[0], replaceAt(split.children[path[0]], path.slice(1), node))};
}

// Adds a child taking `size` of the split; the existing children shrink proportionally
function add(split: Split, index: number, node: LayoutNode, size = 1 / (split.children.length + 1)): Split {
    return {
        dir: split.dir,
        children: split.children.toSpliced(index, 0, node),
        sizes: split.sizes.map((s) => s * (1 - size)).toSpliced(index, 0, size),
    };
}

// Leaves the sizes of the remaining children untouched: normalize() redistributes the freed share
function without(split: Split, index: number): Split {
    return {dir: split.dir, children: split.children.toSpliced(index, 1), sizes: split.sizes.toSpliced(index, 1)};
}

// Drops empty splits, collapses single-child splits and rescales sizes to sum to 1. A split left with one child
// gives way to that child, which merges into the parent if it has the parent's orientation; a group that was
// already nested in a split of its own orientation stays, as in i3, so that toggling a split back restores it.
function normalize(node: LayoutNode): LayoutNode | undefined {
    if (typeof node === 'string') {
        return node;
    }
    const children: LayoutNode[] = [];
    const sizes: number[] = [];
    node.children.forEach((child, i) => {
        const normalized = normalize(child);
        const collapsed = typeof child === 'string' || child.dir !== node.dir;
        if (collapsed && typeof normalized === 'object' && normalized.dir === node.dir) {
            children.push(...normalized.children);
            sizes.push(...normalized.sizes.map((size) => size * node.sizes[i]));
        } else if (normalized) {
            children.push(normalized);
            sizes.push(node.sizes[i]);
        }
    });
    if (children.length < 2) {
        return children[0];
    }
    const total = sizes.reduce((sum, size) => sum + size, 0);
    return {dir: node.dir, children, sizes: sizes.map((size) => size / total)};
}

// Depth of the nearest ancestor split of that orientation in which the path has a sibling on that side, or -1
function sideDepth(root: LayoutNode, path: number[], dir: Split['dir'], step: number) {
    for (let depth = path.length - 1; depth >= 0; depth--) {
        const split = splitAt(root, path.slice(0, depth));
        if (split.dir === dir && split.children[path[depth] + step] !== undefined) {
            return depth;
        }
    }
    return -1;
}

// Moves the boundary between children index and index + 1 of the split at `path`.
// `first` returns the new size of child index, given its current size, the combined size of both and the fraction
// of the whole layout the split spans along its orientation; minSize returns the fraction of the whole layout a child keeps.
function divide(root: LayoutNode, path: number[], index: number, minSize: MinSize, first: (size: number, pair: number, span: number) => number) {
    const split = nodeAt(root, path);
    if (typeof split !== 'object' || index < 0 || index + 1 >= split.children.length) {
        return root;
    }
    let span = 1;
    path.forEach((child, depth) => {
        const ancestor = splitAt(root, path.slice(0, depth));
        if (ancestor.dir === split.dir) {
            span *= ancestor.sizes[child];
        }
    });
    const pair = split.sizes[index] + split.sizes[index + 1];
    const minFirst = minSize(split.children[index]) / span;
    const minSecond = minSize(split.children[index + 1]) / span;
    const size = Math.min(Math.max(first(split.sizes[index], pair, span), minFirst), pair - minSecond);
    if (pair < minFirst + minSecond || size === split.sizes[index]) {
        return root;
    }
    return replaceAt(root, path, {...split, sizes: split.sizes.toSpliced(index, 2, size, pair - size)});
}

export function leaves(root: LayoutNode): string[] {
    return typeof root === 'string' ? [root] : root.children.flatMap(leaves);
}

export function insert(root: LayoutNode, id: string, target: {beside: string; dir: Split['dir']; size?: number}): LayoutNode {
    const path = pathTo(root, target.beside);
    if (!path) {
        return root;
    }
    const parentPath = path.slice(0, -1);
    const parent = path.length ? splitAt(root, parentPath) : undefined;
    if (parent?.dir === target.dir) {
        return replaceAt(root, parentPath, add(parent, path[path.length - 1] + 1, id, target.size));
    }
    return replaceAt(root, path, add({dir: target.dir, children: [target.beside], sizes: [1]}, 1, id, target.size));
}

export function remove(root: LayoutNode, id: string): LayoutNode {
    const path = pathTo(root, id);
    if (!path?.length) {
        return path ? TAB_LEAF : root;
    }
    const parentPath = path.slice(0, -1);
    return normalize(replaceAt(root, parentPath, without(splitAt(root, parentPath), path[path.length - 1]))) ?? TAB_LEAF;
}

export function neighbor(root: LayoutNode, id: string, direction: Direction): string | undefined {
    const path = pathTo(root, id);
    const {dir, step} = AXES[direction];
    const depth = path ? sideDepth(root, path, dir, step) : -1;
    if (!path || depth < 0) {
        return undefined;
    }
    let node = splitAt(root, path.slice(0, depth)).children[path[depth] + step];
    while (typeof node !== 'string') {
        node = node.children[node.dir === dir && step < 0 ? node.children.length - 1 : 0];
    }
    return node;
}

export function move(root: LayoutNode, id: string, direction: Direction): LayoutNode {
    const path = pathTo(root, id);
    if (!path?.length) {
        return root;
    }
    const {dir, step} = AXES[direction];
    const parentPath = path.slice(0, -1);
    const parent = splitAt(root, parentPath);
    const index = path[path.length - 1];
    const sibling = parent.dir === dir ? parent.children[index + step] : undefined;
    if (typeof sibling === 'string') {
        return replaceAt(root, parentPath, {
            dir,
            children: parent.children.with(index, sibling).with(index + step, id),
            sizes: parent.sizes.with(index, parent.sizes[index + step]).with(index + step, parent.sizes[index]),
        });
    }

    // Nothing below is normalized until the end, so that the indexes in `path` stay valid
    if (sibling) {
        // A group of the same orientation is entered at the edge it is approached from
        const at = sibling.dir === dir && step > 0 ? 0 : sibling.children.length;
        const entered = {...parent, children: parent.children.with(index + step, add(sibling, at, id))};
        return normalize(replaceAt(root, parentPath, without(entered, index)))!;
    }
    let depth = path.length - 2;
    while (depth >= 0 && splitAt(root, path.slice(0, depth)).dir !== dir) {
        depth--;
    }
    if (depth < 0 && parent === root && parent.dir === dir) {
        return root;
    }
    const rest = replaceAt(root, parentPath, without(parent, index));
    if (depth < 0) {
        return normalize({dir, children: step > 0 ? [rest, id] : [id, rest], sizes: [0.5, 0.5]})!;
    }
    const ancestorPath = path.slice(0, depth);
    return normalize(replaceAt(rest, ancestorPath, add(splitAt(rest, ancestorPath), path[depth] + (step > 0 ? 1 : 0), id)))!;
}

export function resize(root: LayoutNode, id: string, direction: Direction, delta: number, minSize: MinSize): LayoutNode {
    const path = pathTo(root, id);
    const {dir, step} = AXES[direction];
    const depth = path ? sideDepth(root, path, dir, step) : -1;
    if (!path || depth < 0) {
        return root;
    }
    return divide(root, path.slice(0, depth), Math.min(path[depth], path[depth] + step), minSize, (size, _, span) => size + ((step * delta) / span));
}

export function toggleSplit(root: LayoutNode, id: string): LayoutNode {
    const path = pathTo(root, id);
    if (!path?.length) {
        return root;
    }
    const parentPath = path.slice(0, -1);
    const parent = splitAt(root, parentPath);
    return normalize(replaceAt(root, parentPath, {...parent, dir: parent.dir === 'h' ? 'v' : 'h'}))!;
}

export function setSplit(root: LayoutNode, path: number[], index: number, fraction: number, minSize: MinSize): LayoutNode {
    return divide(root, path, index, minSize, (_, pair) => fraction * pair);
}

export function rects(root: LayoutNode, bounds: Rect, opts: {gap: number; hidden?: string[]; zoomed?: string}): {panes: Map<string, Rect>; gutters: Gutter[]} {
    const panes = new Map<string, Rect>();
    const gutters: Gutter[] = [];
    if (opts.zoomed) {
        return {panes: panes.set(opts.zoomed, bounds), gutters};
    }
    const visible = (node: LayoutNode): boolean => (typeof node === 'string' ? !opts.hidden?.includes(node) : node.children.some(visible));
    const place = (node: LayoutNode, rect: Rect, path: number[]) => {
        if (typeof node === 'string') {
            panes.set(node, rect);
            return;
        }
        const horizontal = node.dir === 'h';
        const shown = node.children.flatMap((child, i) => (visible(child) ? [i] : []));
        const space = (horizontal ? rect.width : rect.height) - (opts.gap * (shown.length - 1));
        const total = shown.reduce((sum, i) => sum + node.sizes[i], 0);
        const slice = (offset: number, length: number) => (horizontal ? {...rect, x: rect.x + offset, width: length} : {...rect, y: rect.y + offset, height: length});
        let share = 0;
        let start = 0;
        shown.forEach((i, n) => {
            share += node.sizes[i];

            // Rounding the cumulative edge, not each size, is what makes the panes tile the space exactly
            const end = n === shown.length - 1 ? space : Math.round((space * share) / total);
            const offset = start + (opts.gap * n);
            place(node.children[i], slice(offset, end - start), [...path, i]);

            // A gutter resizes children index and index + 1, so there is none across a hidden child
            if (shown[n - 1] === i - 1) {
                gutters.push({path, index: i - 1, direction: node.dir, bounds: slice(offset - opts.gap, opts.gap)});
            }
            start = end;
        });
    };
    if (visible(root)) {
        place(root, bounds, []);
    }
    return {panes, gutters};
}
