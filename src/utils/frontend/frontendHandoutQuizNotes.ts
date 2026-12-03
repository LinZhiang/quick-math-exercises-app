import { frontendQuizBookTick } from '@/utils/frontend/frontendHandoutQuizStorage'
import { readUserJson, writeUserJson } from '@/utils/app/syncedUserJson'

export const FRONTEND_QUIZ_NOTES_KEY = 'frontend-handout-quiz-notes-v1'

type NotesMap = Record<string, string>

function readNotes(): NotesMap {
  const parsed = readUserJson<unknown>(FRONTEND_QUIZ_NOTES_KEY, {})
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
  const out: NotesMap = {}
  for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof v === 'string' && v.trim()) out[k] = v.trim()
  }
  return out
}

function writeNotes(map: NotesMap) {
  writeUserJson(FRONTEND_QUIZ_NOTES_KEY, map)
  frontendQuizBookTick.value += 1
}

/** 默认无备注，返回空字符串。错题与收藏共用同一指纹。 */
export function getFrontendQuizNote(fingerprint: string): string {
  void frontendQuizBookTick.value
  return readNotes()[fingerprint] ?? ''
}

export function setFrontendQuizNote(fingerprint: string, note: string) {
  const fp = String(fingerprint ?? '').trim()
  if (!fp) return
  const map = readNotes()
  const trimmed = note.trim()
  if (!trimmed) delete map[fp]
  else map[fp] = trimmed
  writeNotes(map)
}

/** 错题和收藏都已删除时再清备注。多题一次写入。 */
export function removeFrontendQuizNotes(fingerprints: Iterable<string>) {
  const drop = new Set<string>()
  for (const fp of fingerprints) {
    const id = String(fp ?? '').trim()
    if (id) drop.add(id)
  }
  if (!drop.size) return
  const map = readNotes()
  let changed = false
  for (const fp of drop) {
    if (!(fp in map)) continue
    delete map[fp]
    changed = true
  }
  if (changed) writeNotes(map)
}

/** 错题和收藏都已删除时再清备注 */
export function removeFrontendQuizNote(fingerprint: string) {
  removeFrontendQuizNotes([fingerprint])
}
