import {defineConfig} from 'wxt';

// See https://wxt.dev/api/reference/wxt/interfaces/inlineconfig.html
export default defineConfig({
    modules: ['@wxt-dev/module-vue'],
    manifest: {
        manifest_version: 3,
        name: "弹框翻译",
        // 商店要求的中文简介（上限 132 字符），会作为 manifest description
        description: "用你自己的大模型（Ollama / OpenAI 兼容接口）做划词翻译、整页自动翻译和粘贴翻译，译文按域名缓存，不经第三方服务器中转。",
        version: "1.0.0",
        permissions: ["storage", "activeTab", "scripting"],
        // 模型服务地址由用户自行填写，安装时不申请全站访问权限，改为在设置页保存提供商时按域名申请
        optional_host_permissions: ["http://*/*", "https://*/*"],
        action: {
            default_icon: {
                16: "icon/16.png",
                32: "icon/32.png",
                48: "icon/48.png",
                96: "icon/96.png",
                128: "icon/128.png",
            },
        },
    }
});
