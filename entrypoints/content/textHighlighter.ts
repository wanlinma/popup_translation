/**
 * 页面文本识别高亮（移植自 docs/shibie/content.js）
 *
 * 职责：扫描页面可见文本，按「块级容器成句」分组并用荧光笔背景标识；
 *       每个句子组有稳定的 groupId（data-pt-group="gN"），翻译结果通过 groupId 与标识文本一一对应；
 *       鼠标悬停整句联动加深，并通过 onHoverChange 通知 Vue 层展示翻译框；
 *       识别开启后用 MutationObserver 持续追踪动态内容（展开菜单、SPA 新页面等）。
 */

const HL_CLASS = 'pt-hl';
const ACTIVE_CLASS = 'pt-hl-active';
const GROUP_ATTR = 'data-pt-group';
const STYLE_ID = 'pt-text-hl-style';

/** 动态变化的节流合并间隔（ms） */
const PROCESS_DELAY = 100;

/** 配色：荧光笔黄绿 */
const THEME = {
  base: 'rgba(232, 255, 120, 0.72)',
  hover: 'rgba(214, 245, 45, 0.95)',
  ring: 'rgba(160, 190, 0, 0.55)',
};

/** 整个子树跳过：不需要识别的内容或插入标记会破坏其行为 */
const SKIP_TAGS = new Set([
  'SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'TEXTAREA', 'INPUT',
  'SELECT', 'OPTION', 'OPTGROUP', 'IFRAME', 'FRAME', 'OBJECT', 'EMBED',
  'VIDEO', 'AUDIO', 'CANVAS', 'SVG', 'MATH',
  'PRE',
  'BR', 'HR',
]);

/** 代码类标签：默认跟随句子一起识别；仅当 computed display 不是行内盒子（如代码块）时跳过 */
const CODE_LIKE_TAGS = new Set(['CODE', 'KBD', 'SAMP']);

/** 行内盒子的 display 值：这些元素内的文本与周围文本属于同一句话（不打断分组） */
const INLINE_DISPLAYS = new Set([
  'inline', 'inline-block', 'inline-flex', 'inline-grid', 'inline-table', 'contents',
]);

/** 动态观察的属性白名单：隐藏→显示通常靠切换这些属性 */
const OBSERVE_ATTRS = ['class', 'style', 'hidden', 'open', 'aria-hidden'];

const STYLE_SOURCE = `
span.${HL_CLASS} {
  background-color: ${THEME.base} !important;
  border-radius: 2px !important;
  cursor: inherit !important;
  transition: background-color 0.15s ease, box-shadow 0.15s ease !important;
}
span.${HL_CLASS}.${ACTIVE_CLASS} {
  background-color: ${THEME.hover} !important;
  box-shadow: 0 0 0 1px ${THEME.ring} !important;
}
`.trim();

export interface HighlightGroup {
  /** 句子组编号，如 g1 / g2 */
  id: string;
  /** 句子纯文本（空白归一化，行内代码用反引号包裹） */
  text: string;
  /** 该句子的译文（翻译完成后写入，悬停翻译框展示） */
  translation?: string;
}

export interface HighlightStats {
  /** 页面上是否已有标识文本 */
  active: boolean;
  /** 已识别的句子组数量 */
  count: number;
  /** 已识别文本的字符数 */
  chars: number;
  /** 已翻译的句子组数量 */
  translated: number;
}

export interface HighlightHover {
  /** 悬停的句子组编号 */
  groupId: string;
  /** 悬停片段的视口位置 */
  rect: DOMRect;
}

export interface TextHighlighterOptions {
  /** 悬停的标识文本变化（null 表示移出） */
  onHoverChange?: (hover: HighlightHover | null) => void;
  /** 识别统计变化（初次识别、动态新增、译文更新、清除） */
  onStatsChange?: (stats: HighlightStats) => void;
  /** 新识别出的句子组（供后续批量翻译：一次 10 句发 LLM，结果按 groupId 回填） */
  onGroupsAdded?: (groups: HighlightGroup[]) => void;
}

