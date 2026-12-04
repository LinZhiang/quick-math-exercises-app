<!--
  计算机基础：左侧树（仅三角折叠）+ 讲义详情。
  管理员增删改：本机写 server/data；pages.dev 写 KV 或边缘缓存。检查并更新不重置目录。
-->
<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { ArrowRight, Collection, Document, Download, Folder, FolderOpened, Lock, MoreFilled, Notebook, Plus, Refresh, Share, Upload } from '@element-plus/icons-vue'
import { beginAmbientAbort, cancelAmbientAbort, isAbortError, runWithAmbientAbort } from '@/utils/app/appRequest'
import {
  buildComputerRangeQuizItem,
  collectReadyEntriesUnder,
  computerNodePathNames,
  createComputerItem,
  createComputerNode,
  deleteComputerItem,
  deleteComputerNode,
  findComputerEntry,
  findComputerNode,
  flattenVisibleComputerRows,
  ensureComputerBasicsNodeLoaded,
  ensureComputerBasicsSubtreeLoaded,
  loadComputerBasicsItem,
  loadComputerBasicsTree,
  moveComputerItem,
  moveComputerNode,
  pullComputerBasicsFromCloud,
  reloadComputerBasicsDir,
  renameComputerNode,
  setComputerItemPrivate,
  setComputerNodePrivate,
  bindComputerHandoutScope,
  computerHandoutCacheScope,
  clearComputerBasicsCache,
  computerContentToHtml,
  type ComputerHandoutItem,
  type ComputerTreeEntry,
  type ComputerTreeNode,
  type ComputerTreeRow,
} from '@/utils/computer/computerBasics'
import { isWenguAdmin, wenguAuthTick } from '@/utils/computer/wenguAuthStore'
import { isLocalNodeWenguApi } from '@/utils/computer/wenguApiOrigin'
import { wipeHandoutDiskCacheScope } from '@/utils/app/handoutDiskCache'
import { readTreeOpenIds, readTreeScroll, writeTreeOpenState } from '@/utils/app/treeOpenCache'
import { handoutFromUploadFile } from '@/utils/markdown/importHandoutFile'
import {
  batchHandoutExportTitle,
  collectHandoutExportRefs,
  exportHandoutDocx,
  exportHandoutFolderDocx,
  pickHandoutExportRefs,
} from '@/utils/markdown/handoutExport'
import { HANDOUT_LIBRARIES, handoutLibraryLabel, loadHandoutLibraryTree, transferHandout, type HandoutLibraryId } from '@/utils/app/transferHandout'
import HandoutBatchDownloadDialog from '@/components/HandoutBatchDownloadDialog.vue'
import HandoutUploadDialog from '@/components/HandoutUploadDialog.vue'
import ComputerBusyHint from './ComputerBusyHint.vue'
import ComputerCategoryMapDialog from './ComputerCategoryMapDialog.vue'
import ComputerMoveDialog from './ComputerMoveDialog.vue'
import ComputerQuizPanel from './ComputerQuizPanel.vue'
import {
  computerStudyLogTick,
  summarizeComputerQuizLogs,
} from '@/utils/computer/computerStudyLog'

const route = useRoute()
const router = useRouter()
const isHistory = computed(() => route.name === 'history')
bindComputerHandoutScope(isHistory.value ? 'history' : 'computer')
const treeScope = computed(() => (isHistory.value ? 'history' : 'computer'))
const tree = ref<ComputerTreeNode[]>([])
const treeEl = ref<HTMLElement | null>(null)
const loading = ref(true)
const error = ref('')
const expanded = ref<Record<string, boolean>>({})
const loadingNodeId = ref('')
const folderTree = ref<ComputerTreeNode[]>([])
const mapOpen = ref(false)
const adminOpenId = ref('')
const flashId = ref('')
const busyText = ref('')
const movePickId = ref('')
const moveKind = ref<'branch' | 'entry'>('branch')
const moveName = ref('')
const moveOpen = ref(false)
const moveTrees = ref<Partial<Record<HandoutLibraryId, ComputerTreeNode[]>>>({})
const moveTreeLoading = ref(false)
const currentLibrary = computed<HandoutLibraryId>(() => (isHistory.value ? 'history' : 'computer'))
const batchOpen = ref(false)
const uploadOpen = ref(false)
const uploadBusy = ref(false)
const dragKind = ref<'branch' | 'entry' | ''>('')
const dragId = ref('')
const dropHint = ref<{ id: string; place: 'before' | 'after' } | null>(null)
let treePersist = false
const quizItem = ref<ComputerHandoutItem | null>(null)
const quizScopeLabel = ref('')
let flashTimer = 0
let catalogLoadGen = 0
let cloudPullOnce = false

const isAdmin = computed(() => {
  void wenguAuthTick.value
  return isWenguAdmin()
})

const rows = computed(() => flattenVisibleComputerRows(tree.value, expanded.value))

const entryCount = computed(() => {
  const walk = (nodes: typeof tree.value): number =>
    nodes.reduce((n, node) => n + node.entries.length + walk(node.children), 0)
  return walk(tree.value)
})

const quizStats = computed(() => {
  void computerStudyLogTick.value
  return summarizeComputerQuizLogs()
})

function treeHasId(nodes: ComputerTreeNode[], id: string): boolean {
  for (const node of nodes) {
    if (node.id === id) return true
    if (node.entries.some((entry) => entry.id === id)) return true
    if (treeHasId(node.children, id)) return true
  }
  return false
}

