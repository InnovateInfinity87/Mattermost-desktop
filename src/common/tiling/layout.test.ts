// Copyright (c) 2016-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import type {Direction, LayoutNode, Rect, Split} from './layout';
import {TAB_LEAF, insert, leaves, move, neighbor, rects, remove, resize, setSplit, toggleSplit} from './layout';

const h = (children: LayoutNode[], sizes = children.map(() => 1 / children.length)): Split => ({dir: 'h', children, sizes});
const v = (children: LayoutNode[], sizes = children.map(() => 1 / children.length)): Split => ({dir: 'v', children, sizes});

// Structure without sizes, e.g. h[tab v[a b]]
const shape = (node: LayoutNode): string => (typeof node === 'string' ? node : `${node.dir}[${node.children.map(shape).join(' ')}]`);
const sizesOf = (node: LayoutNode) => (node as Split).sizes;

function expectValid(node: LayoutNode) {
    if (typeof node === 'string') {
        return;
    }
    expect(node.children.length).toBeGreaterThanOrEqual(2);
    expect(node.sizes).toHaveLength(node.children.length);
    expect(node.sizes.reduce((sum, size) => sum + size, 0)).toBeCloseTo(1, 9);
    node.sizes.forEach((size) => expect(size).toBeGreaterThan(0));
    node.children.forEach((child) => {
        expect(typeof child === 'object' && child.dir === node.dir).toBe(false);
        expectValid(child);
    });
}

function expectSizes(actual: number[], expected: number[]) {
    expect(actual).toHaveLength(expected.length);
    actual.forEach((size, i) => expect(size).toBeCloseTo(expected[i], 9));
}

const deepFreeze = <T extends LayoutNode>(node: T): T => {
    if (typeof node === 'object') {
        node.children.forEach(deepFreeze);
        Object.freeze(node.children);
        Object.freeze(node.sizes);
    }
    return Object.freeze(node);
};

// tab | (a over (b | c)), frozen so that any mutation by an operation throws
const nested = deepFreeze(h([TAB_LEAF, v(['a', h(['b', 'c'])])], [0.6, 0.4]));
const DIRECTIONS: Direction[] = ['left', 'right', 'up', 'down'];