interface PendingGroup {
  nodes: Text[];
  text: string;
  pendingSpace: boolean;
  inCode: boolean;
}

/** 空白归一化：连续空白折叠为单个空格并 trim */
function normalizeText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

export class TextHighlighter {
  private groupSeq = 0;
  private activeGroup: string | null = null;
  /** groupId -> 整句文本 */
  private groupTextMap = new Map<string, string>();
  /** groupId -> 译文（翻译结果与标识文本按 groupId 匹配） */
  private groupTranslationMap = new Map<string, string>();

  // 动态观察相关状态
  private observer: MutationObserver | null = null;
  private observing = false;
  private pendingTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingElements = new Set<Element>();
  private pendingTextNodes = new Set<Text>();

  private options: TextHighlighterOptions;
  private destroyed = false;

  constructor(options: TextHighlighterOptions = {}) {
    this.options = options;
    document.addEventListener('mouseover', this.handleMouseOver, true);
    document.addEventListener('mouseout', this.handleMouseOut, true);
  }

  // ==================== 公开入口 ====================

  /** 全页识别高亮，并启动动态观察；可重复调用（已标识文本幂等跳过） */
  highlight(): HighlightStats {
    if (this.destroyed) return this.getStats();
    this.ensureStyle();
    if (!document.body) return this.getStats();
    this.applyGroups(this.collectGroups(document.body));
    this.startObserver();
    this.notifyStats();
    return this.getStats();
  }

  /** 清除所有标识、还原 DOM、停止观察 */
  clear(): void {
    this.stopObserver();
    this.setActiveGroup(null);
    this.options.onHoverChange?.(null);
    const spans = [...document.querySelectorAll(`span.${HL_CLASS}`)];
    const parents = new Set<Node>();
    for (const span of spans) {
      const parent = span.parentNode;
      if (!parent) continue;
      while (span.firstChild) parent.insertBefore(span.firstChild, span);
      parent.removeChild(span);
      parents.add(parent);
    }
    // 还原后把被拆开的相邻文本节点合并回去
    parents.forEach((parent) => parent.normalize());
    this.groupTextMap.clear();
    this.groupTranslationMap.clear();
    this.notifyStats();
  }

  /** 统计：count 为句子组数，chars 为被标识文本的字符数，translated 为已翻译组数 */
  getStats(): HighlightStats {
    const spans = document.querySelectorAll(`span.${HL_CLASS}`);
    const groups = new Set<string | null>();
    let chars = 0;
    spans.forEach((span) => {
      groups.add(span.getAttribute(GROUP_ATTR));
      chars += (span.textContent || '').trim().length;
    });
    let translated = 0;
    for (const groupId of groups) {
      if (groupId && this.groupTranslationMap.has(groupId)) translated++;
    }
    return { active: spans.length > 0, count: groups.size, chars, translated };
  }

  /** 取某个句子组（含译文） */
  getGroup(groupId: string): HighlightGroup | undefined {
    const translation = this.groupTranslationMap.get(groupId);
    const text = this.groupTextMap.get(groupId) ?? this.getGroupText(groupId);
    if (!text && translation === undefined) return undefined;
    return { id: groupId, text, translation };
  }

  /** 按识别顺序取全部句子组（供批量翻译使用） */
  getGroups(): HighlightGroup[] {
    return [...this.groupTextMap.entries()].map(([id, text]) => ({
      id,
      text,
      translation: this.groupTranslationMap.get(id),
    }));
  }

  /** 写入某句子组的译文（翻译完成后按 groupId 回填，悬停翻译框即可匹配到对应译文） */
  setGroupTranslation(groupId: string, translation: string): void {
    if (!this.groupTextMap.has(groupId)) return;
    this.groupTranslationMap.set(groupId, translation);
    this.notifyStats();
  }

