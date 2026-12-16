<script lang="ts" setup>
import { onMounted, ref } from 'vue';
import { useDialog, useMessage } from 'naive-ui';
import ModelProviderCard from '../components/ModelProviderCard.vue';
import type { ModelProviderConfig } from '../components/ModelProviderCard.vue';
import ModelProviderDialog from '../components/ModelProviderDialog.vue';
import type { ModelProviderFormValue } from '../components/ModelProviderDialog.vue';
import {
  addModelProvider,
  deleteModelProvider,
  listModelProviders,
  setDefaultModelProvider,
  updateModelProvider,
  type ModelProviderRecord,
} from '@/utils/db';
import { seedMockModelProviders } from '@/utils/mockData';
import { requestHostPermission } from '@/utils/permissions';

// 测试用假数据开关：需要灌入假数据时保持 true，正式发布前改为 false
const SEED_MOCK_DATA = false;

const message = useMessage();
const dialog = useDialog();

const dialogVisible = ref(false);
const editingItem = ref<ModelProviderConfig | null>(null);

const loading = ref(true);
const providers = ref<ModelProviderConfig[]>([]);

function toConfig(record: ModelProviderRecord): ModelProviderConfig {
  return {
    id: record.id,
    name: record.name,
    apiType: record.apiType,
    baseUrl: record.baseUrl,
    modelName: record.modelName,
    apiKey: record.apiKey,
    thinking: record.thinking,
    isDefault: record.isDefault,
    connected: false,
  };
}

async function reloadProviders() {

  try {
    const records = await listModelProviders();
    providers.value = records.map(toConfig);
  } catch (error) {
    console.error('读取模型提供商失败', error);
    message.error('读取模型提供商失败');
  } finally {
    loading.value = false;
  }
}

onMounted(async () => {
  if (SEED_MOCK_DATA) {
    try {
      await seedMockModelProviders();
    } catch (error) {
      console.error('灌入模型提供商假数据失败', error);
    }
  }
  await reloadProviders();
});

function handleAdd() {
  editingItem.value = null;
  dialogVisible.value = true;
}

function handleEdit(target: ModelProviderConfig) {
  editingItem.value = target;
  dialogVisible.value = true;
}

async function handleSave(value: ModelProviderFormValue) {
  // 申请访问该模型服务地址的权限（必须在用户点击保存的手势里发起，这是 host_permissions 按需申请的一次性弹窗）
  const granted = await requestHostPermission(value.baseUrl);
  if (!granted) {
    message.warning('未授权访问该模型服务地址，扩展将无法调用该模型；可稍后重新保存并允许访问');
  }
  try {
    if (editingItem.value) {
      const updated = await updateModelProvider(editingItem.value.id, value);
      if (updated) {
        Object.assign(editingItem.value, {
          name: updated.name,
          apiType: updated.apiType,
          baseUrl: updated.baseUrl,
          modelName: updated.modelName,
          apiKey: updated.apiKey,
          thinking: updated.thinking,
        });
      }
      message.success('已保存');
      return;
    }
    const record = await addModelProvider(value);
    providers.value.push(toConfig(record));
    message.success('已添加');
  } catch (error) {
    console.error('保存模型提供商失败', error);
    message.error('保存失败，请重试');
  }
}

async function handleSetDefault(target: ModelProviderConfig) {
  try {
    await setDefaultModelProvider(target.id);
    providers.value.forEach((item) => {
      item.isDefault = item.id === target.id;
    });
  } catch (error) {
    console.error('设置默认模型提供商失败', error);
    message.error('设置默认失败，请重试');
  }
}

function handleDelete(target: ModelProviderConfig) {
  dialog.warning({
    title: '删除模型提供商',
    content: `确定要删除模型提供商「${target.name}」吗？`,
    positiveText: '删除',
    negativeText: '取消',
    positiveButtonProps: { type: 'error' },
    onPositiveClick: async () => {
      try {
        await deleteModelProvider(target.id);
        await reloadProviders();
        message.success(`已删除 ${target.name}`);
      } catch (error) {
        console.error('删除模型提供商失败', error);
        message.error('删除失败，请重试');
      }
    },
  });
}</script>

<template>
  <section class="view-page">
    <div class="model-page-header">
      <h2 class="model-page-title">模型提供商</h2>
      <n-button type="primary" @click="handleAdd">+ 添加模型提供商</n-button>
    </div>

    <div v-if="!loading && providers.length === 0" class="model-empty">
      暂无模型提供商，点击右上角「+ 添加模型提供商」创建
    </div>

    <div v-else class="model-card-list">
      <ModelProviderCard
          v-for="item in providers"
          :key="item.id"
          :config="item"
          @update:thinking="item.thinking = $event"
          @set-default="handleSetDefault(item)"
          @edit="handleEdit(item)"
          @delete="handleDelete(item)"
      />
    </div>

    <ModelProviderDialog
        v-model:show="dialogVisible"
        :editing="editingItem"
        @save="handleSave"
    />
  </section>
</template>

<style scoped>
.view-page {
  height: 100%;
  padding: 24px 32px;
  overflow-y: auto;
}

.model-page-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 18px;
}

.model-page-title {
  margin: 0;
  font-size: 20px;
  font-weight: 600;
  color: #1f2329;
}

.model-card-list {
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.model-empty {
  padding: 48px 0;
  text-align: center;
  font-size: 14px;
  color: #8a9099;
  background-color: #fff;
  border: 1px dashed #dcdfe6;
  border-radius: 8px;
}
</style>