function queryTreeRow(id: string) {
  const safe = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(id) : id.replace(/["\\]/g, '')
  return treeEl.value?.querySelector<HTMLElement>(`[data-tree-id="${safe}"]`) ?? null
}

function afterLayout(fn: () => void) {
  void nextTick(() => {
    requestAnimationFrame(() => requestAnimationFrame(fn))
  })
}

function scrollRowIntoView(id: string, prefer: 'menu' | 'row' = 'row') {
  const scroller = treeEl.value
  const row = queryTreeRow(id)
  if (!scroller || !row) return
  const pad = 10
  const sRect = scroller.getBoundingClientRect()
  const rRect = row.getBoundingClientRect()
  const menu = prefer === 'menu' ? row.querySelector<HTMLElement>('.computer-tree__admin.is-open') : null
  const bottom = menu ? menu.getBoundingClientRect().bottom : rRect.bottom
  const top = rRect.top
  const clippedBottom = bottom > sRect.bottom - pad
  const clippedTop = top < sRect.top + pad
  if (!clippedBottom && !clippedTop) return
  let delta = 0
  if (clippedBottom) delta = bottom - sRect.bottom + pad
  if (top - delta < sRect.top + pad) {
    delta = menu ? bottom - sRect.bottom + pad : top - sRect.top - pad
  }
  if (Math.abs(delta) > 1) {
    scroller.scrollTo({ top: scroller.scrollTop + delta, behavior: 'smooth' })
  }
}

function revealRow(id: string, prefer: 'menu' | 'row' = 'row') {
  flashId.value = id
  window.clearTimeout(flashTimer)
  flashTimer = window.setTimeout(() => {
    if (flashId.value === id) flashId.value = ''
  }, 1600)
  afterLayout(() => {
    const row = queryTreeRow(id)
    if (!row) return
    if (prefer === 'row') {
      row.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' })
      return
    }
    scrollRowIntoView(id, prefer)
  })
}

async function toggle(id: string, expandable: boolean) {
  if (!expandable) return
  const willOpen = !expanded.value[id]
  expanded.value = { ...expanded.value, [id]: willOpen }
  if (!willOpen) return
  const node = findComputerNode(tree.value, id)?.node
  if (node?.loaded === false) {
    loadingNodeId.value = id
    beginAmbientAbort()
    try {
      tree.value = await ensureComputerBasicsNodeLoaded(id, true)
    } catch (e) {
      expanded.value = { ...expanded.value, [id]: false }
      if (!isPromptCancel(e)) ElMessage.error(e instanceof Error ? e.message : '加载分类失败')
      loadingNodeId.value = ''
      return
    }
    loadingNodeId.value = ''
  }
  afterLayout(() => {
    const scroller = treeEl.value
    const row = queryTreeRow(id)
    if (!scroller || !row) return
    const sRect = scroller.getBoundingClientRect()
    const pRect = row.getBoundingClientRect()
    if (pRect.top > sRect.top + sRect.height * 0.4) {
      scroller.scrollTo({ top: scroller.scrollTop + (pRect.top - sRect.top - 8), behavior: 'smooth' })
    }
  })
}

function toggleAdmin(id: string) {
  const opening = adminOpenId.value !== id
  adminOpenId.value = opening ? id : ''
  if (opening) afterLayout(() => scrollRowIntoView(id, 'menu'))
}

function onTreePointerDown(e: PointerEvent) {
  const target = e.target as HTMLElement | null
  if (target?.closest('.computer-tree__more, .computer-tree__admin, .el-overlay, .el-message-box')) return
  if (target?.closest('.computer-tree__line.is-admin-open')) return
  adminOpenId.value = ''
}

function rowHasMore(row: ComputerTreeRow) {
  if (isAdmin.value) return true
  if (row.kind === 'branch') return true
  return row.entry.ready
}

function closeQuiz() {
  quizItem.value = null
  quizScopeLabel.value = ''
}

async function startFolderQuiz(nodeId: string, name: string) {
  const full = await loadComputerBasicsTree()
  const pos = findComputerNode(full, nodeId)
  if (!pos) return
  const entries = collectReadyEntriesUnder(pos.node)
  if (!entries.length) {
    ElMessage.warning('该范围内还没有可测验的讲义')
    return
  }
  try {
    await withBusy('正在读取范围内讲义…', async () => {
      const items: ComputerHandoutItem[] = []
      for (const entry of entries) {
        try {
          items.push(await loadComputerBasicsItem(entry.id))
        } catch {
          /* 缺篇跳过 */
        }
      }
      if (!items.length) throw new Error('范围内讲义读取失败')
      const learningPath = computerNodePathNames(full, nodeId)
      quizItem.value = buildComputerRangeQuizItem({
        scopeId: nodeId,
        scopeName: name,
        learningPath,
        items,
      })
      quizScopeLabel.value = learningPath.join(' / ') || name
      adminOpenId.value = ''
    })
  } catch (e) {
    if (isPromptCancel(e)) return
    ElMessage.error(e instanceof Error ? e.message : '打开测验失败')
  }
}

async function startEntryQuiz(entry: ComputerTreeEntry) {
  if (!entry.ready) {
    ElMessage.info('该小节即将开放')
    return
  }
  try {
    await withBusy('正在打开测验…', async () => {
      const item = await loadComputerBasicsItem(entry.id)
      quizItem.value = item
      quizScopeLabel.value = ''
      adminOpenId.value = ''
    })
  } catch (e) {
    if (isPromptCancel(e)) return
    ElMessage.error(e instanceof Error ? e.message : '打开测验失败')
  }
}

const EXPORT_DENIED = '没有权限下载保密内容'

function canDownloadRow(row: ComputerTreeRow) {
  if (row.locked && !isAdmin.value) return false
  if (row.kind === 'entry' && !row.entry.ready && !isAdmin.value) return false
  return true
}

async function downloadComputerEntry(entry: ComputerTreeEntry) {
  if (!isAdmin.value && (!entry.ready || entry.private)) {
    throw new Error(entry.ready ? EXPORT_DENIED : '该小节即将开放')
  }
  const item = await loadComputerBasicsItem(entry.id)
  await exportHandoutDocx(item.title, computerContentToHtml(item.content))
}

async function downloadComputerFolder(nodeId: string, name: string) {
  const node = await ensureComputerBasicsSubtreeLoaded(nodeId)
  const refs = collectHandoutExportRefs(node, isAdmin.value)
  if (!refs.length) {
    throw new Error(node.private && !isAdmin.value ? EXPORT_DENIED : '该范围内还没有可下载的讲义')
  }
  const packed: { path: string[]; title: string; html: string }[] = []
  for (const ref of refs) {
    try {
      const item = await loadComputerBasicsItem(ref.id)
      packed.push({
        path: ref.path,
        title: item.title || ref.title,
        html: computerContentToHtml(item.content),
      })
    } catch {
      /* 无权限或缺失的讲义不写入文档 */
    }
  }
  if (!packed.length) throw new Error('没有可下载的讲义')
  await exportHandoutFolderDocx(name, packed)
}

async function onDownloadRow(row: ComputerTreeRow) {
  if (!canDownloadRow(row)) {
    ElMessage.warning(EXPORT_DENIED)
    return
  }
  try {
    await withBusy('正在导出 Word…', async () => {
      if (row.kind === 'entry') await downloadComputerEntry(row.entry)
      else await downloadComputerFolder(row.id, row.name)
      adminOpenId.value = ''
    })
    ElMessage.success('已导出 Word')
  } catch (e) {
    if (isPromptCancel(e)) return
    ElMessage.error(e instanceof Error ? e.message : '导出失败')
  }
}

async function onBatchDownload(ids: string[]) {
  try {
    await withBusy('正在导出 Word…', async () => {
      const refs = pickHandoutExportRefs(tree.value, ids, isAdmin.value)
      if (!refs.length) throw new Error('请先勾选要下载的讲义')
      const packed: { path: string[]; title: string; html: string }[] = []
      for (const ref of refs) {
        try {
          const item = await loadComputerBasicsItem(ref.id)
          packed.push({
            path: ref.path,
            title: item.title || ref.title,
            html: computerContentToHtml(item.content),
          })
        } catch {
          /* 无权限或缺失的讲义不写入文档 */
        }
      }
      if (!packed.length) throw new Error('没有可下载的讲义')
      const title = batchHandoutExportTitle(refs)
      if (packed.length === 1) await exportHandoutDocx(packed[0]!.title, packed[0]!.html)
      else await exportHandoutFolderDocx(title, packed)
      batchOpen.value = false
    })
    ElMessage.success('已导出 Word')
  } catch (e) {
    if (isPromptCancel(e)) return
    ElMessage.error(e instanceof Error ? e.message : '导出失败')
  }
}

function openEntry(entry: ComputerTreeEntry, edit = false) {
  if (!entry.ready) {
    ElMessage.info('该小节即将开放')
    return
  }
  openComputerItem(entry.id, edit)
}

function openComputerItem(itemId: string, edit = false) {
  void router.push({
    name: (isHistory.value ? 'history-item' : 'computer-item') as 'history-item' | 'computer-item',
    params: { itemId },
    query: edit ? { edit: '1' } : {},
  })
}

async function promptName(title: string, initial = '') {
  await new Promise((resolve) => window.setTimeout(resolve, 60))
  const { value } = await ElMessageBox.prompt('请输入名称', title, {
    confirmButtonText: '确定',
    cancelButtonText: '取消',
    inputValue: initial,
    inputPattern: /\S+/,
    inputErrorMessage: '名称不能为空',
  })
  return String(value ?? '').trim()
}

function abortCatalogJob() {
  catalogLoadGen += 1
  cancelAmbientAbort()
  loading.value = false
  busyText.value = ''
  loadingNodeId.value = ''
}

async function withBusy<T>(text: string, fn: () => Promise<T>): Promise<T> {
  const signal = beginAmbientAbort()
  busyText.value = text
  try {
    return await runWithAmbientAbort(signal, fn)
  } finally {
    if (!signal.aborted) busyText.value = ''
  }
}

async function reloadKeepExpand(opts?: {
  focusId?: string
  parentId?: string | null
  node?: ComputerTreeNode
  entry?: ComputerTreeEntry
}) {
  const keep = { ...expanded.value }
  if (opts?.parentId) keep[opts.parentId] = true
  const next = await loadComputerBasicsTree(false)
  if (opts?.node && !treeHasId(next, opts.node.id)) {
    throw new Error(
      '分类接口写成功了，但读目录时这条不见了。云端讲义库还没接上，请在电脑执行 npm run setup:cf-storage 后重新部署。',
    )
  }
  if (opts?.entry && !treeHasId(next, opts.entry.id)) {
    throw new Error(
      '讲义接口写成功了，但读目录时这条不见了。云端讲义库还没接上，请在电脑执行 npm run setup:cf-storage 后重新部署。',
    )
  }
  tree.value = next
  expanded.value = keep
  folderTree.value = []
  adminOpenId.value = ''
  if (opts?.focusId) revealRow(opts.focusId, 'row')
}

async function onAddRoot() {
  try {
    const name = await promptName('新增大类')
    await withBusy('正在新增大类…', async () => {
      const created = await createComputerNode({ name })
      const node = { ...created, children: created.children ?? [], entries: created.entries ?? [] }
      await reloadKeepExpand({ focusId: node.id, node, parentId: null })
    })
    ElMessage.success('已新增大类')
  } catch (e) {
    if (isPromptCancel(e)) return
    ElMessage.error(e instanceof Error ? e.message : '新增失败')
  }
}

async function onAddChild(parentId: string) {
  try {
    const name = await promptName('新增小类')
    await withBusy('正在新增小类…', async () => {
      const created = await createComputerNode({ name, parentId })
      const node = { ...created, children: created.children ?? [], entries: created.entries ?? [] }
      await reloadKeepExpand({ focusId: node.id, parentId, node })
    })
    ElMessage.success('已新增小类')
  } catch (e) {
    if (isPromptCancel(e)) return
    ElMessage.error(e instanceof Error ? e.message : '新增失败')
  }
}

async function onAddItem(parentId: string) {
  try {
    const title = await promptName('新增讲义')
    const item = await withBusy('正在新增讲义…', async () => {
      const created = await createComputerItem({ parentId, title, content: '' })
      const entry: ComputerTreeEntry = { id: created.id, title: created.title, ready: true, type: created.type }
      await reloadKeepExpand({ focusId: created.id, parentId, entry })
      return created
    })
    ElMessage.success('已新增讲义，正在打开…')
    openComputerItem(item.id, true)
  } catch (e) {
    if (isPromptCancel(e)) return
    ElMessage.error(e instanceof Error ? e.message : '新增失败')
  }
}

async function onRenameNode(id: string, current: string) {
  try {
    const name = await promptName('编辑分类', current)
    await withBusy('正在保存分类…', async () => {
      await renameComputerNode(id, name)
      await reloadKeepExpand({ focusId: id })
    })
    ElMessage.success('已保存')
  } catch (e) {
    if (isPromptCancel(e)) return
    ElMessage.error(e instanceof Error ? e.message : '保存失败')
  }
}

async function onTogglePrivate(row: ComputerTreeRow) {
  const next = !row.ownPrivate
  try {
    await withBusy(next ? '正在设为私密…' : '正在设为公开…', async () => {
      if (row.kind === 'branch') await setComputerNodePrivate(row.id, next)
      else await setComputerItemPrivate(row.id, next)
      await reloadKeepExpand({ focusId: row.id })
    })
    ElMessage.success(
      row.kind === 'branch'
        ? next
          ? '已设为私密，下面的分类和讲义也只对管理员可见'
          : '已对外公开，下面的分类和讲义也一并公开'
        : next
          ? '已设为私密，仅管理员可见'
          : '已对外公开',
    )
  } catch (e) {
    if (isPromptCancel(e)) return
    ElMessage.error(e instanceof Error ? e.message : '设置失败')
  }
}

async function onDeleteNode(id: string, name: string) {
  try {
    await ElMessageBox.confirm(`确定删除分类「${name}」及其下属内容？`, '删除分类', {
      type: 'warning',
      confirmButtonText: '删除',
      cancelButtonText: '取消',
    })
    await withBusy('正在删除分类…', async () => {
      await deleteComputerNode(id)
      await reloadKeepExpand()
    })
    ElMessage.success('已删除')
  } catch (e) {
    if (isPromptCancel(e)) return
    ElMessage.error(e instanceof Error ? e.message : '删除失败')
  }
}

async function onDeleteEntry(entry: ComputerTreeEntry) {
  try {
    await ElMessageBox.confirm(`确定删除「${entry.title}」？`, '删除讲义', {
      type: 'warning',
      confirmButtonText: '删除',
      cancelButtonText: '取消',
    })
    await withBusy('正在删除讲义…', async () => {
      await deleteComputerItem(entry.id)
      await reloadKeepExpand()
    })
    ElMessage.success('已删除')
  } catch (e) {
    if (isPromptCancel(e)) return
    ElMessage.error(e instanceof Error ? e.message : '删除失败')
  }
}

function isPromptCancel(e: unknown) {
  return (
    isAbortError(e) ||
    e === 'cancel' ||
    e === 'close' ||
    (typeof e === 'string' && e.toLowerCase().includes('cancel'))
  )
}

function startMove(id: string, kind: 'branch' | 'entry', name: string) {
  movePickId.value = id
  moveKind.value = kind
  moveName.value = name
  adminOpenId.value = ''
  moveOpen.value = true
}

function rememberTreeOpen() {
  if (!treePersist) return
  writeTreeOpenState(treeScope.value, expanded.value, treeEl.value?.scrollTop ?? 0)
}

function onTreeScroll() {
  rememberTreeOpen()
}

const uploadFolders = computed(() => {
  const out: { id: string; label: string }[] = []
  const walk = (nodes: ComputerTreeNode[], prefix: string) => {
    for (const node of nodes) {
      const label = prefix ? `${prefix} / ${node.name}` : node.name
      out.push({ id: node.id, label })
      if (node.children.length) walk(node.children, label)
    }
  }
  walk(tree.value, '')
  return out
})

function onRowDragStart(e: DragEvent, row: ComputerTreeRow) {
  if (!isAdmin.value) return
  const target = e.target as HTMLElement | null
  if (target?.closest('.computer-tree__more, .computer-tree__admin, .computer-tree__caret-btn')) {
    e.preventDefault()
    return
  }
  dragKind.value = row.kind
  dragId.value = row.id
  e.dataTransfer?.setData('text/plain', row.id)
  if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move'
}

function siblingDrop(kind: 'branch' | 'entry', sourceId: string, targetId: string) {
  if (kind === 'branch') {
    const src = findComputerNode(tree.value, sourceId)
    const dst = findComputerNode(tree.value, targetId)
    if (!src || !dst) return null
    if ((src.parent?.id ?? null) !== (dst.parent?.id ?? null)) return null
    return { srcIndex: src.index, dstIndex: dst.index, parentId: src.parent?.id ?? null }
  }
  const src = findComputerEntry(tree.value, sourceId)
  const dst = findComputerEntry(tree.value, targetId)
  if (!src || !dst || src.node.id !== dst.node.id) return null
  return { srcIndex: src.index, dstIndex: dst.index, parentId: src.node.id }
}

function onRowDragOver(e: DragEvent, row: ComputerTreeRow) {
  if (!dragId.value || dragKind.value !== row.kind || dragId.value === row.id) return
  if (!siblingDrop(dragKind.value, dragId.value, row.id)) return
  e.preventDefault()
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'
  const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
  const place = e.clientY < rect.top + rect.height / 2 ? 'before' : 'after'
  dropHint.value = { id: row.id, place }
}

function onRowDragEnd() {
  dragKind.value = ''
  dragId.value = ''
  dropHint.value = null
}

async function onRowDrop(e: DragEvent, row: ComputerTreeRow) {
  e.preventDefault()
  const kind = dragKind.value
  const sourceId = dragId.value
  const hint = dropHint.value
  onRowDragEnd()
  if (!kind || !sourceId || kind !== row.kind || sourceId === row.id) return
  const pos = siblingDrop(kind, sourceId, row.id)
  if (!pos) {
    ElMessage.info('拖拽只调整同一层的顺序，换文件夹请用「移动位置」')
    return
  }
  const place = hint?.id === row.id ? hint.place : 'after'
  let index = pos.dstIndex + (place === 'after' ? 1 : 0)
  if (pos.srcIndex < index) index -= 1
  if (index === pos.srcIndex) return
  try {
    await withBusy('正在调整位置…', async () => {
      if (kind === 'branch') await moveComputerNode(sourceId, { parentId: pos.parentId, index })
      else if (pos.parentId) await moveComputerItem(sourceId, { parentId: pos.parentId, index })
      if (pos.parentId) expanded.value = { ...expanded.value, [pos.parentId]: true }
      await reloadKeepExpand({ focusId: sourceId, parentId: pos.parentId })
    })
  } catch (err) {
    if (isPromptCancel(err)) return
    ElMessage.error(err instanceof Error ? err.message : '移动失败')
  }
}

async function onUploadConfirm(payload: { parentId: string; files: File[] }) {
  uploadBusy.value = true
  let ok = 0
  const fails: string[] = []
  try {
    for (const file of payload.files) {
      try {
        const imported = await handoutFromUploadFile(file)
        await createComputerItem({ parentId: payload.parentId, title: imported.title, content: imported.html })
        ok += 1
      } catch (err) {
        fails.push(`${file.name}：${err instanceof Error ? err.message : '上传失败'}`)
      }
    }
    if (ok) {
      expanded.value = { ...expanded.value, [payload.parentId]: true }
      await reloadKeepExpand({ parentId: payload.parentId })
      uploadOpen.value = false
    }
    if (fails.length) ElMessage.warning(ok ? `已上传 ${ok} 篇，还有 ${fails.length} 个失败。${fails[0]}` : fails[0] || '上传失败')
    else ElMessage.success(`已上传 ${ok} 篇`)
  } finally {
    uploadBusy.value = false
  }
}

async function confirmMove(payload: { libraryId: HandoutLibraryId; targetId: string }) {
  const rowId = movePickId.value
  const kind = moveKind.value
  const target = payload.targetId
  if (!rowId || !target) {
    ElMessage.warning('请先选择要放到的位置')
    return
  }
  moveOpen.value = false
  if (payload.libraryId !== currentLibrary.value) {
    try {
      await withBusy(`正在搬到${handoutLibraryLabel(payload.libraryId)}…`, async () => {
        const isPrivate =
          kind === 'entry'
            ? findComputerEntry(tree.value, rowId)?.entry.private !== false
            : Boolean(findComputerNode(tree.value, rowId)?.node.private)
        await transferHandout({
          from: currentLibrary.value,
          to: payload.libraryId,
          kind,
          id: rowId,
          parentId: target === '__root__' ? null : target,
          isPrivate,
        })
        await reloadKeepExpand()
      })
      movePickId.value = ''
      ElMessage.success(`已移动到${handoutLibraryLabel(payload.libraryId)}`)
    } catch (e) {
      if (isPromptCancel(e)) return
      ElMessage.error(e instanceof Error ? e.message : '移动失败')
    }
    return
  }
  try {
    await withBusy('正在移动…', async () => {
      if (kind === 'branch') {
        const parentId = target === '__root__' ? null : target
        const destLen =
          parentId == null
            ? tree.value.length
            : (findComputerNode(tree.value, parentId)?.node.children.length ?? 0)
        await moveComputerNode(rowId, { parentId, index: destLen })
        if (parentId) expanded.value = { ...expanded.value, [parentId]: true }
        await reloadKeepExpand({ focusId: rowId, parentId })
      } else {
        const dest = findComputerNode(tree.value, target)
        await moveComputerItem(rowId, { parentId: target, index: dest?.node.entries.length ?? 0 })
        expanded.value = { ...expanded.value, [target]: true }
        await reloadKeepExpand({ focusId: rowId, parentId: target })
      }
    })
    movePickId.value = ''
    ElMessage.success('已移动到新位置')
  } catch (e) {
    if (isPromptCancel(e)) return
    ElMessage.error(e instanceof Error ? e.message : '移动失败')
  }
}

async function syncCloudIfLocalAdmin(force = false) {
  if (!isAdmin.value || !isLocalNodeWenguApi()) return null
  if (!force && cloudPullOnce) return null
  cloudPullOnce = true
  if (force) busyText.value = '正在从云端同步手机上新增的讲义…'
  try {
    return await pullComputerBasicsFromCloud()
  } catch (e) {
    cloudPullOnce = false
    throw e
  }
}

function catalogEntryCount(nodes: ComputerTreeNode[]): number {
  return nodes.reduce(function walk(n, node): number {
    return n + node.entries.length + node.children.reduce(walk, 0)
  }, 0)
}

async function pullCloudInBackground(gen: number) {
  try {
    const pulled = await syncCloudIfLocalAdmin(false)
    if (gen !== catalogLoadGen) return
    if (!pulled?.wrote) return
    clearComputerBasicsCache()
    const next = await loadComputerBasicsTree(true)
    if (gen !== catalogLoadGen) return
    tree.value = next
    ElMessage.success(`已从云端并入 ${pulled.wrote} 篇`)
  } catch (e) {
    if (gen !== catalogLoadGen || isAbortError(e)) return
    ElMessage.warning(e instanceof Error ? `云端同步失败：${e.message}` : '云端同步失败，先显示本机目录')
  }
}

async function restoreOpened(next: ComputerTreeNode[], gen: number) {
  const saved = readTreeOpenIds(treeScope.value)
  let shown = next
  const needsLayers = saved.some((id) => findComputerNode(shown, id)?.node.loaded === false)
  if (needsLayers) {
    try {
      shown = await reloadComputerBasicsDir(saved)
    } catch {
      /* 展开层读失败时仍显示已有目录 */
    }
  }
  if (gen !== catalogLoadGen) return
  tree.value = shown
  const restored: Record<string, boolean> = {}
  for (const id of saved) {
    if (treeHasId(shown, id)) restored[id] = true
  }
  treePersist = true
  expanded.value = restored
  const scroll = readTreeScroll(treeScope.value)
  afterLayout(() => {
    if (treeEl.value && scroll) treeEl.value.scrollTop = scroll
  })
}

async function load(force = false) {
  const gen = ++catalogLoadGen
  const signal = beginAmbientAbort()
  error.value = ''
  treePersist = false
  if (tree.value.length) busyText.value = '正在刷新目录…'
  else loading.value = true
  try {
    const next = await runWithAmbientAbort(signal, () => loadComputerBasicsTree(force, signal))
    if (gen !== catalogLoadGen) return
    await restoreOpened(next, gen)
    void pullCloudInBackground(gen)
  } catch (e) {
    if (gen !== catalogLoadGen || isAbortError(e)) return
    error.value = e instanceof Error ? e.message : '读取目录失败'
    treePersist = true
  } finally {
    if (gen === catalogLoadGen) {
      loading.value = false
      busyText.value = ''
    }
  }
}

async function forceRefreshCatalog() {
  const gen = ++catalogLoadGen
  beginAmbientAbort()
  error.value = ''
  const keep = { ...expanded.value }
  const previous = tree.value
  loading.value = true
  busyText.value = '正在清除缓存并重新加载目录…'
  try {
    let pulled: { wrote?: number } | null = null
    try {
      pulled = await syncCloudIfLocalAdmin(true)
    } catch (e) {
      if (gen !== catalogLoadGen || isAbortError(e)) return
      ElMessage.warning(e instanceof Error ? `云端同步失败：${e.message}` : '云端同步失败，先显示本机目录')
    }
    if (gen !== catalogLoadGen) return
    clearComputerBasicsCache()
    await wipeHandoutDiskCacheScope(computerHandoutCacheScope())
    if (gen !== catalogLoadGen) return
    let next: ComputerTreeNode[]
    try {
      next = await loadComputerBasicsTree(true)
    } catch (e) {
      if (previous.length) throw e
      next = await reloadComputerBasicsDir(Object.keys(keep).filter((id) => keep[id]))
    }
    if (gen !== catalogLoadGen) return
    tree.value = next
    const restored: Record<string, boolean> = {}
    for (const [id, on] of Object.entries(keep)) {
      if (on && treeHasId(next, id)) restored[id] = true
    }
    expanded.value = restored
    const count = catalogEntryCount(next)
    const extra = pulled?.wrote ? `，并从云端并入 ${pulled.wrote} 篇` : ''
    ElMessage.success(`已清除缓存并重新加载，共 ${count} 篇${extra}`)
  } catch (e) {
    if (gen !== catalogLoadGen || isAbortError(e)) return
    if (previous.length) tree.value = previous
    error.value = e instanceof Error ? e.message : '刷新失败'
    ElMessage.error(error.value)
  } finally {
    if (gen === catalogLoadGen) {
      loading.value = false
      busyText.value = ''
    }
  }
}

onMounted(() => {
  void load()
})

watch(isAdmin, () => {
  clearComputerBasicsCache()
  folderTree.value = []
  void load()
})

watch(expanded, rememberTreeOpen, { deep: true })

watch(
  () => route.name,
  (name) => {
    if (name !== 'computer' && name !== 'history') return
    bindComputerHandoutScope(name === 'history' ? 'history' : 'computer')
    treePersist = false
    tree.value = []
    expanded.value = {}
    quizItem.value = null
    cloudPullOnce = false
    void load()
  },
)

watch(mapOpen, async (on) => {
  if (!on) return
  try {
    folderTree.value = await loadComputerBasicsTree()
  } catch {
    folderTree.value = tree.value
  }
})

watch(moveOpen, async (on) => {
  if (!on) return
  moveTreeLoading.value = true
  try {
    const loaded = await Promise.all(
      HANDOUT_LIBRARIES.map(async (lib) => [lib.id, await loadHandoutLibraryTree(lib.id)] as const),
    )
    const next: Partial<Record<HandoutLibraryId, ComputerTreeNode[]>> = {}
    for (const [id, nodes] of loaded) next[id] = nodes
    moveTrees.value = next
  } catch {
    moveTrees.value = { [currentLibrary.value]: tree.value }
  } finally {
    moveTreeLoading.value = false
  }
})

onBeforeUnmount(() => {
  rememberTreeOpen()
  window.clearTimeout(flashTimer)
  abortCatalogJob()
})
</script>

<template>
  <section class="computer-page" :class="{ 'is-quiz': Boolean(quizItem) }">
    <header v-if="!quizItem" class="computer-page__head">
      <div class="computer-page__title-row">
        <el-button-group class="computer-page__nav-btns">
          <el-button size="small" :icon="Download" title="批量下载讲义" @click="batchOpen = true">批量下载</el-button>
          <el-button
            v-if="isAdmin"
            size="small"
            :icon="Upload"
            title="上传 docx 或 md"
            @click="uploadOpen = true"
          >
            上传
          </el-button>
          <el-button size="small" :icon="Share" title="查看知识分布" @click="mapOpen = true">分布</el-button>
          <el-button
            v-if="!isHistory"
            size="small"
            :icon="Collection"
            title="AI 题目整理"
            @click="router.push({ name: 'computer-book' })"
          >
            题目
          </el-button>
          <el-button
            size="small"
            :icon="Notebook"
            title="学习日志"
            @click="router.push({ name: isHistory ? 'history-log' : 'computer-log' })"
          >
            日志
          </el-button>
          <el-button
            size="small"
            :icon="Refresh"
            title="清除本地缓存；本机还会从云端并入手机上新增的讲义"
            @click="forceRefreshCatalog"
          >
            刷新
          </el-button>
        </el-button-group>
        <el-tooltip v-if="isAdmin" content="新增大类" placement="top">
          <el-button size="small" type="primary" :icon="Plus" @click="onAddRoot">大类</el-button>
        </el-tooltip>
      </div>
      <p class="computer-page__lead">
        <template v-if="isHistory">
          分类是树形结构。管理员可上传 docx、md，或直接新增讲义。同一层可以拖拽排序。看完一篇再返回，目录会停在刚才展开的位置。
        </template>
        <template v-else>
          分类是树形结构，大类下可叠多层小类。管理员登录后可直接新增、改名。电脑本机打开时会把手机云端新增的讲义并回来；「检查并更新」只刷新应用，不会清空目录。
        </template>
      </p>
      <p v-if="!isHistory && quizStats.lifetimeTotal" class="computer-page__stats">
        累计测验 {{ quizStats.lifetimeTotal }} 题，答对 {{ quizStats.lifetimeCorrect }}。
        <template v-if="quizStats.todayTotal">
          今天测了
          {{ quizStats.todayModules.map((m) => m.label).join('、') || '若干模块' }}
          ，共 {{ quizStats.todayTotal }} 题，答对 {{ quizStats.todayCorrect }}。
        </template>
        <template v-else>今天还没有完成测验。</template>
      </p>
    </header>

    <div v-if="quizItem" class="computer-tree-card computer-tree-card--quiz">
      <div class="computer-book-wrap">
        <ComputerQuizPanel
          :key="quizItem.id"
          :item="quizItem"
          :scope-label="quizScopeLabel || undefined"
          @close="closeQuiz"
        />
      </div>
    </div>
    <div v-else class="computer-tree-card">
      <div class="computer-tree-head">
        <span>讲义目录</span>
        <span v-if="!loading && !error" class="computer-tree-head__count">{{ entryCount }} 篇</span>
      </div>
      <div v-if="loading && !rows.length" class="computer-busy-panel">
        <ComputerBusyHint text="正在读取目录…" hint="可取消后重试；刷新页面也会停掉未完成的请求。" />
        <el-button type="danger" plain @click="abortCatalogJob">取消加载</el-button>
      </div>
      <p v-else-if="error" class="computer-tree__status computer-tree__status--error">
        {{ error }}
        <el-button size="small" @click="load">重试</el-button>
      </p>
      <ul
        v-else
        ref="treeEl"
        class="computer-tree"
        role="tree"
        @pointerdown="onTreePointerDown"
        @scroll="onTreeScroll"
      >
        <li
          v-for="row in rows"
          :key="`${row.kind}-${row.id}`"
          class="computer-tree__row"
          :class="{
            'is-branch': row.kind === 'branch',
            'is-leaf': row.kind === 'entry',
            'is-root': row.kind === 'branch' && row.depth === 0,
            'is-empty': row.kind === 'branch' && !row.expandable,
            'is-flash': flashId === row.id,
            'is-draggable': isAdmin,
            'is-drop-before': dropHint?.id === row.id && dropHint.place === 'before',
            'is-drop-after': dropHint?.id === row.id && dropHint.place === 'after',
          }"
          :data-tree-id="row.id"
          :style="{ '--tree-depth': row.depth }"
          role="treeitem"
          :aria-expanded="row.kind === 'branch' ? Boolean(expanded[row.id]) : undefined"
          @dragover="onRowDragOver($event, row)"
          @drop="onRowDrop($event, row)"
          @dragend="onRowDragEnd"
        >
          <div
            class="computer-tree__line"
            :class="{
              'is-admin': isAdmin,
              'is-admin-open': adminOpenId === row.id,
            }"
          >
            <div class="computer-tree__main">
              <button
                v-if="row.kind === 'branch' && row.expandable"
                type="button"
                class="computer-tree__caret-btn"
                :class="{ 'is-open': expanded[row.id], 'is-loading': loadingNodeId === row.id }"
                :aria-label="expanded[row.id] ? '折叠' : '展开'"
                @click.stop="toggle(row.id, true)"
              >
                <el-icon :size="12"><ArrowRight /></el-icon>
              </button>
              <span v-else class="computer-tree__caret-spacer" aria-hidden="true">
                <el-icon v-if="row.kind === 'branch'" class="computer-tree__caret-ghost" :size="12">
                  <ArrowRight />
                </el-icon>
              </span>
              <div
                v-if="row.kind === 'branch'"
                class="computer-tree__toggle"
                :class="{
                  'is-root': row.depth === 0,
                  'is-open': expanded[row.id],
                  'is-clickable': row.expandable,
                }"
                :draggable="isAdmin"
                @dragstart.stop="onRowDragStart($event, row)"
                @click="toggle(row.id, row.expandable)"
              >
                <el-icon class="computer-tree__kind" :size="16">
                  <FolderOpened v-if="expanded[row.id]" />
                  <Folder v-else />
                </el-icon>
                <span class="computer-tree__name">{{ row.name }}</span>
                <span v-if="!row.expandable" class="computer-tree__soon">{{
                  isAdmin ? '空' : '即将开放'
                }}</span>
              </div>
              <button
                v-else
                type="button"
                class="computer-tree__leaf"
                :class="{ 'is-ready': row.entry.ready }"
                :draggable="isAdmin"
                @dragstart.stop="onRowDragStart($event, row)"
                @click="openEntry(row.entry)"
              >
                <el-icon class="computer-tree__kind computer-tree__kind--doc" :size="16">
                  <Document />
                </el-icon>
                <span class="computer-tree__leaf-title">{{ row.entry.title }}</span>
                <span v-if="!row.entry.ready && !isAdmin" class="computer-tree__soon">即将开放</span>
              </button>
              <span v-if="row.locked" class="computer-tree__lock" title="仅管理员可见">
                <el-icon :size="14"><Lock /></el-icon>
              </span>
              <button
                v-if="rowHasMore(row)"
                type="button"
                class="computer-tree__more"
                :class="{ 'is-on': adminOpenId === row.id }"
                aria-label="显示操作"
                :aria-expanded="adminOpenId === row.id"
                @pointerdown.stop
                @click.stop="toggleAdmin(row.id)"
              >
                <el-icon :size="16"><MoreFilled /></el-icon>
              </button>
            </div>
            <div
              v-if="rowHasMore(row)"
              class="computer-tree__admin"
              :class="{ 'is-open': adminOpenId === row.id }"
              @pointerdown.stop
            >
              <template v-if="row.kind === 'branch'">
                <button v-if="!isHistory" type="button" class="computer-tree__icon" @click.stop="startFolderQuiz(row.id, row.name)">AI测验</button>
                <button
                  v-if="canDownloadRow(row)"
                  type="button"
                  class="computer-tree__icon"
                  @click.stop="onDownloadRow(row)"
                >
                  下载
                </button>
                <template v-if="isAdmin">
                  <button type="button" class="computer-tree__icon" draggable="false" @click.stop="onAddChild(row.id)">新建小类</button>
                  <button type="button" class="computer-tree__icon" draggable="false" @click.stop="onAddItem(row.id)">新增讲义</button>
                  <button type="button" class="computer-tree__icon" draggable="false" @click.stop="onRenameNode(row.id, row.name)">编辑</button>
                  <button type="button" class="computer-tree__icon" @click.stop="onTogglePrivate(row)">
                    {{ row.ownPrivate ? '对外公开' : '设为私密' }}
                  </button>
                  <button type="button" class="computer-tree__icon" @click.stop="startMove(row.id, 'branch', row.name)">移动位置</button>
                  <button type="button" class="computer-tree__icon is-danger" @click.stop="onDeleteNode(row.id, row.name)">删除</button>
                </template>
              </template>
              <template v-else>
                <button
                  v-if="!isHistory && row.entry.ready"
                  type="button"
                  class="computer-tree__icon"
                  @click.stop="startEntryQuiz(row.entry)"
                >
                  AI测验
                </button>
                <button
                  v-if="canDownloadRow(row)"
                  type="button"
                  class="computer-tree__icon"
                  @click.stop="onDownloadRow(row)"
                >
                  下载
                </button>
                <template v-if="isAdmin">
                  <button type="button" class="computer-tree__icon" draggable="false" @click.stop="openEntry(row.entry, true)">编辑</button>
                  <button type="button" class="computer-tree__icon" @click.stop="onTogglePrivate(row)">
                    {{ row.ownPrivate ? '对外公开' : '设为私密' }}
                  </button>
                  <button type="button" class="computer-tree__icon" @click.stop="startMove(row.id, 'entry', row.entry.title)">移动位置</button>
                  <button type="button" class="computer-tree__icon is-danger" @click.stop="onDeleteEntry(row.entry)">删除</button>
                </template>
              </template>
            </div>
          </div>
        </li>
      </ul>
      <div v-if="busyText" class="computer-busy-cover">
        <div class="computer-busy-cover__box">
          <ComputerBusyHint :text="busyText" hint="可随时取消，不必等接口自己结束。" />
          <el-button type="danger" plain @click="abortCatalogJob">取消加载</el-button>
        </div>
      </div>
    </div>
    <ComputerMoveDialog
      v-model="moveOpen"
      :tree="tree"
      :trees="moveTrees"
      :current-library="currentLibrary"
      :loading="moveTreeLoading"
      :moving-id="movePickId"
      :moving-kind="moveKind"
      :moving-name="moveName"
      @confirm="confirmMove"
    />
    <ComputerCategoryMapDialog
      v-model="mapOpen"
      :tree="folderTree.length ? folderTree : tree"
      :root-name="isHistory ? '历史整理' : '计算机基础'"
    />
    <HandoutBatchDownloadDialog
      v-model="batchOpen"
      :tree="tree"
      :admin="isAdmin"
      :busy="Boolean(busyText)"
      @confirm="onBatchDownload"
    />
    <HandoutUploadDialog
      v-model="uploadOpen"
      :folders="uploadFolders"
      :busy="uploadBusy"
      @confirm="onUploadConfirm"
    />
  </section>
