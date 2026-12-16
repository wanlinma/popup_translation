<script lang="ts" setup>
import { MailOutline } from '@vicons/ionicons5';
import { useMessage } from 'naive-ui';
import { browser } from 'wxt/browser';

const message = useMessage();

const email = '1163273024@qq.com';
const version = browser.runtime.getManifest().version;

async function copyEmail() {
  try {
    await navigator.clipboard.writeText(email);
  } catch {
    const textarea = document.createElement('textarea');
    textarea.value = email;
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    document.execCommand('copy');
    textarea.remove();
  }
  message.success('邮箱已复制');
}

</script>

<template>
  <div class="view-page">
    <div class="view-card">
      <h3 class="help-card-title">快速开始</h3>
      <p class="help-tip">
        本扩展不内置任何模型和服务器，翻译全部由<strong>你自己配置的模型服务</strong>完成，API Key 只保存在本机浏览器中。
      </p>

      <div class="help-notice">
        <p class="help-notice-title">三步开始使用</p>
        <ol>
          <li>
            准备一个模型服务：
            本地 <strong>Ollama</strong>（Base URL 填 <code>http://localhost:11434</code>，模型名如 <code>qwen2.5:7b</code>），
            或任意 <strong>OpenAI 兼容接口</strong>（Base URL + API Key，如 <code>https://api.deepseek.com/v1</code>）。
          </li>
          <li>
            到左侧「<strong>模型提供商</strong>」页添加并保存，然后点「测试连接」确认可用。
            首次保存时浏览器会弹出一次「读取和更改您在此站点上的数据」的授权提示，请点「允许」，否则扩展无法请求该模型地址。
          </li>
          <li>
            在任意网页上使用：选中文字后点【弹】图标翻译；或在弹框里开启「自动翻译」（该网站以后自动翻译）、
            点「翻译此页【仅一次】」只翻译当前这一次；也可以在弹框里直接粘贴文本翻译。
          </li>
        </ol>
      </div>

      <div class="help-notice">
        <p class="help-notice-title">数据说明</p>
        <ul>
          <li>待翻译的网页文本会发送到你在设置里填写的模型服务地址，扩展本身不经过任何中转服务器。</li>
          <li>译文缓存、域名提示词、模型配置（含 API Key）仅保存在本机浏览器（IndexedDB），可在「翻译缓存」页自行删除。</li>
        </ul>
      </div>
    </div>

    <div class="view-card">
      <h3 class="help-card-title">功能问题 / 建议反馈</h3>
      <p class="help-tip">使用中遇到问题，欢迎发送邮件：</p>

      <div class="help-mail-row">
        <n-icon :component="MailOutline" :size="20" class="help-mail-icon" />
        <span class="help-mail-address">{{ email }}</span>
        <n-button size="small" @click="copyEmail">复制邮箱</n-button>
      </div>

      <div class="help-notice">
        <p class="help-notice-title">为便于定位问题，反馈时请附上：</p>
        <ul>
          <li>浏览器及版本（如 Chrome 131）</li>
          <li>插件版本 v{{ version }}</li>
          <li>问题描述（有截图更佳）</li>
        </ul>
      </div>
    </div>
  </div>
</template>

<style scoped>
.view-page {
  padding: 24px 32px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 16px;
}

.view-page-title {
  margin: 0 0 20px;
  font-size: 20px;
  font-weight: 600;
  color: #1f2329;
}

.view-card {
  width: 80%;
  max-width: 800px;
  padding: 28px 32px;
  background-color: #fff;
  border: 1px solid #ebedf0;
  border-radius: 8px;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.03);
}

.view-placeholder {
  margin: 0;
  font-size: 14px;
  color: #8a9099;
}

.help-card-title {
  margin: 0 0 8px;
  font-size: 17px;
  font-weight: 600;
  color: #1f2329;
}

.help-tip {
  margin: 0;
  font-size: 14px;
  color: #3a3f45;
}

.help-mail-row {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 14px;
}

.help-mail-icon {
  color: #2080f0;
}

.help-mail-address {
  font-size: 14px;
  font-weight: 600;
  color: #1f2329;
  margin-right: 4px;
}

.help-notice {
  margin-top: 20px;
  padding: 18px 22px;
  background-color: #f7f8f9;
  border-radius: 6px;
}

.help-notice-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: #1f2329;
}

.help-notice ul {
  margin: 6px 0 0;
  padding-left: 20px;
}

.help-notice ol {
  margin: 6px 0 0;
  padding-left: 22px;
}

.help-notice ol li {
  line-height: 1.9;
  margin-bottom: 4px;
}

.help-notice code {
  padding: 1px 5px;
  font-size: 13px;
  color: #1f2329;
  background-color: #eef1f4;
  border-radius: 4px;
}

.help-notice li {
  font-size: 14px;
  line-height: 2;
  color: #3a3f45;
}
</style>
