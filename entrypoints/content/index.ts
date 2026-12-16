import { createApp, type App as VueApp } from 'vue';
import App from './App.vue';

export default defineContentScript({
  matches: ['<all_urls>'],
  // 组件的 <style> 会被收集并注入到 Shadow Root 中，不污染宿主页面
  cssInjectionMode: 'ui',

  async main(ctx) {
    const ui = await createShadowRootUi<VueApp>(ctx, {
      name: 'selection-translate', // 自定义元素名，必须包含连字符
      position: 'inline',
      anchor: 'body',
      append: 'last',
      isolateEvents: true,
      onMount(container, _shadow, shadowHost) {
        const app = createApp(App, { shadowHost });
        app.mount(container);
        return app;
      },
      onRemove(app) {
        app?.unmount();
      },
    });

    ui.mount();
  },
});