describe('common/tiling/layout', () => {
    describe('leaves', () => {
        it('should list leaves in layout order', () => {
            expect(leaves(TAB_LEAF)).toEqual([TAB_LEAF]);
            expect(leaves(nested)).toEqual([TAB_LEAF, 'a', 'b', 'c']);
        });
    });

    describe('insert', () => {
        it('should split a lone leaf evenly by default', () => {
            expect(insert(TAB_LEAF, 'a', {beside: TAB_LEAF, dir: 'h'})).toEqual(h([TAB_LEAF, 'a'], [0.5, 0.5]));
        });

        it('should give the new leaf the requested size', () => {
            expectSizes(sizesOf(insert(TAB_LEAF, 'a', {beside: TAB_LEAF, dir: 'h', size: 0.3})), [0.7, 0.3]);
        });

        it('should become the next sibling when the parent has the same orientation', () => {
            const root = insert(h([TAB_LEAF, 'a', 'b'], [0.5, 0.25, 0.25]), 'c', {beside: 'a', dir: 'h'});
            expect(shape(root)).toBe('h[tab a c b]');
            expectSizes(sizesOf(root), [0.375, 0.1875, 0.25, 0.1875]);
            expectValid(root);
        });

        it('should shrink the siblings proportionally to make room for an explicit size', () => {
            const root = insert(h([TAB_LEAF, 'a'], [0.75, 0.25]), 'b', {beside: 'a', dir: 'h', size: 0.2});
            expect(shape(root)).toBe('h[tab a b]');
            expectSizes(sizesOf(root), [0.6, 0.2, 0.2]);
        });

        it('should replace the leaf by a new split when the parent has the other orientation', () => {
            const root = insert(h([TAB_LEAF, 'a'], [0.7, 0.3]), 'b', {beside: 'a', dir: 'v', size: 0.25});
            expect(shape(root)).toBe('h[tab v[a b]]');
            expectSizes(sizesOf(root), [0.7, 0.3]);
            expectSizes(sizesOf((root as Split).children[1]), [0.75, 0.25]);
            expectValid(root);
        });

        it('should insert inside a nested split', () => {
            const root = insert(nested, 'd', {beside: 'b', dir: 'h'});
            expect(shape(root)).toBe('h[tab v[a h[b d c]]]');
            expectValid(root);
        });

        it('should return the same root when the target leaf does not exist', () => {
            expect(insert(nested, 'd', {beside: 'missing', dir: 'h'})).toBe(nested);
        });
    });

    describe('remove', () => {
        it('should redistribute the freed share proportionally', () => {
            const root = remove(h([TAB_LEAF, 'a', 'b'], [0.5, 0.3, 0.2]), 'a');
            expect(shape(root)).toBe('h[tab b]');
            expectSizes(sizesOf(root), [0.5 / 0.7, 0.2 / 0.7]);
        });

        it('should collapse a split left with a single child', () => {
            const root = remove(h([TAB_LEAF, v(['a', 'b'])], [0.6, 0.4]), 'a');
            expect(root).toEqual(h([TAB_LEAF, 'b'], [0.6, 0.4]));
        });

        it('should flatten a split that ends up in a parent of the same orientation', () => {
            const root = remove(nested, 'a');
            expect(shape(root)).toBe('h[tab b c]');
            expectSizes(sizesOf(root), [0.6, 0.2, 0.2]);
        });

        it('should collapse the root', () => {
            expect(remove(v([h([TAB_LEAF, 'a'], [0.7, 0.3]), 'b']), 'b')).toEqual(h([TAB_LEAF, 'a'], [0.7, 0.3]));
        });

        it('should yield the plain tab leaf when the last other leaf goes', () => {
            expect(remove(h([TAB_LEAF, 'a']), 'a')).toBe(TAB_LEAF);
            expect(remove('a', 'a')).toBe(TAB_LEAF);
        });

        it('should return the same root when the leaf does not exist', () => {
            expect(remove(nested, 'missing')).toBe(nested);
        });

        it('should keep the tree valid whichever leaf is removed', () => {
            leaves(nested).forEach((id) => {
                const root = remove(nested, id);
                expectValid(root);
                expect(leaves(root)).toEqual(leaves(nested).filter((leaf) => leaf !== id));
            });
        });
    });

    describe('neighbor', () => {
        it.each<[string, Direction, string | undefined]>([
            [TAB_LEAF, 'right', 'a'],
            [TAB_LEAF, 'left', undefined],
            [TAB_LEAF, 'up', undefined],
            [TAB_LEAF, 'down', undefined],
            ['a', 'left', TAB_LEAF],
            ['a', 'right', undefined],
            ['a', 'up', undefined],
            ['a', 'down', 'b'],
            ['b', 'left', TAB_LEAF],
            ['b', 'right', 'c'],
            ['b', 'up', 'a'],
            ['b', 'down', undefined],
            ['c', 'left', 'b'],
            ['c', 'right', undefined],
            ['c', 'up', 'a'],
            ['c', 'down', undefined],
        ])('should go from %s %s to %s', (id, direction, expected) => {
            expect(neighbor(nested, id, direction)).toBe(expected);
        });

        it('should pick the leaf nearest to the edge it comes from', () => {
            const root = h([v(['a', h(['b', 'c'])]), TAB_LEAF, v([h(['d', 'e']), 'f'])]);
            expect(neighbor(root, TAB_LEAF, 'left')).toBe('a');
            expect(neighbor(root, TAB_LEAF, 'right')).toBe('d');
            expect(neighbor(v([h(['a', 'b']), 'c']), 'c', 'up')).toBe('a');
            expect(neighbor(h([TAB_LEAF, h(['a', 'b'])]), TAB_LEAF, 'right')).toBe('a');
            expect(neighbor(h([h(['a', 'b']), TAB_LEAF]), TAB_LEAF, 'left')).toBe('b');
        });

        it('should return undefined for an unknown leaf or a lone leaf', () => {
            expect(neighbor(nested, 'missing', 'left')).toBeUndefined();
            expect(neighbor(TAB_LEAF, TAB_LEAF, 'left')).toBeUndefined();
        });
    });

    describe('move', () => {
        it('should enter a group of the same orientation at the edge it comes from', () => {
            expect(shape(move(h(['a', h(['b', 'c'])]), 'a', 'right'))).toBe('h[a b c]');
            expect(shape(move(h([h(['b', 'c']), 'a']), 'a', 'left'))).toBe('h[b c a]');
        });

        it('should swap with an adjacent leaf, sizes travelling with the leaves', () => {
            const root = h([TAB_LEAF, 'a', 'b'], [0.5, 0.3, 0.2]);
            expect(move(root, 'a', 'right')).toEqual(h([TAB_LEAF, 'b', 'a'], [0.5, 0.2, 0.3]));
            expect(move(root, 'a', 'left')).toEqual(h(['a', TAB_LEAF, 'b'], [0.3, 0.5, 0.2]));
        });

        it('should be a no-op at the edge of a root of the same orientation', () => {
            const root = h([TAB_LEAF, 'a']);
            expect(move(root, 'a', 'right')).toBe(root);
            expect(move(root, TAB_LEAF, 'left')).toBe(root);
        });

        it('should be a no-op for a lone or unknown leaf', () => {
            expect(move(TAB_LEAF, TAB_LEAF, 'left')).toBe(TAB_LEAF);
            expect(move(nested, 'missing', 'left')).toBe(nested);
        });

        it('should enter an adjacent split', () => {
            const root = move(h([TAB_LEAF, v(['a', 'b']), 'c'], [0.5, 0.3, 0.2]), 'c', 'left');
            expect(shape(root)).toBe('h[tab v[a b c]]');
            expectSizes(sizesOf(root), [0.5 / 0.8, 0.3 / 0.8]);
            expectSizes(sizesOf((root as Split).children[1]), [1 / 3, 1 / 3, 1 / 3]);
        });

        it('should collapse the split it leaves when entering another', () => {
            const root = move(v([h(['a', 'b']), TAB_LEAF]), TAB_LEAF, 'up');
            expect(shape(root)).toBe('h[a b tab]');
            expectValid(root);
        });

        it('should move out of a parent of the other orientation, next to it', () => {
            const column = h([TAB_LEAF, v(['a', 'b', 'c'])], [0.6, 0.4]);
            expect(shape(move(column, 'b', 'left'))).toBe('h[tab b v[a c]]');
            expect(shape(move(column, 'b', 'right'))).toBe('h[tab v[a c] b]');
            expectSizes(sizesOf(move(column, 'b', 'right')), [0.4, 0.4 * (2 / 3), 1 / 3]);
        });

        it('should collapse the parent it moves out of', () => {
            const root = move(h([TAB_LEAF, v(['a', 'b'])]), 'a', 'left');
            expect(shape(root)).toBe('h[tab a b]');
            expectValid(root);
        });

        it('should move out of the edge of its parent to the nearest ancestor of that orientation', () => {
            const root = h([TAB_LEAF, v(['a', h(['b', 'c'])]), 'd']);
            expect(shape(move(root, 'c', 'right'))).toBe('h[tab v[a b] c d]');
            expect(shape(move(root, 'b', 'left'))).toBe('h[tab b v[a c] d]');
        });

        it('should wrap the root when no ancestor has that orientation', () => {
            const root = h([TAB_LEAF, 'a', 'b'], [0.5, 0.25, 0.25]);
            const down = move(root, 'a', 'down');
            expect(shape(down)).toBe('v[h[tab b] a]');
            expectSizes(sizesOf(down), [0.5, 0.5]);
            expectSizes(sizesOf((down as Split).children[0]), [2 / 3, 1 / 3]);
            expect(shape(move(root, 'a', 'up'))).toBe('v[a h[tab b]]');
        });

        it('should wrap the root from the edge of a nested parent', () => {
            expect(shape(move(v([h(['a', 'b', 'c']), TAB_LEAF]), 'a', 'left'))).toBe('h[a v[h[b c] tab]]');
            expect(shape(move(v([h(['a', 'b']), TAB_LEAF]), 'b', 'right'))).toBe('h[v[a tab] b]');
        });

        it('should flatten when wrapping leaves a root of the same orientation', () => {
            const root = move(v(['a', h([TAB_LEAF, 'b'])]), 'a', 'left');
            expect(shape(root)).toBe('h[a tab b]');
            expectSizes(sizesOf(root), [0.5, 0.25, 0.25]);
        });

        it('should turn a two-pane row into a column', () => {
            expect(move(h([TAB_LEAF, 'a'], [0.7, 0.3]), 'a', 'down')).toEqual(v([TAB_LEAF, 'a']));
            expect(move(h([TAB_LEAF, 'a'], [0.7, 0.3]), 'a', 'up')).toEqual(v(['a', TAB_LEAF]));
        });

        it('should keep every leaf and a valid tree for any sequence of moves', () => {
            let root: LayoutNode = h([TAB_LEAF, v(['a', h(['b', 'c']), 'd']), 'e'], [0.5, 0.3, 0.2]);
            const ids = leaves(root).sort();
            for (let i = 0; i < 400; i++) {
                root = move(root, ids[(i * 7) % ids.length], DIRECTIONS[((i * 5) + Math.floor(i / 9)) % 4]);
                expectValid(root);
                expect(leaves(root).sort()).toEqual(ids);
            }
        });
    });

    describe('resize', () => {
        it('should grow towards a sibling and take the space from it', () => {
            expectSizes(sizesOf(resize(h([TAB_LEAF, 'a', 'b'], [0.5, 0.3, 0.2]), 'a', 'right', 0.1, () => 0.1)), [0.5, 0.4, 0.1]);
            expectSizes(sizesOf(resize(h([TAB_LEAF, 'a', 'b'], [0.5, 0.3, 0.2]), 'a', 'left', 0.1, () => 0.1)), [0.4, 0.4, 0.2]);
        });

        it('should shrink with a negative delta', () => {
            expectSizes(sizesOf(resize(h([TAB_LEAF, 'a'], [0.5, 0.5]), 'a', 'left', -0.1, () => 0.1)), [0.6, 0.4]);
        });

        it('should resize the nearest ancestor that has a sibling on that side', () => {
            const root = resize(nested, 'b', 'left', 0.1, () => 0.1);
            expect(shape(root)).toBe(shape(nested));
            expectSizes(sizesOf(root), [0.5, 0.5]);
            expect((root as Split).children[1]).toEqual(nested.children[1]);
        });

        it('should take delta and minSize as fractions of the whole layout', () => {
            const row = resize(nested, 'b', 'right', 0.1, () => 0.1);
            expectSizes(sizesOf(((row as Split).children[1] as Split).children[1]), [0.75, 0.25]);

            // The nested row spans 0.4 of the width and the column the full height
            expectSizes(sizesOf(((resize(nested, 'b', 'right', 1, () => 0.1) as Split).children[1] as Split).children[1]), [0.75, 0.25]);
            expectSizes(sizesOf((resize(nested, 'a', 'down', 1, () => 0.1) as Split).children[1]), [0.9, 0.1]);
        });

        it('should not push either side below minSize', () => {
            const root = h([TAB_LEAF, 'a'], [0.6, 0.4]);
            expectSizes(sizesOf(resize(root, 'a', 'left', 1, () => 0.25)), [0.25, 0.75]);
            expectSizes(sizesOf(resize(root, 'a', 'left', -1, () => 0.25)), [0.75, 0.25]);
        });

        it('should take the minimum size of each side', () => {
            const root = h([TAB_LEAF, v(['a', 'b'])], [0.8, 0.2]);
            const minSize = (child: LayoutNode) => (child === TAB_LEAF ? 0.6 : 0.1);
            expectSizes(sizesOf(resize(root, 'a', 'left', 1, minSize)), [0.6, 0.4]);
            expectSizes(sizesOf(resize(root, 'a', 'left', -1, minSize)), [0.9, 0.1]);
        });

        it('should be a no-op when nothing can change', () => {
            const atMin = h([TAB_LEAF, 'a'], [0.25, 0.75]);
            expect(resize(atMin, 'a', 'left', 0.1, () => 0.25)).toBe(atMin);
            expect(resize(nested, 'a', 'right', 0.1, () => 0.1)).toBe(nested);
            expect(resize(nested, TAB_LEAF, 'up', 0.1, () => 0.1)).toBe(nested);
            expect(resize(nested, 'missing', 'left', 0.1, () => 0.1)).toBe(nested);
            expect(resize(nested, 'a', 'left', 0, () => 0.1)).toBe(nested);
            expect(resize(TAB_LEAF, TAB_LEAF, 'left', 0.1, () => 0.1)).toBe(TAB_LEAF);
        });

        it('should be a no-op when the two sides cannot both have minSize', () => {
            const root = h([TAB_LEAF, 'a', 'b'], [0.7, 0.15, 0.15]);
            expect(resize(root, 'b', 'left', 0.05, () => 0.2)).toBe(root);
        });

        it('should keep the tree valid', () => {
            leaves(nested).forEach((id) => DIRECTIONS.forEach((direction) => {
                expectValid(resize(nested, id, direction, 0.07, () => 0.05));
                expectValid(resize(nested, id, direction, -0.07, () => 0.05));
            }));
        });
    });

    describe('toggleSplit', () => {
        it('should flip the orientation of the parent split', () => {
            expect(toggleSplit(h([TAB_LEAF, 'a'], [0.7, 0.3]), 'a')).toEqual(v([TAB_LEAF, 'a'], [0.7, 0.3]));
            expect(toggleSplit(v([TAB_LEAF, 'a'], [0.7, 0.3]), TAB_LEAF)).toEqual(h([TAB_LEAF, 'a'], [0.7, 0.3]));
        });

        it('should keep a group of the new orientation, so that toggling back restores the layout', () => {
            const root = h([TAB_LEAF, v(['a', 'b', 'c'])], [0.6, 0.4]);
            const toggled = toggleSplit(root, TAB_LEAF);
            expect(shape(toggled)).toBe('v[tab v[a b c]]');
            expect(toggleSplit(toggled, TAB_LEAF)).toEqual(root);
        });

        it('should keep the toggled split as a group inside a parent of the new orientation', () => {
            const toggled = toggleSplit(nested, 'a');
            expect(shape(toggled)).toBe('h[tab h[a h[b c]]]');
            expect(toggleSplit(toggled, 'a')).toEqual(nested);
        });

        it('should be a no-op for a lone or unknown leaf', () => {
            expect(toggleSplit(TAB_LEAF, TAB_LEAF)).toBe(TAB_LEAF);
            expect(toggleSplit(nested, 'missing')).toBe(nested);
        });
    });

    describe('setSplit', () => {
        it('should place the boundary as a fraction of the two children it separates', () => {
            const root = setSplit(h([TAB_LEAF, 'a', 'b'], [0.5, 0.3, 0.2]), [], 1, 0.5, () => 0.05);
            expectSizes(sizesOf(root), [0.5, 0.25, 0.25]);
        });

        it('should address nested splits by path', () => {
            const root = setSplit(nested, [1, 1], 0, 0.25, () => 0.05);
            expectSizes(sizesOf(((root as Split).children[1] as Split).children[1]), [0.25, 0.75]);
            expectSizes(sizesOf(root), [0.6, 0.4]);
            expectValid(root);
        });

        it('should clamp to minSize, a fraction of the whole layout', () => {
            expectSizes(sizesOf(setSplit(h([TAB_LEAF, 'a']), [], 0, 0, () => 0.2)), [0.2, 0.8]);
            expectSizes(sizesOf(setSplit(h([TAB_LEAF, 'a']), [], 0, 1, () => 0.2)), [0.8, 0.2]);
            expectSizes(sizesOf(((setSplit(nested, [1, 1], 0, 0, () => 0.1) as Split).children[1] as Split).children[1]), [0.25, 0.75]);
        });

        it('should be a no-op for a stale path or index, or an unchanged boundary', () => {
            expect(setSplit(nested, [0], 0, 0.5, () => 0.05)).toBe(nested);
            expect(setSplit(nested, [5, 1], 0, 0.5, () => 0.05)).toBe(nested);
            expect(setSplit(nested, [1], 1, 0.5, () => 0.05)).toBe(nested);
            expect(setSplit(nested, [1], -1, 0.5, () => 0.05)).toBe(nested);
            expect(setSplit(nested, [], 0, 0.6, () => 0.05)).toBe(nested);
            expect(setSplit(TAB_LEAF, [], 0, 0.5, () => 0.05)).toBe(TAB_LEAF);
        });
    });

    describe('rects', () => {
        const bounds = {x: 10, y: 20, width: 1001, height: 701};
        const area = (rect: Rect) => rect.width * rect.height;
        const overlap = (a: Rect, b: Rect) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

        // Panes and gutters are integer rectangles inside bounds that do not overlap and cover it entirely
        function expectTiling(root: LayoutNode, opts: Parameters<typeof rects>[2]) {
            const {panes, gutters} = rects(root, bounds, opts);
            const all = [...panes.values(), ...gutters.map((gutter) => gutter.bounds).filter(area)];
            all.forEach((rect, i) => {
                Object.values(rect).forEach((value) => expect(Number.isInteger(value)).toBe(true));
                expect(rect.width).toBeGreaterThan(0);
                expect(rect.height).toBeGreaterThan(0);
                expect(rect.x).toBeGreaterThanOrEqual(bounds.x);
                expect(rect.y).toBeGreaterThanOrEqual(bounds.y);
                expect(rect.x + rect.width).toBeLessThanOrEqual(bounds.x + bounds.width);
                expect(rect.y + rect.height).toBeLessThanOrEqual(bounds.y + bounds.height);
                all.slice(i + 1).forEach((other) => expect(overlap(rect, other)).toBe(false));
            });
            expect(all.reduce((sum, rect) => sum + area(rect), 0)).toBe(area(bounds));
            return {panes, gutters};
        }

        it('should give a lone leaf the whole bounds', () => {
            expect(rects(TAB_LEAF, bounds, {gap: 4})).toEqual({panes: new Map([[TAB_LEAF, bounds]]), gutters: []});
        });

        it('should lay out a row left to right with the gap as gutter', () => {
            const {panes, gutters} = rects(h([TAB_LEAF, 'a'], [0.75, 0.25]), {x: 10, y: 20, width: 1004, height: 700}, {gap: 4});
            expect([...panes]).toEqual([
                [TAB_LEAF, {x: 10, y: 20, width: 750, height: 700}],
                ['a', {x: 764, y: 20, width: 250, height: 700}],
            ]);
            expect(gutters).toEqual([{path: [], index: 0, direction: 'h', bounds: {x: 760, y: 20, width: 4, height: 700}}]);
        });

        it('should lay out a column top to bottom', () => {
            const {panes, gutters} = rects(v([TAB_LEAF, 'a'], [0.5, 0.5]), {x: 0, y: 0, width: 300, height: 204}, {gap: 4});
            expect([...panes]).toEqual([
                [TAB_LEAF, {x: 0, y: 0, width: 300, height: 100}],
                ['a', {x: 0, y: 104, width: 300, height: 100}],
            ]);
            expect(gutters).toEqual([{path: [], index: 0, direction: 'v', bounds: {x: 0, y: 100, width: 300, height: 4}}]);
        });

        it('should report nested gutters with the path of their split', () => {
            const {panes, gutters} = expectTiling(nested, {gap: 6});
            expect([...panes.keys()]).toEqual([TAB_LEAF, 'a', 'b', 'c']);
            expect(gutters.map(({path, index, direction}) => ({path, index, direction}))).toEqual([
                {path: [1, 1], index: 0, direction: 'h'},
                {path: [1], index: 0, direction: 'v'},
                {path: [], index: 0, direction: 'h'},
            ]);
        });

        it('should make widths plus gaps add up to the bounds whatever the rounding', () => {
            const thirds = h([TAB_LEAF, 'a', 'b', 'c', 'd', 'e', 'f']);
            [0, 1, 3, 8].forEach((gap) => {
                const {panes} = expectTiling(thirds, {gap});
                const widths = [...panes.values()].map((rect) => rect.width);
                expect(widths.reduce((sum, width) => sum + width, 0) + (gap * 6)).toBe(bounds.width);
                expect(Math.max(...widths) - Math.min(...widths)).toBeLessThanOrEqual(1);
            });
        });

        it('should tile exactly for uneven nested layouts', () => {
            const root = h([TAB_LEAF, v(['a', h(['b', 'c', 'd'], [0.21, 0.33, 0.46]), 'e'], [0.17, 0.5, 0.33]), v(['f', 'g'], [0.38, 0.62])], [0.47, 0.31, 0.22]);
            [0, 1, 5].forEach((gap) => expectTiling(root, {gap}));
        });

        it('should give the share of a hidden leaf to its siblings', () => {
            const {panes, gutters} = expectTiling(h([TAB_LEAF, 'a', 'b'], [0.5, 0.25, 0.25]), {gap: 5, hidden: [TAB_LEAF]});
            expect([...panes.keys()]).toEqual(['a', 'b']);
            expect(panes.get('a')).toEqual({x: 10, y: 20, width: 498, height: 701});
            expect(gutters.map(({index}) => index)).toEqual([1]);
        });

        it('should give no space to a split whose children are all hidden', () => {
            const {panes, gutters} = expectTiling(nested, {gap: 5, hidden: ['a', 'b', 'c']});
            expect([...panes]).toEqual([[TAB_LEAF, bounds]]);
            expect(gutters).toEqual([]);
        });

        it('should leave a gap but no gutter across a hidden child', () => {
            const {panes, gutters} = rects(h(['a', TAB_LEAF, 'b']), {x: 0, y: 0, width: 205, height: 100}, {gap: 5, hidden: [TAB_LEAF]});
            expect([...panes]).toEqual([
                ['a', {x: 0, y: 0, width: 100, height: 100}],
                ['b', {x: 105, y: 0, width: 100, height: 100}],
            ]);
            expect(gutters).toEqual([]);
        });

        it('should return nothing when every leaf is hidden', () => {
            expect(rects(TAB_LEAF, bounds, {gap: 5, hidden: [TAB_LEAF]})).toEqual({panes: new Map(), gutters: []});
            expect(rects(h([TAB_LEAF, 'a']), bounds, {gap: 5, hidden: [TAB_LEAF, 'a']})).toEqual({panes: new Map(), gutters: []});
        });

        it('should show only the zoomed leaf, filling the bounds', () => {
            expect(rects(nested, bounds, {gap: 5, zoomed: 'b'})).toEqual({panes: new Map([['b', bounds]]), gutters: []});
            expect(rects(nested, bounds, {gap: 5, zoomed: 'b', hidden: [TAB_LEAF]})).toEqual({panes: new Map([['b', bounds]]), gutters: []});
        });
    });
});