</template>

<style scoped>
.computer-page {
  flex: 1 1 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding: 16px 16px 12px;
}

.computer-page.is-quiz {
  padding-top: 8px;
}

.computer-page__head {
  flex-shrink: 0;
  margin-bottom: 14px;
}

.computer-page__title-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px 12px;
  margin-bottom: 8px;
}

.computer-page__nav-btns {
  flex: 1 1 auto;
  min-width: 0;
  flex-wrap: wrap;
}

.computer-page__nav-btns :deep(.el-button) {
  margin: 0;
}

.computer-page__lead {
  margin: 0;
  font-size: 13px;
  color: var(--app-text-muted);
}

.computer-page__stats {
  margin: 8px 0 0;
  font-size: 13px;
  line-height: 1.55;
  color: var(--app-text);
}

.computer-tree-card {
  position: relative;
  flex: 0 1 auto;
  min-height: 0;
  max-width: 52rem;
  width: 100%;
  display: flex;
  flex-direction: column;
  border: none;
  border-radius: 14px;
  overflow: hidden;
  background: #fff;
  box-shadow: 0 8px 28px rgb(15 23 42 / 5%);
}

.computer-tree-card--quiz {
  flex: 1 1 0;
  max-width: none;
}

.computer-busy-panel {
  flex: 1 1 0;
  min-height: 160px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
}

