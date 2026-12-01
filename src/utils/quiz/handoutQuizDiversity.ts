/** 题干去掉代码和数字后仍几乎一样，就当成同一题。 */

export function compactQuizStem(stem: string): string {
  return String(stem || '')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/<[^>]+>/g, '')
    .replace(/\d+/g, '#')
    .replace(/\s+/g, '')
    .slice(0, 96)
}

function bigrams(s: string): Set<string> {
  const out = new Set<string>()
  for (let i = 0; i < s.length - 1; i += 1) out.add(s.slice(i, i + 2))
  return out
}

export function quizStemsTooClose(a: string, b: string): boolean {
  const x = compactQuizStem(a)
  const y = compactQuizStem(b)
  if (x.length < 8 || y.length < 8) return false
  if (x === y) return true
  const short = x.length < y.length ? x : y
  const long = x.length < y.length ? y : x
  if (short.length >= 18 && long.includes(short)) return true
  const left = bigrams(x)
  const right = bigrams(y)
  let inter = 0
  for (const g of left) if (right.has(g)) inter += 1
  const union = left.size + right.size - inter
  return union > 0 && inter / union >= 0.62
}

export function quizNearKey(stem: string): string {
  return `near:${compactQuizStem(stem)}`
}

export function quizStemTooCloseToSeen(stem: string, seen: Iterable<string>): boolean {
  for (const raw of seen) {
    const s = String(raw || '')
    if (!s.startsWith('near:')) continue
    if (quizStemsTooClose(stem, s.slice(5))) return true
  }
  return false
}

function normQuizPoint(s: string): string {
  return String(s || '')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, '')
    .replace(/^[：:、.．\-]+/, '')
    .slice(0, 24)
}

/** 换说法、换题型仍算同一个考点。短名互相包含也算同一点。 */
export function quizPointTooClose(a: string, b: string): boolean {
  const x = normQuizPoint(a)
  const y = normQuizPoint(b)
  if (x.length < 2 || y.length < 2) return false
  if (x === y) return true
  const short = x.length < y.length ? x : y
  const long = x.length < y.length ? y : x
  const cjk = (short.match(/[\u4e00-\u9fff]/g) || []).length
  if (cjk === 0 && short.length < 3) return false
  if (cjk === 1) return false
  return long.includes(short)
}

export function quizQuestionRepeatsPoint(term: string, stem: string, used: string[]): boolean {
  const termN = normQuizPoint(term)
  const stemN = normQuizPoint(stem).slice(0, 40)
  return used.some((point) => {
    const n = normQuizPoint(point)
    if (n.length < 2) return false
    if (quizPointTooClose(termN, n)) return true
    return n.length >= 4 && stemN.includes(n)
  })
}

function looksLikeStoredPoint(s: string): boolean {
  const t = s.trim()
  if (t.length < 2 || t.length > 14) return false
  if (/[？?。！!]/.test(t)) return false
  if (/```|<|下列|正确的是|说法/.test(t)) return false
  if (/^(fl:|fl-quiz:|cb-quiz:|near:|term:|ask:|stem:)/.test(t)) return false
  return true
}

/** 从历史记录里分出已考考点和旧题干。带「考点:」的优先；早期直接存的短考点名也认。 */
export function splitHandoutQuizAvoid(raw: string[]): { points: string[]; stems: string[] } {
  const points: string[] = []
  const stems: string[] = []
  const pushPoint = (value: string) => {
    const point = value.replace(/^考点[:：]/, '').trim()
    if (point.length < 2) return
    if (points.some((item) => quizPointTooClose(item, point))) return
    points.push(point)
  }
  for (const item of raw) {
    const s = String(item || '').trim()
    if (!s) continue
    if (s.startsWith('考点:') || s.startsWith('考点：')) {
      pushPoint(s)
      continue
    }
    const left = s.split('｜')[0]?.trim() ?? ''
    if (left && left !== s && looksLikeStoredPoint(left)) pushPoint(left)
    if (looksLikeStoredPoint(s)) pushPoint(s)
    else stems.push(s)
  }
  return { points: points.slice(-40), stems: stems.slice(-16) }
}
