/**
 * Row model for the character manager: one entry per live, deactivated or
 * trashed character, keyed by chaId. Pure; the Svelte component derives it
 * from the DB and re-derives on change.
 */
import type { character, Database, folder } from './storage/database.svelte'
import { isFolderEntry, type OrderEntry } from './characterOrder'

export const INACTIVE_DAY_PRESETS = [7, 14, 30, 60, 90] as const
export type InactiveDaysPreset = 0 | (typeof INACTIVE_DAY_PRESETS)[number]
export type BulkDeactivateGuardReason = 'archived' | 'trashed' | 'pinned' | 'active' | 'generating' | 'draft'

export interface CharStatsHint {
    totalBytes: number
    lastActivity?: number
}

export interface ManagerEntry {
    chaId: string
    /** Index into db.characters, or -1 for deactivated stubs. */
    index: number
    name: string
    image: string
    chatCount: number
    lastInteraction: number
    /** Latest finite positive timestamp across lastInteraction, chat lastDate, message times, and server stats. */
    lastActivity: number
    creationDate: number
    estimatedBytes: number
    archived: boolean
    hidden: boolean
    pinned: boolean
    trashed: boolean
}

export type ManagerSort = 'order' | 'recent' | 'name' | 'created' | 'chats' | 'size'
export type ManagerFilter = 'all' | 'hidden' | 'archived' | 'pinned'

const MS_PER_DAY = 86_400_000

