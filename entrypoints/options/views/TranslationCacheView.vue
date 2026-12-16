<script lang="ts" setup>
import { computed, onMounted, ref, watch } from 'vue';
import { useDialog, useMessage } from 'naive-ui';
import {
  countTranslationCacheEntries,
  deleteTranslationCacheDomains,
  listTranslationCacheDomains,
  listTranslationCacheEntries,
  updateTranslationDomainPrompt,
  type TranslationCacheRecord,
  type TranslationDomainSummary,
} from '@/utils/db';
import { seedMockTranslationCache } from '@/utils/mockData';

// 测试用假数据开关：需要灌入假数据时保持 true，正式发布前改为 false
const SEED_MOCK_DATA = false;

const PAGE_SIZE = 50;

const message = useMessage();
const dialog = useDialog();

const domains = ref<TranslationDomainSummary[]>([]);
const activeDomainName = ref<string | null>(null);
const keyword = ref('');
const selectedDomains = ref<Set<string>>(new Set());

const promptInput = ref('');
const entries = ref<TranslationCacheRecord[]>([]);
const page = ref(1);

const loadingDomains = ref(true);
const loadingEntries = ref(false);

const filteredDomains = computed(() => {
  const kw = keyword.value.trim().toLowerCase();
  if (!kw) return domains.value;
  return domains.value.filter((domain) => domain.domain.toLowerCase().includes(kw));
});

const activeDomain = computed(() =>
    domains.value.find((domain) => domain.domain === activeDomainName.value) ?? null
);

const selectedCount = computed(() => selectedDomains.value.size);

const allSelected = computed(() => {
  const visible = filteredDomains.value;
  return visible.length > 0 && visible.every((domain) => selectedDomains.value.has(domain.domain));
});

const totalPages = computed(() =>
    activeDomain.value ? Math.max(1, Math.ceil(activeDomain.value.count / PAGE_SIZE)) : 1
);

function toggleSelect(domain: string) {
  const next = new Set(selectedDomains.value);
  if (next.has(domain)) {
    next.delete(domain);
  } else {
    next.add(domain);
  }
  selectedDomains.value = next;
}

function toggleSelectAll() {
  const next = new Set(selectedDomains.value);
  if (allSelected.value) {
    filteredDomains.value.forEach((item) => next.delete(item.domain));
  } else {
    filteredDomains.value.forEach((item) => next.add(item.domain));
  }
  selectedDomains.value = next;
}

async function loadEntries() {
  const domain = activeDomain.value;
  if (!domain) {
    entries.value = [];
    return;
  }
  const requestDomain = domain.domain;
  const requestPage = page.value;
  loadingEntries.value = true;
  entries.value = [];
  try {
    const [list, count] = await Promise.all([
      listTranslationCacheEntries(requestDomain, {
        offset: (requestPage - 1) * PAGE_SIZE,
        limit: PAGE_SIZE,
      }),
      countTranslationCacheEntries(requestDomain),
    ]);
    // 切换域名/页码后丢弃过期请求的结果
    if (activeDomainName.value !== requestDomain || page.value !== requestPage) return;
    entries.value = list;
    domain.count = count;
  } catch (error) {
    console.error('读取缓存明细失败', error);
    message.error('读取缓存明细失败');
  } finally {
    if (activeDomainName.value === requestDomain && page.value === requestPage) {
      loadingEntries.value = false;
    }
  }
}

async function loadDomains() {
  try {
    domains.value = await listTranslationCacheDomains();
    if (!domains.value.some((domain) => domain.domain === activeDomainName.value)) {
      activeDomainName.value = domains.value[0]?.domain ?? null;
    }
  } catch (error) {
    console.error('读取缓存域名失败', error);
    message.error('读取缓存数据失败');
  } finally {
    loadingDomains.value = false;
  }
}

onMounted(async () => {
  if (SEED_MOCK_DATA) {
    try {
      await seedMockTranslationCache();
    } catch (error) {
      console.error('写入测试数据失败', error);
    }
  }
  await loadDomains();
});

