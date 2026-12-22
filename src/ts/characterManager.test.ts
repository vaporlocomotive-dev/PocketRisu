import { describe, it, expect } from 'vitest'
import {
    buildGridSections,
    buildManagerEntries,
    computeLocalLastActivity,
    matchesFilter,
    matchesInactivePreset,
    partitionBulkDeactivateTargets,
    sortEntries,
    type ManagerEntry,
} from './characterManager'
import type { OrderEntry } from './characterOrder'

function entry(chaId: string, extra: Partial<ManagerEntry> = {}): ManagerEntry {
    return {
        chaId, index: 0, name: chaId, image: '', chatCount: 0, lastInteraction: 0, lastActivity: 0, creationDate: 0,
        estimatedBytes: 0, archived: false, hidden: false, pinned: false, trashed: false, ...extra,
    }
}

function entryMap(...list: ManagerEntry[]): Map<string, ManagerEntry> {
    return new Map(list.map((e) => [e.chaId, e]))
}

const all = () => true

function shape(sections: ReturnType<typeof buildGridSections>) {
    return sections.map((s) => ({ folder: s.folder?.id, ids: s.items.map((e) => e.chaId), start: s.start }))
}

describe('buildGridSections', () => {
    it('keeps the rail sequence: folders as sections, loose runs between them', () => {
        const order: OrderEntry[] = [
            'a', 'b',
            { id: 'f1', name: 'One', color: 'red', data: ['c', 'd'] },
            'e',
            { id: 'f2', name: 'Two', color: '', data: ['f'] },
        ]
        const entries = entryMap(...['a', 'b', 'c', 'd', 'e', 'f'].map((id) => entry(id)))
        expect(shape(buildGridSections(order, entries, all, true))).toEqual([
            { folder: undefined, ids: ['a', 'b'], start: 0 },
            { folder: 'f1', ids: ['c', 'd'], start: 2 },
            { folder: undefined, ids: ['e'], start: 4 },
            { folder: 'f2', ids: ['f'], start: 5 },
        ])
    })

    it('shows empty folders only when asked, and merges the loose runs around a dropped one', () => {
        const order: OrderEntry[] = ['a', { id: 'f1', name: 'Empty', color: '', data: [] }, 'b']
        const entries = entryMap(entry('a'), entry('b'))
        expect(shape(buildGridSections(order, entries, all, true))).toEqual([
            { folder: undefined, ids: ['a'], start: 0 },
            { folder: 'f1', ids: [], start: 1 },
            { folder: undefined, ids: ['b'], start: 1 },
        ])
        expect(shape(buildGridSections(order, entries, all, false))).toEqual([
            { folder: undefined, ids: ['a', 'b'], start: 0 },
        ])
    })

    it('skips trashed, filtered-out, unknown and repeated characters', () => {
        const order: OrderEntry[] = [
            'a', 'gone',
            { id: 'f1', name: 'One', color: '', data: ['a', 'b', 'c'] },
            'd',
        ]
        const entries = entryMap(entry('a'), entry('b', { trashed: true }), entry('c', { hidden: true }), entry('d'))
        const notHidden = (e: ManagerEntry) => !e.hidden
        // f1 ends up with nothing to show (a repeated, b trashed, c filtered out), so it drops out.
        expect(shape(buildGridSections(order, entries, notHidden, false))).toEqual([
            { folder: undefined, ids: ['a', 'd'], start: 0 },
        ])
    })

    it('gives every section a unique key', () => {
        const order: OrderEntry[] = [
            'a', { id: 'f1', name: 'One', color: '', data: ['b'] }, 'c', { id: 'f2', name: 'Two', color: '', data: [] }, 'd',
        ]
        const entries = entryMap(entry('a'), entry('b'), entry('c'), entry('d'))
        const keys = buildGridSections(order, entries, all, true).map((s) => s.key)
        expect(new Set(keys).size).toBe(keys.length)
    })
})

