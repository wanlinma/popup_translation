<script lang="ts">
export interface ModelProviderFormValue {
  name: string;
  apiType: string;
  baseUrl: string;
  modelName: string;
  apiKey?: string;
  thinking: boolean;
}
</script>

<script lang="ts" setup>
import { computed, reactive, ref, watch } from 'vue';
import { useMessage } from 'naive-ui';
import type { ModelProviderConfig } from './ModelProviderCard.vue';
import { testModelProviderConnection } from '@/utils/modelProviderConnection';
import { requestHostPermission, HOST_PERMISSION_HINT } from '@/utils/permissions';

const props = defineProps<{
  show: boolean;
  /** 传入时为编辑模式，否则为添加模式 */
  editing?: ModelProviderConfig | null;
}>();

const emit = defineEmits<{
  (e: 'update:show', value: boolean): void;
  (e: 'save', value: ModelProviderFormValue): void;
}>();

const message = useMessage();

const apiTypeOptions = [
  { label: 'Ollama', value: 'Ollama' },
  { label: 'OpenAI 兼容', value: 'OpenAI 兼容' },
];

const form = reactive({
  name: '',
  apiType: 'Ollama',
  baseUrl: '',
  modelName: '',
  apiKey: '',
  thinking: true,
});

interface ModelProviderTestResult {
  ok: boolean;
  text: string;
  output?: string;
  thinking?: string;
}

const testing = ref(false);
const testResult = ref<ModelProviderTestResult | null>(null);

const baseUrlPlaceholder = computed(() =>
    form.apiType === 'Ollama' ? 'http://localhost:11434' : 'https://api.deepseek.com/v1'
);

function resetForm() {
  const editing = props.editing;
  if (editing) {
    form.name = editing.name;
    form.apiType = editing.apiType || 'Ollama';
    form.baseUrl = editing.baseUrl;
    form.modelName = editing.modelName;
    form.apiKey = editing.apiKey ?? '';
    form.thinking = editing.thinking ?? true;
  } else {
    form.name = '';
    form.apiType = 'Ollama';
    form.baseUrl = '';
    form.modelName = '';
    form.apiKey = '';
    form.thinking = true;
  }
  testing.value = false;
  testResult.value = null;
}

watch(
    () => props.show,
    (show) => {
      if (show) resetForm();
    },
    { immediate: true }
);

function handleApiTypeChange(type: string) {
  form.apiType = type;
  if (type === 'Ollama') form.apiKey = '';
}

async function handleTest() {
  testResult.value = null;
  if (!form.baseUrl.trim()) {
    testResult.value = { ok: false, text: '连接失败：请先填写 Base URL' };
    return;
  }
  if (!form.modelName.trim()) {
    testResult.value = { ok: false, text: '连接失败：请先填写模型名' };
    return;
  }
  testing.value = true;
  try {
    // 首次访问该模型地址时申请主机权限（浏览器会弹出一次授权确认）
    const granted = await requestHostPermission(form.baseUrl.trim());
    if (!granted) {
      testResult.value = { ok: false, text: `连接失败：${HOST_PERMISSION_HINT}` };
      return;
    }
    testResult.value = await testModelProviderConnection({
      apiType: form.apiType,
      baseUrl: form.baseUrl.trim(),
      modelName: form.modelName.trim(),
      apiKey: form.apiKey.trim() || undefined,
      thinking: form.thinking,
    });
  } finally {
    testing.value = false;
  }
}

function handleSave() {
  if (!form.name.trim()) {
    message.warning('请输入名称');
    return;
  }
  if (!form.baseUrl.trim()) {
    message.warning('请输入 Base URL');
    return;
  }
  if (!form.modelName.trim()) {
    message.warning('请输入模型名');
    return;
  }
  emit('save', {
    name: form.name.trim(),
    apiType: form.apiType,
    baseUrl: form.baseUrl.trim(),
    modelName: form.modelName.trim(),
    apiKey: form.apiType === 'OpenAI 兼容' ? form.apiKey.trim() || undefined : undefined,
    thinking: form.thinking,
  });
  emit('update:show', false);
}
</script>