watch(activeDomainName, (domainName) => {
  const domain = domains.value.find((item) => item.domain === domainName);
  promptInput.value = domain?.prompt ?? '';
  if (page.value !== 1) {
    page.value = 1;
  } else {
    loadEntries();
  }
});

watch(page, () => {
  if (activeDomainName.value) loadEntries();
});

async function handleSavePrompt() {
  const domain = activeDomain.value;
  if (!domain) return;
  try {
    await updateTranslationDomainPrompt(domain.domain, promptInput.value);
    domain.prompt = promptInput.value;
    message.success('提示词已保存');
  } catch (error) {
    console.error('保存提示词失败', error);
    message.error('保存失败，请重试');
  }
}

function handleDelete() {
  if (selectedDomains.value.size === 0) return;
  const targets = [...selectedDomains.value];
  dialog.warning({
    title: '删除翻译缓存',
    content: `确定要删除选中的 ${targets.length} 个域名的全部缓存吗？`,
    positiveText: '删除',
    negativeText: '取消',
    positiveButtonProps: { type: 'error' },
    onPositiveClick: async () => {
      try {
        await deleteTranslationCacheDomains(targets);
        selectedDomains.value = new Set();
        await loadDomains();
        message.success(`已删除 ${targets.length} 个域名的缓存`);
      } catch (error) {
        console.error('删除缓存失败', error);
        message.error('删除失败，请重试');
      }
    },
  });
}
</script>

<template>
  <section class="cache-page">
    <!-- 左侧：域名列表 -->
    <aside class="cache-sidebar">
      <div class="cache-sidebar-actions">
        <n-button size="small" @click="toggleSelectAll">{{ allSelected ? '取消全选' : '全选' }}</n-button>
        <n-button size="small" type="error" :disabled="selectedCount === 0" @click="handleDelete">
          删除({{ selectedCount }})
        </n-button>
      </div>

      <div class="cache-sidebar-search">
        <n-input v-model:value="keyword" size="small" placeholder="搜索域名" clearable/>
      </div>

      <div class="cache-domain-list">
        <div
            v-for="domain in filteredDomains"
            :key="domain.domain"
            class="cache-domain-item"
            :class="{ 'cache-domain-item--active': domain.domain === activeDomainName }"
            @click="activeDomainName = domain.domain"
        >
          <span @click.stop>
            <n-checkbox
                size="small"
                :checked="selectedDomains.has(domain.domain)"
                @update:checked="toggleSelect(domain.domain)"
            />
          </span>
          <span class="cache-domain-name">{{ domain.domain }}</span>
          <span class="cache-domain-count">{{ domain.count }} 条</span>
        </div>

        <div v-if="!loadingDomains && filteredDomains.length === 0" class="cache-domain-empty">
          {{ domains.length === 0 ? '暂无缓存数据' : '暂无匹配的域名' }}
        </div>
      </div>
    </aside>

    <!-- 右侧：当前域名详情 -->
    <div class="cache-detail">
      <template v-if="activeDomain">
        <div class="cache-detail-header">
          <h2 class="cache-detail-title">{{ activeDomain.domain }}</h2>
          <span class="cache-detail-subtitle">共 {{ activeDomain.count }} 条缓存</span>
        </div>

        <!-- 提示词卡片 -->
        <div class="cache-card">
          <div class="cache-card-title">提示词（自动提取，可编辑）</div>
          <n-input
              type="textarea"
              :autosize="{ minRows: 3, maxRows: 8 }"
              v-model:value="promptInput"
              placeholder="输入该域名的翻译提示词"
          />
          <div class="cache-card-footer">
            <n-button size="small" type="primary" @click="handleSavePrompt">保存提示词</n-button>
          </div>
        </div>

        <!-- 缓存明细卡片 -->
        <div class="cache-card">
          <div class="cache-card-title">缓存明细（只读）</div>

          <div v-if="loadingEntries" class="cache-detail-empty">加载中……</div>

          <div v-else-if="entries.length === 0" class="cache-detail-empty">该域名暂无缓存明细</div>

          <template v-else>
            <table class="cache-table">
              <thead>
              <tr>
                <th>原文</th>
                <th>译文</th>
              </tr>
              </thead>
              <tbody>
              <tr v-for="entry in entries" :key="entry.original">
                <td>{{ entry.original }}</td>
                <td>{{ entry.translation }}</td>
              </tr>
              </tbody>
            </table>

            <div class="cache-pagination">
              <span class="cache-card-note">
                第 {{ page }} / {{ totalPages }} 页，每页 {{ PAGE_SIZE }} 条，共 {{ activeDomain.count }} 条
              </span>
              <n-pagination
                  v-if="activeDomain.count > PAGE_SIZE"
                  v-model:page="page"
                  :page-size="PAGE_SIZE"
                  :item-count="activeDomain.count"
                  :page-slot="7"
                  size="small"
              />
            </div>
          </template>
        </div>
      </template>

      <div v-else class="cache-detail-empty">
        {{ loadingDomains ? '加载中……' : '暂无缓存数据' }}
      </div>
    </div>
  </section>
