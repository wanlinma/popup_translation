<script lang="ts">
export interface ModelProviderConfig {
  id: number;
  name: string;
  apiType: string;
  baseUrl: string;
  modelName: string;
  apiKey?: string;
  /** 为 null / undefined 时不显示「思考模式」字段 */
  thinking?: boolean | null;
  isDefault: boolean;
  /** 决定名称前状态点的颜色 */
  connected: boolean;
}
</script>

<script lang="ts" setup>
const props = defineProps<{
  config: ModelProviderConfig;
}>();

const emit = defineEmits<{
  (e: 'update:thinking', value: boolean): void;
  (e: 'set-default'): void;
  (e: 'edit'): void;
  (e: 'delete'): void;
}>();
</script>

<template>
  <div class="model-card">
    <!-- 卡片头部：名称 + 默认标记 + 操作 -->
    <div class="model-card-header">
      <div class="model-card-title">
        <span
            class="model-card-dot"
            :class="{ 'model-card-dot--off': false }"
        ></span>
        <span class="model-card-name">{{ config.name }}</span>
        <span v-if="config.isDefault" class="model-card-badge">默认</span>
      </div>

      <div class="model-card-actions">
        <button
            v-if="!config.isDefault"
            type="button"
            class="model-card-action"
            @click="emit('set-default')"
        >设为默认</button>
        <button
            type="button"
            class="model-card-action"
            @click="emit('edit')"
        >编辑</button>
        <button
            type="button"
            class="model-card-action model-card-action--danger"
            @click="emit('delete')"
        >删除</button>
      </div>
    </div>

    <!-- 配置信息：两列网格 -->
    <div class="model-card-fields">
      <div class="model-card-field">
        <span class="model-card-field-label">API 类型</span>
        <span class="model-card-field-value">{{ config.apiType }}</span>
      </div>
      <div class="model-card-field">
        <span class="model-card-field-label">Base URL</span>
        <span class="model-card-field-value">{{ config.baseUrl }}</span>
      </div>

      <div v-if="config.apiKey" class="model-card-field">
        <span class="model-card-field-label">API Key</span>
        <span class="model-card-field-value">{{ config.apiKey }}</span>
      </div>
      <div class="model-card-field">
        <span class="model-card-field-label">模型名</span>
        <span class="model-card-field-value">{{ config.modelName }}</span>
      </div>

      <div v-if="config.thinking != null" class="model-card-field">
        <span class="model-card-field-label">思考模式</span>
        <span class="model-card-thinking">
          <n-switch
              style="pointer-events: none"
              :value="config.thinking"
              @update:value="emit('update:thinking', $event)"
          />
          <span class="model-card-field-value">{{ config.thinking ? '开' : '关' }}</span>
        </span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.model-card {
  padding: 18px 24px;
  background-color: #fff;
  border: 1px solid #ebedf0;
  border-radius: 8px;
}

/* -------- 头部 -------- */
.model-card-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-bottom: 14px;
  border-bottom: 1px solid #f0f0f0;
}

.model-card-title {
  display: flex;
  align-items: center;
  gap: 8px;
}

.model-card-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background-color: #22c55e;
}

.model-card-dot--off {
  background-color: #b0b6bf;
}

.model-card-name {
  font-size: 15px;
  font-weight: 600;
  color: #1f2329;
}

.model-card-badge {
  padding: 0 8px;
  line-height: 20px;
  font-size: 12px;
  color: #2080f0;
  background-color: #e8f1fd;
  border-radius: 10px;
}

.model-card-actions {
  display: flex;
  align-items: center;
  gap: 14px;
}

.model-card-action {
  padding: 0;
  border: none;
  background: none;
  font-size: 13px;
  color: #2080f0;
  cursor: pointer;
}

.model-card-action:hover {
  opacity: 0.75;
}

.model-card-action--danger {
  color: #e5484d;
}

/* -------- 配置信息 -------- */
.model-card-fields {
  display: grid;
  grid-template-columns: 1fr 1fr;
  column-gap: 24px;
  row-gap: 14px;
  padding: 16px 0 0;
}

.model-card-field {
  display: flex;
  align-items: center;
  gap: 14px;
  font-size: 14px;
}

.model-card-field-label {
  width: 64px;
  flex-shrink: 0;
  font-size: 13px;
  color: #8a9099;
}

.model-card-field-value {
  color: #1f2329;
}

.model-card-thinking {
  display: inline-flex;
  align-items: center;
  gap: 10px;
}
</style>