.computer-busy-cover {
  position: absolute;
  inset: 44px 0 0;
  z-index: 3;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgb(255 255 255 / 82%);
}

.computer-busy-cover__box {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 8px 16px 20px;
  max-width: min(22rem, calc(100% - 24px));
}

.computer-tree-head {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 11px 16px;
  font-size: 13px;
  font-weight: 700;
  letter-spacing: 0.02em;
  color: var(--app-text);
  background: color-mix(in srgb, var(--app-primary-soft) 32%, #fff);
}

.computer-tree-head__count {
  font-size: 12px;
  font-weight: 600;
  color: var(--app-text-muted);
}

.computer-book-wrap {
  flex: 1 1 0;
  min-height: 0;
  overflow: hidden;
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
}

.computer-tree__status {
  margin: 0;
  padding: 16px 14px;
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 13px;
  color: var(--app-text-muted);
}

.computer-tree__status--error {
  color: var(--app-danger);
}

.computer-tree {
  flex: 0 1 auto;
  min-height: 0;
  margin: 0;
  padding: 6px 8px 10px;
  list-style: none;
  overflow-x: hidden;
  overflow-y: auto;
}

.computer-tree__row {
  position: relative;
  scroll-margin: 12px;
}

.computer-tree__row.is-draggable .computer-tree__toggle,
.computer-tree__row.is-draggable .computer-tree__leaf {
  cursor: grab;
}

.computer-tree__row:has(.computer-tree__admin.is-open) {
  z-index: 2;
}

.computer-tree__row.is-drop-before .computer-tree__main {
  box-shadow: inset 0 2px 0 var(--app-primary);
}

.computer-tree__row.is-drop-after .computer-tree__main {
  box-shadow: inset 0 -2px 0 var(--app-primary);
}

.computer-tree__row.is-flash .computer-tree__main {
  background: color-mix(in srgb, var(--app-primary-soft) 78%, #fff);
}

.computer-tree__line {
  display: flex;
  flex-direction: column;
  align-items: stretch;
}

.computer-tree__main {
  position: relative;
  display: flex;
  align-items: flex-start;
  gap: 2px;
  min-height: 40px;
  padding: 2px 4px 2px calc(6px + var(--tree-depth, 0) * 18px);
  border-radius: 10px;
  border: none;
  transition: background-color 0.12s ease;
}

.computer-tree__row.is-empty .computer-tree__main {
  min-height: 36px;
  opacity: 0.92;
}

.computer-tree__row.is-root .computer-tree__main {
  background: color-mix(in srgb, var(--app-primary-soft) 34%, #fff);
}

.computer-tree__row.is-root + .computer-tree__row.is-root {
  margin-top: 4px;
}

.computer-tree__caret-btn,
.computer-tree__caret-spacer {
  flex: 0 0 22px;
  width: 22px;
  height: 22px;
  margin: 8px 0 0;
  padding: 0;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: #94a3b8;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  line-height: 0;
  cursor: pointer;
}

.computer-tree__caret-btn :deep(.el-icon) {
  display: flex;
  align-items: center;
  justify-content: center;
  margin: 0;
  line-height: 0;
}

.computer-tree__caret-btn :deep(svg) {
  display: block;
}

.computer-tree__caret-btn {
  transition: background-color 0.12s ease, transform 0.15s ease, color 0.12s ease;
}

.computer-tree__caret-btn.is-open {
  transform: rotate(90deg);
  transform-origin: center center;
  color: var(--app-primary);
}

.computer-tree__caret-btn.is-loading {
  opacity: 0.45;
}

.computer-tree__caret-btn:hover {
  background: rgb(15 23 42 / 7%);
}

.computer-tree__caret-ghost {
  display: flex;
  align-items: center;
  justify-content: center;
  opacity: 0.28;
}

.computer-tree__toggle,
.computer-tree__leaf {
  appearance: none;
  -webkit-appearance: none;
  display: flex;
  align-items: flex-start;
  gap: 8px;
  flex: 1 1 auto;
  min-width: 0;
  margin: 0;
  padding: 8px 6px 8px 2px;
  border: none;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  white-space: normal;
}

.computer-tree__toggle.is-clickable {
  cursor: pointer;
}

.computer-tree__leaf {
  cursor: pointer;
}

.computer-tree__more {
  appearance: none;
  flex: 0 0 auto;
  width: 32px;
  height: 32px;
  margin: 4px 2px 0 0;
  padding: 0;
  border: none;
  border-radius: 8px;
  background: rgb(15 23 42 / 4%);
  color: var(--app-text-muted);
  display: grid;
  place-items: center;
  cursor: pointer;
}

.computer-tree__lock {
  flex: 0 0 auto;
  margin: 8px 2px 0 0;
  color: var(--app-text-muted);
  display: grid;
  place-items: center;
}

.computer-tree__more.is-on,
.computer-tree__line.is-admin-open .computer-tree__more {
  color: var(--app-primary);
  background: color-mix(in srgb, var(--app-primary-soft) 70%, #fff);
}

.computer-tree__admin {
  display: none;
  grid-template-columns: 1fr 1fr;
  gap: 6px;
  margin: 0 6px 8px calc(28px + var(--tree-depth, 0) * 18px);
  padding: 8px;
  border-radius: 10px;
  background: color-mix(in srgb, var(--app-primary-soft) 32%, #fff);
  box-shadow: 0 6px 16px rgb(15 23 42 / 6%);
}

.computer-tree__admin.is-open {
  display: grid;
}

.computer-tree__name {
  min-width: 0;
  flex: 1 1 auto;
  white-space: normal;
  font-weight: 700;
  line-height: 1.35;
}

.computer-tree__row.is-root .computer-tree__name {
  font-size: 0.98em;
}

.computer-tree__kind {
  flex-shrink: 0;
  margin-top: 2px;
  color: #d97706;
}

.computer-tree__kind--doc {
  color: var(--app-primary);
}

.computer-tree__leaf-title {
  min-width: 0;
  flex: 1 1 auto;
  white-space: normal;
  font-weight: 500;
  line-height: 1.35;
  color: var(--app-text);
}

.computer-tree__leaf:not(.is-ready) .computer-tree__leaf-title {
  color: var(--app-text-muted);
}

.computer-tree__row:hover .computer-tree__main {
  background: color-mix(in srgb, var(--app-primary-soft) 48%, #fff);
}

.computer-tree__row.is-root:hover .computer-tree__main {
  background: color-mix(in srgb, var(--app-primary-soft) 62%, #fff);
}

.computer-tree__soon {
  margin-left: auto;
  margin-top: 2px;
  flex-shrink: 0;
  font-size: 11px;
  font-weight: 650;
  color: var(--app-text-muted);
  background: color-mix(in srgb, var(--app-border-soft) 70%, #fff);
  border-radius: 999px;
  padding: 2px 8px;
}

.computer-tree__icon {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 32px;
  margin: 0;
  padding: 6px 8px;
  border: none;
  border-radius: 8px;
  background: color-mix(in srgb, var(--app-primary-soft) 55%, #fff);
  color: var(--app-primary);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}

.computer-tree__icon:hover {
  background: color-mix(in srgb, var(--app-primary-soft) 80%, #fff);
}

.computer-tree__icon.is-danger {
  grid-column: 1 / -1;
  color: var(--app-danger);
}

.computer-tree__icon.is-danger:hover {
  background: #fee2e2;
}

@media (min-width: 901px) {
  .computer-page {
    padding: 24px 40px 24px;
  }

  .computer-page__head,
  .computer-tree-card {
    width: 100%;
    max-width: 80rem;
    margin-inline: auto;
  }

  .computer-tree-card--quiz {
    max-width: 88rem;
  }

  .computer-tree {
    padding: 8px 12px 14px;
  }
}

@media (min-width: 901px) and (hover: hover) and (pointer: fine) {
  .computer-tree__more {
    opacity: 0;
    transition: opacity 0.12s ease;
  }

  .computer-tree__row:hover .computer-tree__more,
  .computer-tree__more.is-on,
  .computer-tree__line.is-admin-open .computer-tree__more {
    opacity: 1;
  }
}
</style>