  /** 卸载：清除标识、移除事件监听与注入样式 */
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.clear();
    document.removeEventListener('mouseover', this.handleMouseOver, true);
    document.removeEventListener('mouseout', this.handleMouseOut, true);
    document.getElementById(STYLE_ID)?.remove();
    this.observer?.disconnect();
    this.observer = null;
  }

  // ==================== 样式 ====================

  private ensureStyle(): void {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = STYLE_SOURCE;
    (document.head || document.documentElement).appendChild(style);
  }

  // ==================== 元素判定 ====================

  private isEditable(el: Element): boolean {
    return !!el.closest(
        '[contenteditable=""],[contenteditable="true"],[contenteditable="plaintext-only"]'
    );
  }

  /** 元素是否真正渲染可见（排除 display:none / visibility:hidden / opacity:0） */
  private isRendered(el: Element): boolean {
    if (typeof el.checkVisibility === 'function') {
      return el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
    }
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse') {
      return false;
    }
    return parseFloat(cs.opacity) !== 0;
  }

  /** 是否是行内盒子：行内元素不打断句子分组；button 是独立控件，单独成组 */
  private isInlineBox(el: Element): boolean {
    if (el.tagName.toUpperCase() === 'BUTTON') return false;
    return INLINE_DISPLAYS.has(getComputedStyle(el).display);
  }

  /** 元素是否应整体跳过（跳过其子树，并在分组处断开句子） */
  private shouldSkipElement(el: Element): boolean {
    const tag = el.tagName.toUpperCase();
    if (CODE_LIKE_TAGS.has(tag)) {
      return !INLINE_DISPLAYS.has(getComputedStyle(el).display);
    }
    if (SKIP_TAGS.has(tag)) return true;
    return this.isEditable(el);
  }

  /** 是否是本模块自己生成的节点（高亮 span、样式表），观察者更新时需忽略 */
  private isOwnNode(el: Element): boolean {
    return el.classList.contains(HL_CLASS) || el.id === STYLE_ID;
  }

  /** 文本节点是否可识别：非纯空白，且自身占据可见渲染区域（排除折叠/隐藏文本） */
  private acceptTextNode(node: Text): boolean {
    if (!node.nodeValue || !node.nodeValue.trim()) return false;
    const range = document.createRange();
    range.selectNodeContents(node);
    return range.getClientRects().length > 0;
  }

  // ==================== 文本识别与分组 ====================

  /**
   * 从 root 向下收集并分组，返回 [{ nodes, text, ... }]。
   * - 内联元素内部继续收集，不打断句子
   * - 块级元素前后 flush，各自内部递归成组
   * - 跳过元素（script/pre/块级 code 等）前后 flush 并跳过其内容
   * - 隐藏元素视为不存在：跳过、不打断句子
   * - 行内代码（code/kbd/samp）文本用反引号包裹（Markdown 行内代码），让 LLM 知道是代码/标识符
   */
  private collectGroups(root: Element): PendingGroup[] {
    const groups: PendingGroup[] = [];
    let current: PendingGroup | null = null;

    const ensureCurrent = (): PendingGroup => {
      if (!current) current = { nodes: [], text: '', pendingSpace: false, inCode: false };
      return current;
    };

    const flush = () => {
      if (current && current.nodes.length) groups.push(current);
      current = null;
    };

    const visit = (el: Element, inCode: boolean) => {
      for (const child of el.childNodes) {
        if (child.nodeType === Node.TEXT_NODE) {
          const textNode = child as Text;
          if (this.acceptTextNode(textNode)) {
            const group = ensureCurrent();
            if (group.nodes.length && group.pendingSpace) group.text += ' ';
            group.pendingSpace = false;
            if (inCode && !group.inCode) {
              group.text += '`';
              group.inCode = true;
            }
            group.nodes.push(textNode);
            group.text += textNode.nodeValue ?? '';
          } else if (current && textNode.nodeValue && /\s/.test(textNode.nodeValue)) {
            (current as PendingGroup).pendingSpace = true;
          }
          continue;
        }
        if (child.nodeType !== Node.ELEMENT_NODE) continue;
        const childEl = child as Element;

        // 已标识的文本透明跳过（保证重复识别幂等、不套娃）
        if (childEl.classList.contains(HL_CLASS)) continue;
        if (this.shouldSkipElement(childEl)) {
          flush();
          continue;
        }
        if (!this.isRendered(childEl)) continue;

        if (this.isInlineBox(childEl)) {
          const tag = childEl.tagName.toUpperCase();
          if (!inCode && CODE_LIKE_TAGS.has(tag)) {
            const group = ensureCurrent();
            const wasInCode = group.inCode;
            visit(childEl, true);
            if (!wasInCode && group.inCode) {
              group.text += '`';
              group.inCode = false;
            }
          } else {
            visit(childEl, inCode);
          }
        } else {
          flush();
          visit(childEl, false);
          flush();
        }
      }
    };

    visit(root, false);
    flush();
    return groups;
  }

  // ==================== 高亮 / 统计落地 ====================

  /** 用高亮 span 包裹一个文本节点，并标记所属句子组 */
  private wrapNode(node: Text, groupId: string): void {
    const span = document.createElement('span');
    span.className = HL_CLASS;
    span.setAttribute(GROUP_ATTR, groupId);
    // 内联 all:unset 抵消页面针对 span 的样式规则，避免影响原有排版；
    // 之后显式恢复光标继承，让悬停在菜单/链接上仍保持原元素的手型光标。
    span.style.setProperty('all', 'unset');
    span.style.cursor = 'inherit';
    node.parentNode?.insertBefore(span, node);
    span.appendChild(node);
  }

  /** 把分组结果落地：每组分配新 groupId，包裹节点并缓存整句文本 */
  private applyGroups(groups: PendingGroup[]): void {
    if (groups.length === 0) return;
    const added: HighlightGroup[] = [];
    for (const group of groups) {
      const groupId = `g${++this.groupSeq}`;
      group.nodes.forEach((node) => this.wrapNode(node, groupId));
      const text = normalizeText(group.text);
      this.groupTextMap.set(groupId, text);
      added.push({ id: groupId, text });
    }
    if (added.length > 0) {
      this.options.onGroupsAdded?.(added);
      this.notifyStats();
    }
  }

  /** 提取一组（一整句话）的纯文本内容（只读缓存；缺失时从 DOM 兜底拼接） */
  private getGroupText(groupId: string): string {
    const cached = this.groupTextMap.get(groupId);
    if (cached) return cached;
    const spans = document.querySelectorAll(`span.${HL_CLASS}[${GROUP_ATTR}="${groupId}"]`);
    const raw = [...spans].map((span) => span.textContent || '').join('');
    return normalizeText(raw);
  }

  private notifyStats(): void {
    this.options.onStatsChange?.(this.getStats());
  }

  // ==================== 动态内容追踪（MutationObserver） ====================

  private startObserver(): void {
    if (this.observing || !document.body) return;
    if (!this.observer) {
      this.observer = new MutationObserver((records) => this.queueMutations(records));
    }
    this.observer.observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: OBSERVE_ATTRS,
    });
    this.observing = true;
  }

  private stopObserver(): void {
    if (this.observer) this.observer.disconnect();
    this.observing = false;
    if (this.pendingTimer) {
      clearTimeout(this.pendingTimer);
      this.pendingTimer = null;
    }
    this.pendingElements = new Set();
    this.pendingTextNodes = new Set();
  }

  /** 观察者回调：把变化分类入队，并用定时器节流合并成一次增量扫描 */
  private queueMutations(records: MutationRecord[]): void {
    for (const record of records) {
      if (record.type === 'childList') {
        for (const node of record.addedNodes) {
          if (node.nodeType === Node.TEXT_NODE) {
            this.pendingTextNodes.add(node as Text);
          } else if (node.nodeType === Node.ELEMENT_NODE && !this.isOwnNode(node as Element)) {
            this.pendingElements.add(node as Element);
          }
        }
      } else if (record.type === 'characterData') {
        const node = record.target;
        if (!(node instanceof Text)) continue;
        const span = node.parentElement?.closest(`span.${HL_CLASS}`);
        if (span) {
          // 已标识文本内容变了：文本缓存与译文失效，下次按最新 DOM 重新拼
          const groupId = span.getAttribute(GROUP_ATTR);
          if (groupId) {
            this.groupTextMap.delete(groupId);
            this.groupTranslationMap.delete(groupId);
          }
        } else {
          this.pendingTextNodes.add(node);
        }
      } else if (record.type === 'attributes') {
        const el = record.target;
        if (!(el instanceof Element) || this.isOwnNode(el)) continue;
        this.pendingElements.add(el);
      }
    }
    if ((this.pendingElements.size || this.pendingTextNodes.size) && !this.pendingTimer) {
      this.pendingTimer = setTimeout(() => this.processPending(), PROCESS_DELAY);
    }
  }

  /** 处理队列：逐元素/文本节点做增量识别（仍隐藏或已断开则忽略；已标识文本透明跳过） */
  private processPending(): void {
    this.pendingTimer = null;
    const elements = this.pendingElements;
    const textNodes = this.pendingTextNodes;
    this.pendingElements = new Set();
    this.pendingTextNodes = new Set();

    for (const node of textNodes) {
      if (!node.isConnected) continue;
      if (node.parentElement?.closest(`span.${HL_CLASS}`)) continue;
      if (!this.acceptTextNode(node)) continue;
      this.applyGroups([{
        nodes: [node],
        text: node.nodeValue ?? '',
        pendingSpace: false,
        inCode: false,
      }]);
    }
    for (const el of elements) {
      if (!el.isConnected) continue;
      if (!this.isRendered(el)) continue; // 仍隐藏（如菜单还没展开），等后续变化再处理
      this.applyGroups(this.collectGroups(el));
    }
  }

  // ==================== 悬停联动 ====================

  /** 同组联动：给某组所有 span 同步加/去 ACTIVE_CLASS（一句话被拆成多个 span 时整句一起加深） */
  private setActiveGroup(groupId: string | null): void {
    if (this.activeGroup === groupId) return;
    if (this.activeGroup !== null) {
      document
          .querySelectorAll(`span.${HL_CLASS}[${GROUP_ATTR}="${this.activeGroup}"]`)
          .forEach((span) => span.classList.remove(ACTIVE_CLASS));
    }
    this.activeGroup = groupId;
    if (this.activeGroup !== null) {
      document
          .querySelectorAll(`span.${HL_CLASS}[${GROUP_ATTR}="${this.activeGroup}"]`)
          .forEach((span) => span.classList.add(ACTIVE_CLASS));
    }
  }

  private findHlSpan(target: EventTarget | null): HTMLElement | null {
    if (!(target instanceof Element)) return null;
    return target.closest<HTMLElement>(`span.${HL_CLASS}`);
  }

  /** 捕获阶段委托：悬停高亮 span 时联动整组并通知上层显示翻译框；离开则恢复/隐藏 */
  private handleMouseOver = (event: MouseEvent): void => {
    const span = this.findHlSpan(event.target);
    const groupId = span ? span.getAttribute(GROUP_ATTR) : null;
    this.setActiveGroup(groupId);
    if (span && groupId) {
      this.options.onHoverChange?.({ groupId, rect: span.getBoundingClientRect() });
    } else {
      this.options.onHoverChange?.(null);
    }
  };

  private handleMouseOut = (event: MouseEvent): void => {
    const span = this.findHlSpan(event.target);
    if (!span) return;
    const nextSpan = this.findHlSpan(event.relatedTarget);
    if (nextSpan && nextSpan.getAttribute(GROUP_ATTR) === span.getAttribute(GROUP_ATTR)) {
      return; // 同组内部移动，不打断
    }
    this.setActiveGroup(null);
    this.options.onHoverChange?.(null);
  };
}