function positiveTs(value: unknown): number {
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

export function computeLocalLastActivity(c: Pick<character, 'lastInteraction' | 'chats'>): number {
    let latest = positiveTs(c.lastInteraction)
    for (const chat of c.chats ?? []) {
        if (!chat) continue
        const lastDate = positiveTs((chat as { lastDate?: unknown }).lastDate)
        if (lastDate > latest) latest = lastDate
        const messages = (chat as { message?: unknown }).message
        if (Array.isArray(messages)) {
            for (const msg of messages) {
                const time = positiveTs((msg as { time?: unknown } | null)?.time)
                if (time > latest) latest = time
            }
        }
    }
    return latest
}

export function estimateLocalCharacterBytes(c: Partial<character>): number {
    let total = 0
    const addStr = (s: unknown) => {
        if (typeof s === 'string') total += s.length
    }
    addStr(c.name)
    addStr(c.desc)
    addStr(c.firstMessage)
    addStr(c.creatorNotes)
    addStr(c.systemPrompt)
    addStr(c.postHistoryInstructions)
    addStr(c.personality)
    addStr(c.scenario)
    addStr(c.exampleMessage)
    for (const lore of c.globalLore ?? []) {
        if (!lore) continue
        addStr(lore.key)
        addStr(lore.content)
    }
    for (const chat of c.chats ?? []) {
        if (!chat || (chat as { _placeholder?: boolean })._placeholder) continue
        const messages = (chat as { message?: unknown }).message
        if (!Array.isArray(messages)) continue
        for (const msg of messages) {
            addStr((msg as { data?: unknown } | null)?.data)
        }
    }
    return total
}

export function matchesInactivePreset(
    entry: ManagerEntry,
    days: InactiveDaysPreset,
    includeUnknown: boolean,
    nowMs = Date.now(),
): boolean {
    if (days === 0) return true
    if (entry.archived || entry.trashed) return false
    if (entry.lastActivity <= 0) return includeUnknown
    return (nowMs - entry.lastActivity) >= days * MS_PER_DAY
}

export interface BulkDeactivateGuardContext {
    activeChaId?: string
    generatingIds: ReadonlySet<string>
    draftChaIds: ReadonlySet<string>
}

export function classifyBulkDeactivateGuard(
    entry: ManagerEntry,
    ctx: BulkDeactivateGuardContext,
): BulkDeactivateGuardReason | null {
    if (entry.archived) return 'archived'
    if (entry.trashed) return 'trashed'
    if (entry.pinned) return 'pinned'
    if (ctx.activeChaId && entry.chaId === ctx.activeChaId) return 'active'
    if (ctx.generatingIds.has(entry.chaId)) return 'generating'
    if (ctx.draftChaIds.has(entry.chaId)) return 'draft'
    return null
}

export function partitionBulkDeactivateTargets(
    entries: readonly ManagerEntry[],
    ctx: BulkDeactivateGuardContext,
): {
    eligible: ManagerEntry[]
    excluded: Array<{ entry: ManagerEntry; reason: BulkDeactivateGuardReason }>
} {
    const eligible: ManagerEntry[] = []
    const excluded: Array<{ entry: ManagerEntry; reason: BulkDeactivateGuardReason }> = []
    for (const entry of entries) {
        const reason = classifyBulkDeactivateGuard(entry, ctx)
        if (reason) excluded.push({ entry, reason })
        else eligible.push(entry)
    }
    return { eligible, excluded }
}

export function formatCharacterBytes(n: number): string {
    if (n < 1024) return `${n} B`
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
    if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`
    return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`
}

export function buildManagerEntries(
    db: Database,
    charStats?: ReadonlyMap<string, CharStatsHint>,
): Map<string, ManagerEntry> {
    const hidden = new Set(Array.isArray(db.nodeOnlyHiddenCharacterIds) ? db.nodeOnlyHiddenCharacterIds : [])
    const pinned = new Set(Array.isArray(db.nodeOnlyVaultPinnedChaIds) ? db.nodeOnlyVaultPinnedChaIds : [])
    const out = new Map<string, ManagerEntry>()
    for (let i = 0; i < db.characters.length; i++) {
        const c = db.characters[i]
        if (!c?.chaId || c.chaId === '§temp' || c.chaId === '§playground') continue
        const stat = charStats?.get(c.chaId)
        const lastInteraction = positiveTs(c.lastInteraction)
        const lastActivity = Math.max(computeLocalLastActivity(c), positiveTs(stat?.lastActivity))
        const estimatedBytes = stat && Number.isFinite(stat.totalBytes) && stat.totalBytes >= 0
            ? stat.totalBytes
            : estimateLocalCharacterBytes(c)
        out.set(c.chaId, {
            chaId: c.chaId,
            index: i,
            name: c.name || 'Unnamed',
            image: c.image ?? '',
            chatCount: c.chats?.length ?? 0,
            lastInteraction,
            lastActivity,
            creationDate: c.creation_date ?? 0,
            estimatedBytes,
            archived: false,
            hidden: hidden.has(c.chaId),
            pinned: pinned.has(c.chaId),
            trashed: !!c.trashTime,
        })
    }
    for (const stub of db.nodeOnlyArchivedCharacters ?? []) {
        if (!stub?.chaId || out.has(stub.chaId)) continue
        const stat = charStats?.get(stub.chaId)
        const lastInteraction = positiveTs(stub.lastInteraction)
        const estimatedBytes = stat && Number.isFinite(stat.totalBytes) && stat.totalBytes >= 0
            ? stat.totalBytes
            : (typeof stub.bytes === 'number' && Number.isFinite(stub.bytes) && stub.bytes > 0 ? stub.bytes : 0)
        out.set(stub.chaId, {
            chaId: stub.chaId,
            index: -1,
            name: stub.name || 'Unnamed',
            image: stub.image ?? '',
            chatCount: stub.chatCount ?? 0,
            lastInteraction,
            lastActivity: Math.max(lastInteraction, positiveTs(stat?.lastActivity)),
            creationDate: stub.creation_date ?? 0,
            estimatedBytes,
            archived: true,
            hidden: hidden.has(stub.chaId),
            pinned: pinned.has(stub.chaId),
            trashed: !!stub.trashedAt,
        })
    }
    return out
}

export function matchesSearch(name: string, search: string): boolean {
    const q = search.replace(/ /g, '').toLocaleLowerCase()
    if (!q) return true
    return (name ?? '').replace(/ /g, '').toLocaleLowerCase().includes(q)
}

export function matchesFilter(entry: ManagerEntry, filter: ManagerFilter): boolean {
    if (filter === 'hidden') return entry.hidden
    if (filter === 'archived') return entry.archived
    if (filter === 'pinned') return entry.pinned
    return true
}

/** Flat sort for every mode except 'order' (which follows characterOrder). */
export function sortEntries(entries: ManagerEntry[], sort: ManagerSort): ManagerEntry[] {
    const list = [...entries]
    const byName = (a: ManagerEntry, b: ManagerEntry) => a.name.localeCompare(b.name)
    switch (sort) {
        case 'recent':
            return list.sort((a, b) => (b.lastActivity - a.lastActivity) || byName(a, b))
        case 'name':
            return list.sort(byName)
        case 'created':
            return list.sort((a, b) => (b.creationDate - a.creationDate) || byName(a, b))
        case 'chats':
            return list.sort((a, b) => (b.chatCount - a.chatCount) || byName(a, b))
        case 'size':
            return list.sort((a, b) => (b.estimatedBytes - a.estimatedBytes) || byName(a, b))
        default:
            return list
    }
}

/** One block of the grid's 'order' view: a folder, or a run of loose characters between folders. */
export interface GridSection {
    key: string
    folder?: folder
    items: ManagerEntry[]
    /** Offset of the first item in the flattened grid, so a paging window can cut across sections. */
    start: number
}

/**
 * The rail sequence as grid sections: one per folder (empty ones only when
 * `keepEmptyFolders`) and untitled runs of loose characters between them.
 * Trashed, invisible and repeated characters are skipped.
 */
export function buildGridSections(
    order: OrderEntry[],
    entries: Map<string, ManagerEntry>,
    visible: (entry: ManagerEntry) => boolean,
    keepEmptyFolders: boolean,
): GridSection[] {
    const sections: Omit<GridSection, 'start'>[] = []
    const seen = new Set<string>()
    const take = (id: string, into: ManagerEntry[]) => {
        const e = entries.get(id)
        if (e && !e.trashed && !seen.has(id) && visible(e)) { seen.add(id); into.push(e) }
    }
    for (const entry of order) {
        if (isFolderEntry(entry)) {
            const items: ManagerEntry[] = []
            entry.data.forEach((id) => take(id, items))
            if (items.length > 0 || keepEmptyFolders) sections.push({ key: `folder:${entry.id}`, folder: entry, items })
        } else {
            let last = sections[sections.length - 1]
            if (!last || last.folder) sections.push(last = { key: `loose:${sections.length}`, items: [] })
            take(entry, last.items)
        }
    }
    let start = 0
    return sections.filter((s) => s.folder || s.items.length > 0).map((s) => {
        const out = { ...s, start }
        start += s.items.length
        return out
    })
}