</template>

<style scoped>
.cache-page {
  display: flex;
  height: 100%;
}

/* -------- 左侧域名列表 -------- */
.cache-sidebar {
  width: 280px;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  background-color: #fff;
  border-right: 1px solid #ebedf0;
}

.cache-sidebar-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 16px 12px 10px;
}

.cache-sidebar-search {
  padding: 0 12px 12px;
  border-bottom: 1px solid #f0f0f0;
}

.cache-domain-list {
  flex: 1;
  overflow-y: auto;
  padding: 8px 0;
}

.cache-domain-item {
  display: flex;
  align-items: center;
  gap: 10px;
  height: 42px;
  padding: 0 16px 0 14px;
  font-size: 14px;
  color: #3a3f45;
  cursor: pointer;
}

.cache-domain-item:hover {
  background-color: #f5f7fa;
}

.cache-domain-item--active {
  background-color: #e8f1fd;
  color: #2080f0;
  font-weight: 600;
}

.cache-domain-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cache-domain-count {
  flex-shrink: 0;
  font-size: 13px;
  color: #8a9099;
  font-weight: 400;
}

.cache-domain-empty {
  padding: 24px 0;
  text-align: center;
  font-size: 13px;
  color: #8a9099;
}

/* -------- 右侧详情 -------- */
.cache-detail {
  flex: 1;
  min-width: 0;
  height: 100%;
  overflow-y: auto;
  padding: 24px 32px;
  background-color: #f7f8f9;
}

.cache-detail-header {
  display: flex;
  align-items: baseline;
  gap: 12px;
  margin-bottom: 18px;
}

.cache-detail-title {
  margin: 0;
  font-size: 20px;
  font-weight: 600;
  color: #1f2329;
}

.cache-detail-subtitle {
  font-size: 13px;
  color: #8a9099;
}

.cache-card {
  margin-bottom: 20px;
  padding: 20px 24px;
  background-color: #fff;
  border: 1px solid #ebedf0;
  border-radius: 8px;
}

.cache-card-title {
  margin-bottom: 12px;
  font-size: 14px;
  font-weight: 600;
  color: #3a3f45;
}

.cache-card-footer {
  display: flex;
  justify-content: flex-end;
  margin-top: 12px;
}

/* 缓存明细表格 */
.cache-table {
  width: 100%;
  border-collapse: collapse;
  table-layout: fixed;
}

.cache-table th {
  padding: 10px 14px;
  text-align: left;
  font-size: 13px;
  font-weight: 500;
  color: #5c6370;
  background-color: #f7f8f9;
}

.cache-table td {
  padding: 12px 14px;
  font-size: 14px;
  color: #1f2329;
  border-bottom: 1px solid #f0f0f0;
  word-break: break-word;
}

.cache-table tbody tr:last-child td {
  border-bottom: none;
}

.cache-pagination {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: 12px;
}

.cache-card-note {
  font-size: 12px;
  color: #a0a6ae;
}

.cache-detail-empty {
  padding: 32px 0;
  text-align: center;
  font-size: 14px;
  color: #8a9099;
}
</style>
