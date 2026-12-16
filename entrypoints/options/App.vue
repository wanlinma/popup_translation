<script lang="ts" setup>
import {computed, ref} from 'vue';
import ModelProviderView from './views/ModelProviderView.vue';
import TranslationCacheView from './views/TranslationCacheView.vue';
import HelpView from './views/HelpView.vue';

const themeOverrides = {
  common: {
    primaryColor: '#2080f0',
    primaryColorHover: '#4098fc',
    primaryColorPressed: '#1060c9',
    primaryColorSuppl: '#4098fc',
  },
}

const menus = [
  {key: 'model', label: '模型提供商', icon: '⚡', component: ModelProviderView},
  {key: 'cache', label: '翻译缓存', icon: '📋', component: TranslationCacheView},
  {key: 'help', label: '帮助', icon: '❓', component: HelpView},
];

const activeKey = ref(menus[0]!.key);
const activeView = computed(() => menus.find((menu) => menu.key === activeKey.value)!.component);

</script>

<template>
  <n-config-provider :theme-overrides="themeOverrides" abstract>
    <n-dialog-provider>
    <n-message-provider>
      <div class="option-container">

        <!-- ------ header--------- -->
        <div class="option-container-header">
          <img alt="logo" src="@/assets/img/pop.jpg" style="width: 30px;height: 30px; border-radius: 10px">
          <span>弹框翻译·设置</span>
        </div>

        <!-- content -->
        <div class="option-container-content">
          <!-- 左侧菜单 -->
          <nav class="option-menu">
            <div
                v-for="menu in menus"
                :key="menu.key"
                :class="{ 'option-menu-item--active': menu.key === activeKey }"
                class="option-menu-item"
                @click="activeKey = menu.key"
            >
              <span class="option-menu-item-icon">{{ menu.icon }}</span>
              <span>{{ menu.label }}</span>
            </div>
          </nav>

          <!-- 右侧视图 -->
          <main class="option-view">
            <component :is="activeView"/>
          </main>
        </div>
      </div>
    </n-message-provider>
    </n-dialog-provider>
  </n-config-provider>
</template>

<style scoped>

.option-container {
  width: 100%;
  height: 100%;
  --header-height: 50px;
}

/* ------ header---------*/
.option-container-header {
  width: 100%;
  height: var(--header-height);
  display: flex;
  align-items: center;
  gap: 10px;
  border-bottom: 1px solid #e4e4e4;
}

.option-container-header img {
  margin-left: 10px;
}

.option-container-header span {
  font-size: 1rem;
  font-weight: bold;
}

/* -------- option-container-content -------*/
.option-container-content {
  width: 100%;
  height: calc(100% - var(--header-height));
  --option-container-content-menu-width: 240px;
  display: flex;
}

/* -------- 左侧菜单 ------- */
.option-menu {
  width: var(--option-container-content-menu-width);
  height: 100%;
  flex-shrink: 0;
  padding: 12px 0;
  border-right: 1px solid #ebedf0;
  background-color: #fff;
}

.option-menu-item {
  position: relative;
  display: flex;
  align-items: center;
  gap: 10px;
  height: 44px;
  padding: 0 16px;
  font-size: 14px;
  color: #3a3f45;
  cursor: pointer;
  user-select: none;
  transition: background-color 0.15s, color 0.15s;
}

.option-menu-item:hover {
  background-color: #f5f7fa;
}

.option-menu-item-icon {
  width: 18px;
  font-size: 16px;
  line-height: 1;
  text-align: center;
}

.option-menu-item--active {
  background-color: #e8f1fd;
  color: #2080f0;
  font-weight: 500;
}

.option-menu-item--active::before {
  content: '';
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  width: 3px;
  background-color: #2080f0;
}

/* -------- 右侧视图 ------- */
.option-view {
  width: calc(100% - var(--option-container-content-menu-width));
  height: 100%;
  background-color: #f7f8f9;
}
</style>
