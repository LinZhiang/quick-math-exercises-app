import { ref } from 'vue'
import type { FrontendQuizQuestion } from '@/utils/frontend/frontendHandoutQuiz'
import { readUserJson, writeUserJson } from '@/utils/app/syncedUserJson'

const WRONG_KEY = 'frontend-handout-quiz-wrong-v1'
const FAVORITE_KEY = 'frontend-handout-quiz-favorite-v1'
const AVOID_KEY = 'frontend-handout-quiz-avoid-v1'

export const frontendQuizBookTick = ref(0)

export type StoredFrontendQuizRecord = FrontendQuizQuestion & {
  wrongCount?: number
  attemptCount?: number
  updatedAt?: string
  savedAt?: string
}

function notify() {
  frontendQuizBookTick.value += 1
}

function readJson<T>(key: string, fallback: T): T {
  return readUserJson(key, fallback)
}

function writeJson(key: string, value: unknown) {
  writeUserJson(key, value)
  notify()
}

export function listFrontendQuizWrongRecords(): StoredFrontendQuizRecord[] {
  void frontendQuizBookTick.value
  return readJson<StoredFrontendQuizRecord[]>(WRONG_KEY, [])
}

export function listFrontendQuizFavoriteRecords(): StoredFrontendQuizRecord[] {
  void frontendQuizBookTick.value
  return readJson<StoredFrontendQuizRecord[]>(FAVORITE_KEY, [])
}

export function upsertFrontendQuizWrong(q: FrontendQuizQuestion) {
  const rows = listFrontendQuizWrongRecords()
  const hit = rows.find((r) => r.fingerprint === q.fingerprint)
  const now = new Date().toISOString()
  if (hit) {
    hit.wrongCount = (hit.wrongCount ?? 0) + 1
    hit.explanation = q.explanation
    hit.updatedAt = now
  } else {
    rows.unshift({ ...q, wrongCount: 1, updatedAt: now })
  }
  writeJson(WRONG_KEY, rows)
}

/** 变式答错：用变式题面覆盖错题本/收藏里同一指纹的原题，并记一次错题。 */
export function replaceFrontendQuizQuestionContent(q: FrontendQuizQuestion) {
  const fp = String(q.fingerprint || '').trim()
  if (!fp) return
  const now = new Date().toISOString()
  const applyContent = (row: StoredFrontendQuizRecord) => {
    row.kind = q.kind
    row.term = q.term
    row.stem = q.stem
    row.options = Array.isArray(q.options) ? [...q.options] : []
    row.correctIndex = q.correctIndex
    row.correctText = q.correctText
    row.explanation = q.explanation
    if (q.itemId) row.itemId = q.itemId
    if (q.itemTitle) row.itemTitle = q.itemTitle
    if (q.learningPath?.length) row.learningPath = [...q.learningPath]
    row.updatedAt = now
  }
  const wrongs = listFrontendQuizWrongRecords()
  const favs = listFrontendQuizFavoriteRecords()
  let hitWrong = false
  for (const row of wrongs) {
    if (row.fingerprint !== fp) continue
    applyContent(row)
    row.wrongCount = (row.wrongCount ?? 0) + 1
    hitWrong = true
  }
  let hitFav = false
  for (const row of favs) {
    if (row.fingerprint !== fp) continue
    applyContent(row)
    hitFav = true
  }
  if (!hitWrong && !hitFav) {
    wrongs.unshift({ ...q, wrongCount: 1, updatedAt: now })
    hitWrong = true
  }
  if (hitWrong) writeJson(WRONG_KEY, wrongs)
  if (hitFav) writeJson(FAVORITE_KEY, favs)
}

export function patchFrontendQuizExplanation(fingerprint: string, explanation: string) {
  const fp = String(fingerprint || '').trim()
  const text = String(explanation || '').trim()
  if (!fp || !text) return
  const now = new Date().toISOString()
  const wrongs = listFrontendQuizWrongRecords()
  let wrongChanged = false
  for (const row of wrongs) {
    if (row.fingerprint !== fp) continue
    row.explanation = text
    row.updatedAt = now
    wrongChanged = true
  }
  if (wrongChanged) writeJson(WRONG_KEY, wrongs)
  const favs = listFrontendQuizFavoriteRecords()
  let favChanged = false
  for (const row of favs) {
    if (row.fingerprint !== fp) continue
    row.explanation = text
    row.updatedAt = now
    favChanged = true
  }
  if (favChanged) writeJson(FAVORITE_KEY, favs)
}

