import { browser } from 'wxt/browser';

/**
 * 模型地址 → Chrome 主机匹配模式。
 * 注意：匹配模式里不能写端口，省略端口即代表该主机的所有端口。
 */
export function toHostPattern(baseUrl: string): string | null {
  try {
    const url = new URL(baseUrl);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (!url.hostname) return null;
    return `${url.protocol}//${url.hostname}/*`;
  } catch {
    return null;
  }
}

/** 是否已获授权访问该模型服务所在主机 */
export async function hasHostPermission(baseUrl: string): Promise<boolean> {
  const pattern = toHostPattern(baseUrl);
  if (!pattern) return false;
  try {
    return await browser.permissions.contains({ origins: [pattern] });
  } catch {
    return false;
  }
}

/**
 * 申请访问模型服务所在主机的权限（host_permissions 已改为 optional_host_permissions，
 * 必须在用户手势（按钮点击）中调用）。返回是否已获授权。
 */
export async function requestHostPermission(baseUrl: string): Promise<boolean> {
  const pattern = toHostPattern(baseUrl);
  if (!pattern) return false;
  try {
    // 直接 request：已授权时 Chrome 立即返回 true（不弹窗），
    // 也避免先 await contains() 导致用户手势失效。
    if (await browser.permissions.request({ origins: [pattern] })) return true;
    return await browser.permissions.contains({ origins: [pattern] });
  } catch (err) {
    console.warn('[弹框翻译] 申请模型地址访问权限失败：', err);
    return false;
  }
}

/** 未获授权时的统一提示文案 */
export const HOST_PERMISSION_HINT =
    '未授权访问该模型服务地址：请到扩展设置页重新保存模型提供商并允许访问';
