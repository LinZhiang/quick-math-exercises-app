<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { ArrowRight, Document, Folder, FolderOpened, MoreFilled } from '@element-plus/icons-vue'
import { exportQuizBookDocx } from '@/utils/quiz/quizBookDocx'
import {
  frontendQuizBookTick,
  listFrontendQuizFavoriteRecords,
  listFrontendQuizWrongRecords,
  removeFrontendQuizFavorites,
  removeFrontendQuizWrongs,
  type StoredFrontendQuizRecord,
} from '@/utils/frontend/frontendHandoutQuizStorage'
import { removeFrontendQuizNotes } from '@/utils/frontend/frontendHandoutQuizNotes'
import {
  buildFrontendQuizBookTree,
  defaultExpandedQuizBookIds,
  findFrontendQuizBookNode,
  flattenFrontendQuizBookRows,
  type FrontendQuizBookRow,
  type FrontendQuizBookTreeNode,
} from '@/utils/frontend/frontendQuizBookTree'
import {
  clearFrontendLearningCache,
  createFrontendNode,
  loadFrontendLearningTree,
  renameFrontendNode,
  type FrontendTreeNode,
} from '@/utils/frontend/frontendLearning'
import { isWenguAdmin, wenguAuthTick } from '@/utils/computer/wenguAuthStore'
import FrontendBusyHint from './FrontendBusyHint.vue'

const router = useRouter()
const tab = ref<'wrong' | 'favorite'>('wrong')
const catalog = ref<FrontendTreeNode[]>([])
const loading = ref(true)
const exporting = ref(false)
const expanded = ref<Record<string, boolean>>({})
const selectedIds = ref(new Set<string>())

const wrongs = computed(() => {
  void frontendQuizBookTick.value
  return listFrontendQuizWrongRecords()
})
const favs = computed(() => {
  void frontendQuizBookTick.value
  return listFrontendQuizFavoriteRecords()
})
const sourceRows = computed(() => (tab.value === 'wrong' ? wrongs.value : favs.value))
const isAdmin = computed(() => {
  void wenguAuthTick.value
  return isWenguAdmin()
})

function canManageRow(row: FrontendQuizBookRow) {
  return isAdmin.value && row.id !== '__other__' && !row.id.startsWith('orphan:')
}

