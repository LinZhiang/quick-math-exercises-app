/** 做题的人看不到讲义。题干、选项、解析里不能靠「根据讲义」来指代。 */

const LEAD_PATTERNS: RegExp[] = [
  /根据(?:本|该|这篇|这份)?讲义(?:的)?(?:内容|所述|原文|表述|可知|可以看出|可以知道)?/g,
  /依据(?:本|该|这篇|这份)?讲义(?:的)?(?:内容|所述|原文|表述)?/g,
  /按照(?:本|该|这篇|这份)?讲义(?:的)?(?:内容|所述|要求)?/g,
  /结合(?:本|该|这篇|这份)?讲义(?:的)?(?:内容)?/g,
  /由(?:本|该)?讲义(?:内容)?可知/g,
  /如讲义(?:所述|所说|所写)/g,
  /(?:本|该|这篇|这份)?讲义(?:中|里|上|内(?!容))(?:所)?(?:提到|指出|认为|说明|写到|给出|描述|定义)?的?/g,
  /(?:本|该|这篇|这份)?讲义(?:指出|认为|说明|提到|写到|给出|要求|可知)/g,
  /(?:本|该)?讲义内容/g,
  /根据上述(?:内容|所述|可知)?(?=[，,。：:\s]|$)/g,
  /根据(?:上文|下文|前文|本文|本节内容|所学内容|所学知识|所学)(?:可知|所述|提到)?/g,
  /(?:上述|上文|下文|前文)(?:中|里)?(?:提到|指出|认为|说明|所述)/g,
  /材料(?:中|里)(?:提到|指出|认为|说明|所述)?/g,
  /文中(?:提到|指出|认为|说明|所述)/g,
]

function cleanHandoutQuizProse(text: string): string {
  let s = text
  s = s.replace(/哪一(?:项|个|句)符合讲义(?:内容|所述|表述|原文)?/g, '哪一项是正确的')
  s = s.replace(/符合讲义(?:内容|所述|表述|原文)/g, '正确')
  for (const re of LEAD_PATTERNS) {
    re.lastIndex = 0
    s = s.replace(re, '')
  }
  s = s.replace(/[，,]\s*[，,]/g, '，')
  s = s.replace(/(^|[。！？\n])\s*[，,：:、]/g, '$1')
  s = s.replace(/^[，,：:\s、]+/g, '')
  s = s.replace(/的的/g, '的')
  return s
}

/** 去掉「根据讲义内容」这类没有上下文的说法，保留知识点本身。 */
export function rewriteHandoutQuizWording(text: string): string {
  const chunks = String(text ?? '').split(/(```[\s\S]*?```|<pre[\s\S]*?<\/pre>|<code[\s\S]*?<\/code>)/gi)
  return chunks
    .map((chunk, index) => (index % 2 === 1 ? chunk : cleanHandoutQuizProse(chunk)))
    .join('')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** 改写后题干仍在指代讲义或上文，做题的人无法理解。 */
export function handoutQuizWordingStillMeta(text: string): boolean {
  const plain = String(text ?? '').replace(/```[\s\S]*?```|<pre[\s\S]*?<\/pre>|<code[\s\S]*?<\/code>/gi, '')
  return /讲义|上文|下文|文中|材料中|材料里|根据本文|上述内容|根据所学/.test(plain)
}