function fingerprintSet(fingerprints: Iterable<string>): Set<string> {
  const drop = new Set<string>()
  for (const fp of fingerprints) {
    const id = String(fp || '').trim()
    if (id) drop.add(id)
  }
  return drop
}

export function removeFrontendQuizWrongs(fingerprints: Iterable<string>): number {
  const drop = fingerprintSet(fingerprints)
  if (!drop.size) return 0
  const before = listFrontendQuizWrongRecords()
  const next = before.filter((row) => !drop.has(row.fingerprint))
  const removed = before.length - next.length
  if (!removed) return 0
  writeJson(WRONG_KEY, next)
  return removed
}

export function removeFrontendQuizWrong(fingerprint: string) {
  removeFrontendQuizWrongs([fingerprint])
}

export function isFrontendQuizFavorite(fingerprint: string): boolean {
  void frontendQuizBookTick.value
  return listFrontendQuizFavoriteRecords().some((r) => r.fingerprint === fingerprint)
}

export function toggleFrontendQuizFavorite(q: FrontendQuizQuestion): 'added' | 'removed' {
  const rows = listFrontendQuizFavoriteRecords()
  const idx = rows.findIndex((r) => r.fingerprint === fingerprintOf(q))
  if (idx >= 0) {
    rows.splice(idx, 1)
    writeJson(FAVORITE_KEY, rows)
    return 'removed'
  }
  rows.unshift({ ...q, savedAt: new Date().toISOString() })
  writeJson(FAVORITE_KEY, rows)
  return 'added'
}

function fingerprintOf(q: FrontendQuizQuestion) {
  return q.fingerprint
}

export function removeFrontendQuizFavorites(fingerprints: Iterable<string>): number {
  const drop = fingerprintSet(fingerprints)
  if (!drop.size) return 0
  const before = listFrontendQuizFavoriteRecords()
  const next = before.filter((row) => !drop.has(row.fingerprint))
  const removed = before.length - next.length
  if (!removed) return 0
  writeJson(FAVORITE_KEY, next)
  return removed
}

export function removeFrontendQuizFavorite(fingerprint: string) {
  removeFrontendQuizFavorites([fingerprint])
}

export function listFrontendQuizAvoidStems(itemId: string): string[] {
  const all = readJson<Record<string, string[]>>(AVOID_KEY, {})
  return all[itemId] ?? []
}

export function appendFrontendQuizAvoidStems(itemId: string, stems: string[]) {
  const all = readJson<Record<string, string[]>>(AVOID_KEY, {})
  const merged = [...(all[itemId] ?? []), ...stems.map((s) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 160))].filter(Boolean)
  const points = merged.filter((s) => s.startsWith('考点:') || s.startsWith('考点：'))
  const rest = merged.filter((s) => !s.startsWith('考点:') && !s.startsWith('考点：'))
  all[itemId] = [...new Set(points)].slice(-60).concat([...new Set(rest)].slice(-40))
  writeJson(AVOID_KEY, all)
}

export function bumpFrontendQuizAttempt(fingerprint: string) {
  const fp = String(fingerprint || '').trim()
  if (!fp) return
  const now = new Date().toISOString()
  let changed = false
  const bump = (rows: StoredFrontendQuizRecord[]) => {
    for (const row of rows) {
      if (row.fingerprint !== fp) continue
      row.attemptCount = (row.attemptCount ?? 0) + 1
      row.updatedAt = now
      changed = true
    }
  }
  const wrongs = listFrontendQuizWrongRecords()
  const favs = listFrontendQuizFavoriteRecords()
  bump(wrongs)
  bump(favs)
  if (!changed) return
  writeJson(WRONG_KEY, wrongs)
  writeJson(FAVORITE_KEY, favs)
}