<template>
  <n-modal
      :show="show"
      preset="card"
      closable
      :mask-closable="false"
      :title="editing ? '编辑模型提供商' : '添加模型提供商'"
      :bordered="false"
      :segmented="{ content: true, footer: true }"
      :style="{ width: '600px' }"
      @update:show="emit('update:show', $event)"
  >
    <div class="model-form">
      <div class="model-form-item">
        <label class="model-form-label"><span class="model-form-required">*</span>名称</label>
        <div class="model-form-control">
          <n-input v-model:value="form.name" placeholder="例如：deepseek"/>
        </div>
      </div>

      <div class="model-form-item">
        <label class="model-form-label">API 类型</label>
        <div class="model-form-control">
          <n-select
              :value="form.apiType"
              :options="apiTypeOptions"
              @update:value="handleApiTypeChange"
          />
        </div>
      </div>

      <div class="model-form-item">
        <label class="model-form-label"><span class="model-form-required">*</span>Base URL</label>
        <div class="model-form-control">
          <n-input v-model:value="form.baseUrl" :placeholder="baseUrlPlaceholder"/>
        </div>
      </div>

      <div v-if="form.apiType === 'OpenAI 兼容'" class="model-form-item">
        <label class="model-form-label">API Key</label>
        <div class="model-form-control">
          <n-input
              v-model:value="form.apiKey"
              type="password"
              show-password-on="click"
              placeholder="请输入 API Key"
          />
        </div>
      </div>

      <div class="model-form-item">
        <label class="model-form-label"><span class="model-form-required">*</span>模型名</label>
        <div class="model-form-control">
          <n-input v-model:value="form.modelName" placeholder="例如：qwen2.5:7b"/>
        </div>
      </div>

      <div class="model-form-item">
        <label class="model-form-label">思考模式</label>
        <div class="model-form-control model-form-thinking">
          <n-switch v-model:value="form.thinking"/>
          <span class="model-form-thinking-text">{{ form.thinking ? '开' : '关' }}</span>
        </div>
      </div>

      <div class="model-form-test">
        <n-button :loading="testing" @click="handleTest">测试连接</n-button>
        <span
            v-if="testResult"
            class="model-form-test-result"
            :class="{ 'model-form-test-result--fail': !testResult.ok }"
        >{{ testResult.ok ? '✓' : '✗' }} {{ testResult.text }}</span>
      </div>

      <div v-if="testResult?.ok" class="model-form-test-detail">
        <div class="model-form-test-section">
          <div class="model-form-test-section-title">输出内容</div>
          <div class="model-form-test-section-body">{{ testResult.output || '（空）' }}</div>
        </div>
        <div class="model-form-test-section">
          <div class="model-form-test-section-title">思考过程（thinking）</div>
          <div class="model-form-test-section-body">{{ testResult.thinking || '（无）' }}</div>
        </div>
      </div>
    </div>

    <template #footer>
      <div class="model-dialog-footer">
        <n-button @click="emit('update:show', false)">取消</n-button>
        <n-button type="primary" @click="handleSave">保存</n-button>
      </div>
    </template>
  </n-modal>
</template>

<style scoped>
.model-form {
  --form-label-width: 90px;
  --form-label-gap: 12px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.model-form-item {
  display: flex;
  align-items: center;
}

.model-form-label {
  width: var(--form-label-width);
  flex-shrink: 0;
  padding-right: var(--form-label-gap);
  text-align: right;
  font-size: 14px;
  color: #3a3f45;
}

.model-form-required {
  margin-right: 3px;
  color: #d03050;
}

.model-form-control {
  flex: 1;
  min-width: 0;
}

.model-form-thinking {
  display: flex;
  align-items: center;
  gap: 10px;
}

.model-form-thinking-text {
  font-size: 14px;
  color: #1f2329;
}

.model-form-test {
  display: flex;
  align-items: center;
  gap: 14px;
  padding-left: calc(var(--form-label-width) + var(--form-label-gap));
}

.model-form-test-result {
  font-size: 13px;
  color: #18a058;
}

.model-form-test-result--fail {
  color: #d03050;
}

.model-form-test-detail {
  margin-left: calc(var(--form-label-width) + var(--form-label-gap));
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.model-form-test-section {
  padding: 10px 12px;
  background-color: #f7f8f9;
  border-radius: 6px;
}

.model-form-test-section-title {
  margin-bottom: 6px;
  font-size: 12px;
  color: #8a9099;
}

.model-form-test-section-body {
  max-height: 160px;
  overflow-y: auto;
  font-size: 13px;
  line-height: 1.6;
  color: #1f2329;
  white-space: pre-wrap;
  word-break: break-word;
}

.model-dialog-footer {
  display: flex;
  justify-content: flex-end;
  gap: 12px;
}
</style>