describe('inactive cleanup helpers (issue #138)', () => {
    const DAY = 86_400_000
    const NOW = 1_800_000_000_000

    it('computeLocalLastActivity takes max of lastInteraction, chat lastDate, and message time', () => {
        expect(computeLocalLastActivity({
            lastInteraction: 100,
            chats: [
                { lastDate: 200, message: [{ time: -5 }, { time: Number.NaN }, { time: 300 }] } as any,
                { lastDate: 250, _placeholder: true } as any,
            ],
        })).toBe(300)
        expect(computeLocalLastActivity({ lastInteraction: -1, chats: [] })).toBe(0)
    })

    it('buildManagerEntries merges server stats, pin state, and local fallbacks', () => {
        const db: any = {
            characters: [{
                chaId: 'c1', name: 'One', image: '', lastInteraction: 100, chats: [{ lastDate: 200, message: [{ data: 'hello', time: 150 }] }],
            }],
            nodeOnlyArchivedCharacters: [{ chaId: 'a1', name: 'Old', image: '', lastInteraction: 50, bytes: 42, chatCount: 1 }],
            nodeOnlyVaultPinnedChaIds: ['c1'],
            nodeOnlyHiddenCharacterIds: [],
        }
        const stats = new Map([['c1', { totalBytes: 9999, lastActivity: 500 }]])
        const map = buildManagerEntries(db, stats)
        expect(map.get('c1')).toMatchObject({ pinned: true, lastActivity: 500, estimatedBytes: 9999 })
        expect(map.get('a1')).toMatchObject({ archived: true, lastActivity: 50, estimatedBytes: 42 })
    })

    it('matchesInactivePreset checks exact day boundaries and excludes unknown timestamps by default', () => {
        const recent = entry('recent', { lastActivity: NOW - 6 * DAY })
        const exact = entry('exact', { lastActivity: NOW - 7 * DAY })
        const unknown = entry('unknown', { lastActivity: 0 })
        const archived = entry('arch', { lastActivity: NOW - 90 * DAY, archived: true })
        const trashed = entry('trash', { lastActivity: NOW - 90 * DAY, trashed: true })

        expect(matchesInactivePreset(recent, 7, false, NOW)).toBe(false)
        expect(matchesInactivePreset(exact, 7, false, NOW)).toBe(true)
        expect(matchesInactivePreset(unknown, 7, false, NOW)).toBe(false)
        expect(matchesInactivePreset(unknown, 7, true, NOW)).toBe(true)
        expect(matchesInactivePreset(archived, 7, true, NOW)).toBe(false)
        expect(matchesInactivePreset(trashed, 7, true, NOW)).toBe(false)
        expect(matchesInactivePreset(unknown, 0, false, NOW)).toBe(true)
    })

    it('matchesFilter supports pinned and sortEntries supports size', () => {
        const a = entry('a', { estimatedBytes: 100, pinned: true })
        const b = entry('b', { estimatedBytes: 500 })
        expect(matchesFilter(a, 'pinned')).toBe(true)
        expect(matchesFilter(b, 'pinned')).toBe(false)
        expect(sortEntries([a, b], 'size').map((e) => e.chaId)).toEqual(['b', 'a'])
    })

    it('partitionBulkDeactivateTargets excludes protected entries with exact reasons', () => {
        const list = [
            entry('ok'),
            entry('pin', { pinned: true }),
            entry('open'),
            entry('gen'),
            entry('draft'),
            entry('arch', { archived: true }),
            entry('trash', { trashed: true }),
        ]
        const { eligible, excluded } = partitionBulkDeactivateTargets(list, {
            activeChaId: 'open',
            generatingIds: new Set(['gen']),
            draftChaIds: new Set(['draft']),
        })
        expect(eligible.map((e) => e.chaId)).toEqual(['ok'])
        expect(excluded.map((x) => [x.entry.chaId, x.reason])).toEqual([
            ['pin', 'pinned'],
            ['open', 'active'],
            ['gen', 'generating'],
            ['draft', 'draft'],
            ['arch', 'archived'],
            ['trash', 'trashed'],
        ])
    })
})