function isPromptCancel(error: unknown) {
  return error === 'cancel' || error === 'close'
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

async function reloadCatalog() {
  clearFrontendLearningCache()
  catalog.value = await loadFrontendLearningTree(true)
}

async function onRowCommand(cmd: string | number, row: FrontendQuizBookRow) {
  const key = String(cmd)
  try {
    if (key === 'edit' && row.kind === 'entry') {
      void router.push({
        name: 'frontend-item',
        params: { itemId: row.id },
        query: { edit: '1' },
      })
      return
    }
    if (key === 'edit') {
      const name = await promptName('编辑分类', row.name)
      await renameFrontendNode(row.id, name)
      await reloadCatalog()
      ElMessage.success('已保存')
      return
    }
    if (key === 'add-child') {
      const name = await promptName('新建小类')
      await createFrontendNode({ name, parentId: row.id })
      expanded.value = { ...expanded.value, [row.id]: true }
      await reloadCatalog()
      ElMessage.success('已新建小类，可在讲义目录里看到')
    }
  } catch (error) {
    if (isPromptCancel(error)) return
    ElMessage.error(error instanceof Error ? error.message : '操作失败')
  }
}

const bookTree = computed(() => buildFrontendQuizBookTree(catalog.value, sourceRows.value))

const treeRows = computed(() => flattenFrontendQuizBookRows(bookTree.value, expanded.value))

function toggleExpand(id: string) {
  expanded.value = { ...expanded.value, [id]: !expanded.value[id] }
}

function openNode(id: string) {
  void router.push({
    name: 'frontend-book-node',
    query: { id, tab: tab.value },
  })
}

function collectTreeIds(nodes: FrontendQuizBookTreeNode[]): string[] {
  const ids: string[] = []
  const walk = (list: FrontendQuizBookTreeNode[]) => {
    for (const node of list) {
      ids.push(node.id)
      walk(node.children)
    }
  }
  walk(nodes)
  return ids
}

function subtreeIds(node: FrontendQuizBookTreeNode): string[] {
  const ids = [node.id]
  for (const child of node.children) ids.push(...subtreeIds(child))
  return ids
}

const parentOf = computed(() => {
  const map = new Map<string, string>()
  const walk = (list: FrontendQuizBookTreeNode[], parentId?: string) => {
    for (const node of list) {
      if (parentId) map.set(node.id, parentId)
      walk(node.children, node.id)
    }
  }
  walk(bookTree.value)
  return map
})

function checkState(id: string): 'on' | 'off' | 'mixed' {
  const node = findFrontendQuizBookNode(bookTree.value, id)
  if (!node) return 'off'
  const ids = subtreeIds(node)
  let on = 0
  for (const item of ids) if (selectedIds.value.has(item)) on += 1
  if (on === 0) return 'off'
  if (on === ids.length) return 'on'
  return 'mixed'
}

function syncAncestors(picked: Set<string>, id: string) {
  let parentId = parentOf.value.get(id)
  while (parentId) {
    const parent = findFrontendQuizBookNode(bookTree.value, parentId)
    if (!parent) break
    const desc = subtreeIds(parent).filter((item) => item !== parent.id)
    if (desc.length && desc.every((item) => picked.has(item))) picked.add(parent.id)
    parentId = parentOf.value.get(parentId)
  }
}

function toggleSelect(id: string) {
  const node = findFrontendQuizBookNode(bookTree.value, id)
  if (!node) return
  const next = new Set(selectedIds.value)
  const ids = subtreeIds(node)
  if (checkState(id) === 'on') {
    for (const item of ids) next.delete(item)
  } else {
    for (const item of ids) next.add(item)
  }
  syncAncestors(next, id)
  selectedIds.value = next
}

function selectAll() {
  selectedIds.value = new Set(collectTreeIds(bookTree.value))
}

function clearSelected() {
  selectedIds.value = new Set()
}

function bindCheck(el: unknown, id: string) {
  if (el instanceof HTMLInputElement) el.indeterminate = checkState(id) === 'mixed'
}

const selectedRecords = computed(() => {
  const seen = new Set<string>()
  const out: StoredFrontendQuizRecord[] = []
  const walk = (nodes: FrontendQuizBookTreeNode[]) => {
    for (const node of nodes) {
      if (selectedIds.value.has(node.id)) {
        for (const row of node.ownRecords) {
          if (seen.has(row.fingerprint)) continue
          seen.add(row.fingerprint)
          out.push(row)
        }
      }
      walk(node.children)
    }
  }
  walk(bookTree.value)
  return out
})

watch(bookTree, (nodes) => {
  const ids = new Set(collectTreeIds(nodes))
  const next = { ...expanded.value }
  for (const id of Object.keys(next)) {
    if (!ids.has(id)) delete next[id]
  }
  expanded.value = { ...defaultExpandedQuizBookIds(nodes), ...next }
  const kept = new Set([...selectedIds.value].filter((id) => ids.has(id)))
  if (kept.size !== selectedIds.value.size) selectedIds.value = kept
})

watch(tab, () => {
  selectedIds.value = new Set()
})

async function loadCatalog() {
  try {
    catalog.value = await loadFrontendLearningTree()
  } catch {
    catalog.value = []
  } finally {
    loading.value = false
  }
}

watch(wenguAuthTick, () => {
  clearFrontendLearningCache()
  void loadCatalog()
})

onMounted(() => {
  void loadCatalog()
})

async function removeSelected() {
  const rows = selectedRecords.value
  if (!rows.length) {
    ElMessage.warning('请先勾选要删除的分类')
    return
  }
  const label = tab.value === 'wrong' ? '错题' : '收藏'
  try {
    await ElMessageBox.confirm(
      `确定删除已勾选分类中的 ${rows.length} 道${label}？只移除题目整理里的记录，讲义不会删除。`,
      `删除${label}`,
      { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' },
    )
  } catch {
    return
  }
  const fps = rows.map((row) => row.fingerprint)
  if (tab.value === 'wrong') removeFrontendQuizWrongs(fps)
  else removeFrontendQuizFavorites(fps)
  const kept = new Set([
    ...listFrontendQuizWrongRecords().map((row) => row.fingerprint),
    ...listFrontendQuizFavoriteRecords().map((row) => row.fingerprint),
  ])
  removeFrontendQuizNotes(fps.filter((fp) => !kept.has(fp)))
  selectedIds.value = new Set()
  ElMessage.success(`已删除 ${rows.length} 道${label}`)
}

async function downloadDocx() {
  if (!bookTree.value.length) {
    ElMessage.warning('当前没有可下载的题目')
    return
  }
  exporting.value = true
  try {
    const label = tab.value === 'wrong' ? '错题' : '收藏'
    await exportQuizBookDocx(`前端学习-${label}`, bookTree.value)
    ElMessage.success('Word 已生成')
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '下载失败')
  } finally {
    exporting.value = false
  }
}
</script>

<template>
  <section class="cb-book">
    <div class="cb-book__tabs">
      <el-radio-group v-model="tab" size="small">
        <el-radio-button value="wrong">错题 {{ wrongs.length }}</el-radio-button>
        <el-radio-button value="favorite">收藏 {{ favs.length }}</el-radio-button>
      </el-radio-group>
      <el-button
        size="small"
        type="primary"
        plain
        :loading="exporting"
        :disabled="loading || !sourceRows.length"
        @click="downloadDocx"
      >
        下载 Word
      </el-button>
    </div>

    <div v-if="loading" class="computer-busy-panel">
      <FrontendBusyHint text="正在读取题目分类…" />
    </div>
    <p v-else-if="!sourceRows.length" class="cb-book__empty">
      暂无记录。在目录或讲义里点「AI测验」作答后会出现在这里。
    </p>
    <template v-else>
      <p class="cb-book__meta">点进分类后查看题目，并可进行测验（默认原题）。勾选分类可删除其中的{{ tab === 'wrong' ? '错题' : '收藏' }}。</p>
      <div class="cb-book__select-bar">
        <el-button size="small" plain :disabled="!treeRows.length" @click="selectAll">全选</el-button>
        <el-button size="small" plain :disabled="!selectedIds.size" @click="clearSelected">取消勾选</el-button>
        <el-button
          size="small"
          type="danger"
          plain
          :disabled="!selectedRecords.length"
          @click="removeSelected"
        >
          删除{{ selectedRecords.length ? `（${selectedRecords.length}）` : '' }}
        </el-button>
        <span v-if="selectedRecords.length" class="cb-book__picked">已勾选 {{ selectedRecords.length }} 题</span>
      </div>
      <ul v-if="treeRows.length" class="cb-book-tree" role="tree">
        <li v-for="row in treeRows" :key="row.id" class="cb-book-tree__row">
          <div
            class="cb-book-tree__main"
            :class="{ 'is-root': row.depth === 0, 'is-picked': checkState(row.id) !== 'off' }"
            :style="{ '--tree-depth': row.depth }"
          >
            <input
              class="cb-book-tree__check"
              type="checkbox"
              :checked="checkState(row.id) === 'on'"
              :aria-label="`选择${row.name}`"
              :ref="(el) => bindCheck(el, row.id)"
              @click.prevent="toggleSelect(row.id)"
            >
            <button
              v-if="row.expandable"
              type="button"
              class="cb-book-tree__caret"
              :class="{ 'is-open': expanded[row.id] }"
              :aria-label="expanded[row.id] ? '折叠' : '展开'"
              @click.stop="toggleExpand(row.id)"
            >
              <el-icon :size="12"><ArrowRight /></el-icon>
            </button>
            <span v-else class="cb-book-tree__caret is-ghost" aria-hidden="true">
              <el-icon :size="12"><ArrowRight /></el-icon>
            </span>
            <button type="button" class="cb-book-tree__name" @click="openNode(row.id)">
              <el-icon :size="16">
                <FolderOpened v-if="row.kind === 'branch' && expanded[row.id]" />
                <Folder v-else-if="row.kind === 'branch'" />
                <Document v-else />
              </el-icon>
              <span>{{ row.name }}</span>
              <span class="cb-book-tree__count">{{ row.totalCount }}</span>
            </button>
            <el-dropdown
              v-if="canManageRow(row)"
              trigger="click"
              teleported
              @command="(cmd) => onRowCommand(cmd, row)"
            >
              <button type="button" class="cb-book-tree__more" aria-label="分类操作" @click.stop>
                <el-icon :size="16"><MoreFilled /></el-icon>
              </button>
              <template #dropdown>
                <el-dropdown-menu>
                  <el-dropdown-item command="edit">编辑</el-dropdown-item>
                  <el-dropdown-item v-if="row.kind === 'branch'" command="add-child">新建小类</el-dropdown-item>
                </el-dropdown-menu>
              </template>
            </el-dropdown>
          </div>
        </li>
      </ul>
    </template>
  </section>
</template>

<style scoped>
.cb-book {
  flex: 1 1 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: auto;
  gap: 10px;
  padding-bottom: 8px;
}

.cb-book__tabs {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.computer-busy-panel {
  flex: 1 1 0;
  min-height: 160px;
  display: flex;
  align-items: center;
  justify-content: center;
}

.cb-book__empty,
.cb-book__meta {
  margin: 8px 0 0;
  font-size: 13px;
  color: var(--app-text-muted);
}

.cb-book__meta {
  margin: 0;
}

.cb-book__select-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.cb-book__picked {
  font-size: 12px;
  color: var(--app-text-muted);
}

.cb-book-tree {
  margin: 0;
  padding: 4px 0;
  list-style: none;
  border: 1px solid var(--app-border-soft);
  border-radius: 12px;
  background: #fff;
}

.cb-book-tree__main {
  display: flex;
  align-items: center;
  gap: 2px;
  min-height: 36px;
  padding: 2px 8px 2px calc(6px + var(--tree-depth, 0) * 16px);
}

.cb-book-tree__main.is-root {
  background: color-mix(in srgb, var(--app-primary-soft) 28%, #fff);
}

.cb-book-tree__main.is-picked {
  background: color-mix(in srgb, var(--app-primary-soft) 62%, #fff);
}

.cb-book-tree__check {
  flex: 0 0 auto;
  width: 16px;
  height: 16px;
  margin: 0 4px 0 0;
  accent-color: var(--app-primary, #409eff);
  cursor: pointer;
}

.cb-book-tree__caret {
  appearance: none;
  flex: 0 0 22px;
  width: 22px;
  height: 22px;
  margin: 0;
  padding: 0;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: #94a3b8;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: transform 0.15s ease;
}

.cb-book-tree__caret.is-open {
  transform: rotate(90deg);
  color: var(--app-primary);
}

.cb-book-tree__caret.is-ghost {
  opacity: 0.28;
  cursor: default;
}

.cb-book-tree__more {
  appearance: none;
  flex: 0 0 auto;
  width: 32px;
  height: 32px;
  margin: 0;
  padding: 0;
  border: none;
  border-radius: 8px;
  background: rgb(15 23 42 / 4%);
  color: var(--app-text-muted);
  display: grid;
  place-items: center;
  cursor: pointer;
}

.cb-book-tree__main :deep(.el-dropdown) {
  flex: 0 0 auto;
}

.cb-book-tree__name {
  appearance: none;
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin: 0;
  padding: 6px 4px;
  border: none;
  background: transparent;
  color: inherit;
  font: inherit;
  font-weight: 650;
  text-align: left;
  cursor: pointer;
  white-space: normal;
}

.cb-book-tree__name > span:not(.cb-book-tree__count) {
  flex: 1 1 auto;
  min-width: 0;
  overflow-wrap: anywhere;
  word-break: break-word;
}

.cb-book-tree__count {
  margin-left: auto;
  flex-shrink: 0;
  font-size: 12px;
  font-weight: 700;
  color: var(--app-primary);
}
</style>
