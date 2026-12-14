/**
 * MVP 面板装配与交互回归测试（v2.0.0 · NVUI Kit 面板）
 * 运行方式: NODE_PATH=<node_modules 目录> node test/test-mvp-panel.js
 *   （例：NODE_PATH=C:/Users/Administrator/.workbuddy/binaries/node/workspace/node_modules node test/test-mvp-panel.js）
 *
 * 覆盖 Spec §9 的 AC-09 ~ AC-13、AC-15、AC-16，以及 AC-08 的面板反馈部分：
 *   AC-09 面板结构：dialog.nvui-tl > overlay.is-panel > .nvui-panel，非模态 show()，根带 nvui-scope；
 *   AC-10 标签同步：点击 / 方向键 / 底部导航切 tab，tabs、底部导航、tabpane 的
 *        is-active/aria-selected/aria-current/tabindex 同步，且不重建 DOM（节点同一性 + 输入不丢）；
 *   AC-11 焦点：打开焦点移入面板，关闭归还触发元素，Tab / Shift+Tab 在面板内循环不逃逸；
 *   AC-12 关闭四路：Esc / 遮罩 / 关闭钮 / ghost 关闭，退场后隐藏并归还焦点；含打开后 400ms 防误触守卫；
 *   AC-13 开合持久化：展开/收起后关闭再打开恢复上次状态（默认全收起）；
 *   AC-15 计数：状态行显示「第 N 章」，切聊天（含四态文案）重算；
 *   AC-16 魔法棒入口：#extensionsMenu 内项 + 副标 + 点击打开；
 *   AC-08 导出反馈：Blob 下载（BOM/文件名/章节标题）、状态行 is-success、toast、0 章时不下载只警告。
 *
 * 实现方式与 v1.x 的 test-settings-tabs.js 同模式：playwright-core + 本机 Edge，
 * 页内直接链接 vendor 三件套（ui-kit/tokens.css + ui-kit/components.css + ui-kit/nvui-api.js；
 * 生产由 index.js 运行时注入，本测试绕过加载器直连，保证断网可跑），
 * 从 index.js 抽取真实面板函数执行（非手抄副本），断言全部走真实计算样式与真实事件派发。
 * 另含 v2.1.1 宿主层级竞争回归：页内复刻酒馆 #sheld（position:absolute; z-index:30）
 * 全屏遮挡物，断言 elementFromPoint 仍命中面板、真实鼠标点击仍能切 tab
 * （2026-10-20 实机冒烟确诊：非模态 dialog.show() 不进浏览器 top layer，
 *  载体无 z-index 档位时会被宿主正 z-index 表面整块盖住；沙盒无竞争故失明）。
 * 另含 v2.2.0 会话标签检测器回归：扫描 chips / 一键增删名单 / 两侧互斥 /
 * 「自动」徽标 / 渲染签名守门（节点同一性）/ 移动端触屏目标与换行
 * （用户反馈：奇怪标签手打易错、手机端不便，故恢复 v1.x 检测器）。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const src = fs.readFileSync(path.join(ROOT, 'index.js'), 'utf8');

let playwright = null;
try {
    playwright = require('playwright-core');
} catch (e) {
    try { playwright = require('playwright'); } catch (e2) { playwright = null; }
}
if (!playwright) {
    console.log('[SKIP] 未安装 playwright-core / playwright，跳过 MVP 面板测试');
    console.log('       本地要跑：NODE_PATH=<node_modules 目录> node test/test-mvp-panel.js');
    process.exit(0);
}

const BROWSERS = [
    process.env.NOVEL_STREAM_BROWSER,
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe'
];
const executablePath = BROWSERS.find((p) => p && fs.existsSync(p));
if (!executablePath) {
    console.log('[SKIP] 未找到 Edge / Chrome，跳过 MVP 面板测试');
    process.exit(0);
}

let faCssPath = null;
try { faCssPath = require.resolve('@fortawesome/fontawesome-free/css/all.min.css'); } catch (e) { faCssPath = null; }
const faLink = faCssPath ? `<link rel="stylesheet" href="file:///${faCssPath.replace(/\\/g, '/')}">` : '';
const faFallback = faCssPath ? '' : `
.fa-solid, .fa-regular, .fa-brands { display:inline-block; width:1em; height:1em; background:currentColor; opacity:.8; border-radius:2px; vertical-align:middle; }
`;

/* ---------- 从 index.js 抽取真实实现（函数 + 常量对象） ---------- */
function extractFn(name) {
    const m = src.match(new RegExp(`function ${name}\\([^\\n]*\\) \\{[\\s\\S]*?\\n\\}`));
    return m ? m[0] : `/* ${name}: 缺失 */`;
}
function extractConst(name, re) {
    const m = src.match(re);
    if (!m) {
        console.error(`[FAIL] index.js 中未找到 ${name} 定义（v2.2.0 实现是否漏搬？）`);
        process.exit(1);
    }
    return m[0];
}
function extractConstObj(name) {
    const m = src.match(new RegExp(`const ${name} = \\{[\\s\\S]*?\\n\\};`));
    return m ? m[0] : `const ${name} = {};`;
}

const FNS = [
    'parseTagList', 'decodeEscapedTagMarkup', 'cleanNovelText', 'getCleanMessageSig', 'getCleanedMessage',
    'chatHasUserMessage', 'isInterruptedStreamPlaceholder', 'getEmptyBookMessage', 'computeChapters', 'computeChapterMap',
    'sanitizeFilename', 'getAccountPrefix', 'getBookTitle', 'getBookFileName',
    'buildNovelText', 'composeNovelExport', 'getCurrentChatLog',
    'isAuxiliaryTag', 'scanChatTags', 'toggleTagMembership',
    'faIcon', 'createPanelHeading', 'createStatusLineRow', 'createSegmented', 'createTagField',
    'createTagDetector', 'createFilterPreview', 'createRangeExport', 'getRangeChapters',
    'bindBottomNavArrowKeys', 'guardOverlayClick', 'buildNovelPanel',
    'getChatKey', 'isNovelGenerating',
    'getNovelOverrides', 'getEffectiveSettings', 'persistNovelOverrides', 'setNovelOverrideEnabled', 'setNovelFilterSettings',
    'formatExportTime', 'updateExportStatusLine', 'exportNovelText', 'applyNovelUIRefresh',
    'showNovelHostNotice', 'injectWandEntry', 'syncWandEntryState'
].map(extractFn).join('\n\n');

const PAGE_SRC = [
    extractConstObj('DEFAULT_SETTINGS'),
    extractConst('cleanTextCache', /const cleanTextCache = new WeakMap\(\);/),
    extractConst('messageTagCache', /const messageTagCache = new WeakMap\(\);/),
    extractConst('interruptedStreamPlaceholders', /const interruptedStreamPlaceholders = new WeakMap\(\);/),
    extractConst('INLINE_TAGS', /const INLINE_TAGS = new Set\([^;]*\);/),
    extractConst('SCAN_IGNORE_TAGS', /const SCAN_IGNORE_TAGS = new Set\([\s\S]*?\n\]\);/),
    extractConst('AUX_WORDS', /const AUX_WORDS = new Set\([^;]*\);/),
    FNS
].join('\n\n');

/* ---------- 页内装配脚本（桩 = 酒馆模块边界，其余全是真源码） ---------- */
const BOOTSTRAP = `
const __settings = { ...DEFAULT_SETTINGS };
let __savedCount = 0, __refreshCount = 0, __exportCount = 0;
const __downloads = [], __blobParts = [];
// Chromium 的 Blob.text() 按 WHATWG UTF-8 decode 会剥离 BOM（EF BB BF），
// 故在 Blob 构造层捕获 parts[0] 字符串验证 BOM 与正文（字节层 BOM 仍随下载落盘）
const __OrigBlob = window.Blob;
window.Blob = function Blob(parts, opts) {
    if (parts && typeof parts[0] === 'string') __blobParts.push(parts[0]);
    return new __OrigBlob(parts, opts);
};
window.Blob.prototype = __OrigBlob.prototype;
URL.createObjectURL = function () { return 'blob:novel-test'; };
URL.revokeObjectURL = function () {};
HTMLAnchorElement.prototype.click = function () { __downloads.push({ name: this.download, href: this.href }); };

// 酒馆模块导入在页内以桩注入（ESM 活绑定语义由 index.js 自身保证，这里只提供取值）
const chat_raw = null;
const characters_raw = [];
const this_chid_raw = undefined;
const ctx = { chat: __chatLog(), characters: [{ name: '艾莉丝' }], this_chid: 0, chatMetadata: { title: '远征探索' } };
function __chatLog() {
    return [
        { is_user: true, name: '你', mes: '我们该出发了。' },
        { is_user: false, name: '艾莉丝', mes: '<status>HP: 100</status><story>清晨的微风穿过树林，艾莉丝背上行囊。</story>' },
        { is_user: false, name: '艾莉丝', mes: '<thinking>她该带上地图。</thinking>远处的钟声敲了七下。<note>作者注：过渡段。</note>' }
    ];
}

// 模块级状态（与 index.js 同名同形）
let novelPanel = null;
let uiRefs = {};
let generation = null, stoppedReply = null, panelLoadFailed = false;
const recentExports = new Map();
const stRuntime = {};
function getStContext() { return ctx; }
function getSettings() { return __settings; }
function saveSettingsDebounced() { __savedCount++; }

const built = buildNovelPanel({
    settings: __settings,
    defaultExcludeTags: DEFAULT_SETTINGS.exclude_tags,
    scanTags: function () { return scanChatTags(ctx.chat); },
    save: function () { __savedCount++; },
    setFilters: setNovelFilterSettings,
    setOverride: setNovelOverrideEnabled,
    // 与生产一致：refreshStatus 即 applyNovelUIRefresh（计数器只作附加观测）。
    // 早期版本桩成纯计数器，导致检测器摘要 / chips 刷新链在测试里根本不走——保真度缺口。
    refreshStatus: function () { __refreshCount++; applyNovelUIRefresh(); },
    onExport: function () { __exportCount++; }
});
novelPanel = built.panel;
uiRefs = built.refs;

function focusList() {
    return Array.prototype.slice.call(novelPanel.panel.querySelectorAll(
        'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [href], [tabindex]:not([tabindex="-1"])'
    )).filter(function (el) { return el.offsetParent !== null; });
}
function keyId(el) { return el.id.replace(/^novel_stream_panel-(layer|overlay|tab|pane|title)-?/, ''); }

window.__api = {
    settings: function () { return JSON.parse(JSON.stringify(__settings)); },
    savedCount: function () { return __savedCount; },
    refreshCount: function () { return __refreshCount; },
    exportCount: function () { return __exportCount; },

    /* ---- AC-09 结构 ---- */
    structure: function () {
        const dialog = document.querySelector('dialog.nvui-tl');
        const overlay = dialog && dialog.querySelector('.nvui-overlay.is-panel');
        const panel = overlay && overlay.querySelector('.nvui-panel');
        const titleEl = panel && document.getElementById(panel.getAttribute('aria-labelledby'));
        return {
            hasDialog: !!dialog,
            overlayIsChild: !!overlay && overlay.parentElement === dialog,
            panelIsChild: !!panel && panel.parentElement === overlay,
            panelRole: panel && panel.getAttribute('role'),
            ariaModal: panel && panel.getAttribute('aria-modal'),
            titleText: titleEl && titleEl.textContent.trim(),
            scoped: dialog.classList.contains('nvui-scope'),
            singleOverlay: document.querySelectorAll('.nvui-overlay').length,
            footerBtns: Array.from(document.querySelectorAll('.nvui-panel-footer .nvui-btn')).map(function (b) {
                return { label: b.textContent.trim(), variant: b.className.replace('nvui-btn', '').trim() };
            }),
            actionBtnLabel: document.querySelector('.nvui-panel-actions .nvui-icon-btn').getAttribute('aria-label'),
            closeBtnLabel: document.querySelector('.nvui-panel-header .nvui-icon-btn[aria-label="关闭面板"]') ? '关闭面板' : ''
        };
    },
    openState: function () {
        const dialog = document.querySelector('dialog.nvui-tl');
        const overlay = document.querySelector('.nvui-overlay.is-panel');
        return {
            open: dialog.open,
            modal: dialog.matches(':modal'),
            hidden: overlay.hidden,
            closing: overlay.classList.contains('is-closing')
        };
    },
    open: function () { novelPanel.open(); },
    close: function () { novelPanel.close(); },

    /* ---- AC-10 标签同步 ---- */
    tabKeys: function () { return Array.from(document.querySelectorAll('.nvui-tab')).map(keyId).join(','); },
    paneKeys: function () { return Array.from(document.querySelectorAll('.nvui-tabpane')).map(keyId).join(','); },
    activeTab: function () { const t = document.querySelector('.nvui-tab.is-active'); return t && keyId(t); },
    activePane: function () { const p = document.querySelector('.nvui-tabpane.is-active'); return p && keyId(p); },
    tabAria: function () {
        return Array.from(document.querySelectorAll('.nvui-tab')).map(function (t) {
            return keyId(t) + ':' + t.getAttribute('aria-selected') + ':' + t.getAttribute('tabindex');
        }).join('|');
    },
    bottomNavAria: function () {
        return Array.from(document.querySelectorAll('.nvui-bottom-nav-item')).map(function (n) {
            return (n.classList.contains('is-active') ? '1' : '0') + ':' + (n.getAttribute('aria-current') || '-');
        }).join('|');
    },
    navDisplay: function () {
        return {
            tabs: getComputedStyle(document.querySelector('.nvui-tabs')).display,
            bottomNav: getComputedStyle(document.querySelector('.nvui-bottom-nav')).display
        };
    },
    clickTab: function (key) { document.getElementById('novel_stream_panel-tab-' + key).click(); },
    clickBottomNav: function (i) { document.querySelectorAll('.nvui-bottom-nav-item')[i].click(); },
    focusTab: function (key) { document.getElementById('novel_stream_panel-tab-' + key).focus(); },
    pressArrowOnTab: function (key, dir) {
        document.getElementById('novel_stream_panel-tab-' + key)
            .dispatchEvent(new KeyboardEvent('keydown', { key: dir, bubbles: true, cancelable: true }));
    },
    captureNode: function () { window.__nodeRef = document.getElementById('novel-include-tags'); },
    nodeIdentity: function () {
        const input = document.getElementById('novel-include-tags');
        return { same: window.__nodeRef === input, value: input.value };
    },

    /* ---- AC-11 焦点 ---- */
    activeInsidePanel: function () { return novelPanel.panel.contains(document.activeElement); },
    activeDesc: function () {
        const a = document.activeElement;
        if (!a) return 'none';
        return (a.id || '') + '/' + (a.className || '').toString().slice(0, 40);
    },
    focusOpener: function () { document.getElementById('__opener').focus(); return document.activeElement.id === '__opener'; },
    focusFirst: function () { focusList()[0].focus(); },
    focusLast: function () { const l = focusList(); l[l.length - 1].focus(); },
    pressTab: function (shift) {
        document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: !!shift, bubbles: true, cancelable: true }));
    },
    focusableCount: function () { return focusList().length; },

    /* ---- AC-12 关闭 ---- */
    pressEscape: function () { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); },
    clickOverlay: function () { novelPanel.overlay.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); },
    clickCloseBtn: function () { document.querySelector('.nvui-panel-header .nvui-icon-btn[aria-label="关闭面板"]').click(); },
    clickGhostClose: function () {
        Array.from(document.querySelectorAll('.nvui-panel-footer .nvui-btn')).find(function (b) { return b.className.indexOf('is-ghost') >= 0; }).click();
    },

    /* ---- 面板内容（design.md §1.4 顺序 / 摘要 / heading） ---- */
    headings: function () {
        return Array.from(document.querySelectorAll('.nvui-panel-heading')).map(function (h) {
            return {
                title: h.querySelector('.nvui-section-title').textContent.trim(),
                badge: h.querySelector('.nvui-badge').textContent.trim(),
                icon: !!h.querySelector('.nvui-section-title > i')
            };
        });
    },
    serialChildren: function () {
        return Array.from(document.getElementById('novel_stream_panel-pane-serial').children).map(function (c) { return c.className; });
    },
    filterChildren: function () {
        return Array.from(document.getElementById('novel_stream_panel-pane-filter').children).map(function (c) { return c.className; });
    },
    fileChildren: function () {
        return Array.from(document.getElementById('novel_stream_panel-pane-file').children).map(function (c) { return c.className; });
    },
    switchRows: function () {
        return Array.from(document.querySelectorAll('.nvui-switch-row')).map(function (r) {
            return {
                feature: r.classList.contains('is-feature'),
                label: r.textContent.trim(),
                wrapsInput: !!r.querySelector('input[type="checkbox"]'),
                checked: r.querySelector('input').checked
            };
        });
    },
    clickFeatureSwitch: function () { document.querySelector('.nvui-switch-row.is-feature input').click(); },

    /* ---- 分段控件（design.md §3.1） ---- */
    segState: function (id) {
        const root = document.getElementById(id);
        const items = Array.from(root.querySelectorAll('.novel-seg-item'));
        return {
            role: root.getAttribute('role'),
            label: root.getAttribute('aria-label'),
            count: items.length,
            active: items.filter(function (i) { return i.classList.contains('is-active'); }).map(function (i) { return i.getAttribute('data-value'); })[0],
            tabindex: items.map(function (i) { return i.tabIndex; }).join(','),
            checked: items.map(function (i) { return i.getAttribute('aria-checked'); }).join(','),
            badge: !!root.querySelector('.novel-seg-item.is-active .nvui-badge')
        };
    },
    clickSegItem: function (id, v) { document.querySelector('#' + id + ' .novel-seg-item[data-value="' + v + '"]').click(); },
    pressSegArrow: function (id, dir) {
        document.getElementById(id).dispatchEvent(new KeyboardEvent('keydown', { key: dir, bubbles: true, cancelable: true }));
    },

    /* ---- 标签字段（design.md §3.2） ---- */
    fieldState: function (id) {
        const input = document.getElementById(id);
        const label = document.querySelector('label[for="' + id + '"]');
        return {
            hasLabel: !!label,
            labelText: label && label.textContent.trim(),
            fullWidth: Math.abs(input.getBoundingClientRect().width - input.parentElement.getBoundingClientRect().width) < 2
        };
    },
    setField: function (id, v) {
        const i = document.getElementById(id);
        i.value = v;
        i.dispatchEvent(new Event('change', { bubbles: true }));
    },
    resetDefaultTags: function () {
        const accs = Array.from(document.querySelectorAll('.nvui-acc'));
        const a = accs.find(function (x) { return x.querySelector('.nvui-acc-title').textContent.trim() === '排除黑名单'; });
        a.querySelector('.nvui-btn.is-sm').click();
    },

    /* ---- v2.2.0 会话标签检测器（design.md §3.4） ---- */
    chips: function () {
        return Array.from(document.querySelectorAll('.novel-chip')).map(function (c) {
            const w = c.querySelector('.novel-chip-btn.is-include');
            const b = c.querySelector('.novel-chip-btn.is-exclude');
            return {
                tag: c.getAttribute('data-tag'),
                name: c.querySelector('.novel-chip-name').textContent,
                count: c.querySelector('.novel-chip-count').textContent.trim(),
                auto: !!c.querySelector('.novel-chip-auto'),
                whiteOn: w.classList.contains('is-active'),
                whitePressed: w.getAttribute('aria-pressed'),
                blackOn: b.classList.contains('is-active'),
                blackPressed: b.getAttribute('aria-pressed')
            };
        });
    },
    chipsEmpty: function () {
        const e = document.querySelector('.novel-chips-empty');
        return e ? e.textContent.trim() : '';
    },
    clickChipBtn: function (tag, action) {
        const c = document.querySelector('.novel-chip[data-tag="' + tag + '"]');
        const b = c && c.querySelector('.novel-chip-btn.is-' + action);
        if (b) b.click();
        return !!b;
    },
    captureChip: function (tag) {
        window.__chipRef = document.querySelector('.novel-chip[data-tag="' + tag + '"]');
    },
    chipIdentity: function (tag) {
        const c = document.querySelector('.novel-chip[data-tag="' + tag + '"]');
        return { same: !!window.__chipRef && window.__chipRef === c };
    },
    chipsBox: function () {
        const box = document.querySelector('.novel-chips');
        return { wrap: getComputedStyle(box).flexWrap, overflow: getComputedStyle(box).overflowY };
    },
    chipsWrapRows: function () {
        const tops = {};
        Array.from(document.querySelectorAll('.novel-chip')).forEach(function (c) {
            tops[Math.round(c.getBoundingClientRect().top)] = 1;
        });
        return Object.keys(tops).length;
    },
    chipBtnRect: function (tag, action) {
        const c = document.querySelector('.novel-chip[data-tag="' + tag + '"]');
        const b = c && c.querySelector('.novel-chip-btn.is-' + action);
        b.scrollIntoView({ block: 'nearest', inline: 'nearest' }); // chips 容器限高滚动：先滚入可视区再取坐标
        const r = b.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: Math.round(r.width), h: Math.round(r.height) };
    },

    /* ---- AC-13 开合持久化 ---- */
    accs: function () {
        return Array.from(document.querySelectorAll('.nvui-acc')).map(function (a) {
            return {
                title: a.querySelector('.nvui-acc-title').textContent.trim(),
                open: a.classList.contains('is-open'),
                aria: a.querySelector('.nvui-acc-head').getAttribute('aria-expanded'),
                summary: a.querySelector('.nvui-acc-summary').textContent.trim(),
                hasIcon: !!a.querySelector('.nvui-acc-title > i')
            };
        });
    },
    clickAcc: function (title) {
        const a = Array.from(document.querySelectorAll('.nvui-acc')).find(function (x) {
            return x.querySelector('.nvui-acc-title').textContent.trim() === title;
        });
        a.querySelector('.nvui-acc-head').click();
    },
    accOpen: function (title) {
        const a = Array.from(document.querySelectorAll('.nvui-acc')).find(function (x) {
            return x.querySelector('.nvui-acc-title').textContent.trim() === title;
        });
        return a.classList.contains('is-open');
    },
    accSummary: function (title) {
        const a = Array.from(document.querySelectorAll('.nvui-acc')).find(function (x) {
            return x.querySelector('.nvui-acc-title').textContent.trim() === title;
        });
        return a.querySelector('.nvui-acc-summary').textContent.trim();
    },
    storedAccOpen: function () { return __settings.acc_open.join(','); },

    /* ---- AC-15 状态行 ---- */
    refresh: function () { applyNovelUIRefresh(); },
    setChat: function (log) { ctx.chat = log; },
    serialStatus: function () {
        const el = document.getElementById('novel-serial-status');
        return { text: el.querySelector('span:not(.nvui-status-time):not(.nvui-status-file)').textContent.trim(), meta: el.querySelector('.nvui-status-time').textContent.trim() };
    },
    exportStatus: function () {
        const el = document.getElementById('novel-export-status');
        return {
            text: el.querySelector('span:not(.nvui-status-time):not(.nvui-status-file)').textContent.trim(),
            meta: el.querySelector('.nvui-status-time').textContent.trim(),
            file: el.querySelector('.nvui-status-file').textContent.trim(),
            success: el.classList.contains('is-success')
        };
    },

    /* ---- AC-08 导出反馈 ---- */
    runExport: function () { exportNovelText(); },
    downloads: function () { return __downloads.slice(); },
    blobTexts: function () { return Promise.resolve(__blobParts.slice()); },
    toastCount: function (type) { return document.querySelectorAll('.nvui-toast' + (type ? '.is-' + type : '')).length; },
    toastText: function () { const t = document.querySelector('.nvui-toast'); return t ? t.textContent.trim() : ''; },
    toastRole: function () { const t = document.querySelector('.nvui-toast'); return t && t.getAttribute('role'); },

    /* ---- AC-16 魔法棒入口 ---- */
    injectWand: function () { return injectWandEntry(); },
    wand: function () {
        const item = document.getElementById('novel-wand-menu-item');
        if (!item) return null;
        const state = document.getElementById('novel_wand_menu_state');
        return {
            role: item.getAttribute('role'),
            tabindex: item.getAttribute('tabindex'),
            icon: (item.querySelector('.extensionsMenuExtensionButton') || {}).className,
            label: item.querySelector('.novel-wand-item-label').textContent.trim(),
            stateText: state.textContent.trim(),
            stateOn: state.classList.contains('is-on')
        };
    },
    clickWand: function () { document.getElementById('novel-wand-menu-item').click(); },
    setEnabled: function (v) { __settings.enabled = v; syncWandEntryState(); }
};
`;

const HTML = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, viewport-fit=cover, initial-scale=1">
<link rel="stylesheet" href="${path.posix.join(ROOT.replace(/\\/g, '/'), 'ui-kit', 'tokens.css')}">
<link rel="stylesheet" href="${path.posix.join(ROOT.replace(/\\/g, '/'), 'ui-kit', 'components.css')}">
<link rel="stylesheet" href="${path.posix.join(ROOT.replace(/\\/g, '/'), 'style.css')}">
${faLink}
<style>
/* ==== 酒馆宿主最小桩（面板外只有魔法棒菜单项需要）==== */
:root { --SmartThemeEmColor: #dddfe6; --SmartThemeBodyColor: #f0f2f7; }
html, body { margin: 0; padding: 0; }
body { font-family: system-ui, sans-serif; }
.list-group-item { display: flex; align-items: center; gap: 5px; padding: 8px 10px; cursor: pointer; }
.flex-container { display: flex; }
.flexGap5 { gap: 5px; }
.extensionsMenuExtensionButton { width: 16px; height: 16px; flex: 0 0 auto; }
#extensionsMenu { border: 1px solid rgba(255,255,255,.1); padding: 6px; }
${faFallback}
</style>
</head><body>
<button id="__opener" type="button">魔法棒入口（测试用触发元素）</button>
<div id="extensionsMenu"></div>
<script src="${path.posix.join(ROOT.replace(/\\/g, '/'), 'ui-kit', 'nvui-api.js')}"></script>
<script>
${PAGE_SRC.replace(/<\/script/gi, '<\\/script')}
${BOOTSTRAP.replace(/<\/script/gi, '<\\/script')}
</script>
</body></html>`;

const harnessPath = path.join(os.tmpdir(), `novel-mvp-panel-harness-${process.pid}.html`);
fs.writeFileSync(harnessPath, HTML, 'utf8');

let pass = 0;
let fail = 0;
const failList = [];
function check(name, actual, expected) {
    if (actual === expected) {
        pass++;
        console.log(`[PASS] ${name}`);
    } else {
        fail++;
        failList.push(name);
        console.error(`[FAIL] ${name}: 期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`);
    }
}
function checkTrue(name, cond) {
    if (cond) { pass++; console.log(`[PASS] ${name}`); }
    else { fail++; failList.push(name); console.error(`[FAIL] ${name}`); }
}

const HOST_MODULE = `
    export const chat = [], characters = [{ name: '艾莉丝' }];
    export const this_chid = 0;
    export const saveSettingsDebounced = () => {};
    export const event_types = Object.fromEntries([
        'MESSAGE_RECEIVED', 'MESSAGE_DELETED', 'MESSAGE_EDITED', 'MESSAGE_SWIPED', 'CHAT_CHANGED',
        'GENERATION_STARTED', 'GENERATION_ENDED', 'GENERATION_STOPPED',
        'GROUP_WRAPPER_STARTED', 'GROUP_WRAPPER_FINISHED'
    ].map((name) => [name, name]));
    const listeners = new Map();
    export const eventSource = {
        on: (name, fn) => listeners.set(name, fn),
        emit: (name, ...args) => listeners.get(name)?.(...args)
    };
    let chatId = 'A', groupId = null, characterId = 0, busy = false, streamingProcessor;
    const metadata = new Map();
    const downloads = [];
    const blobUrl = URL.createObjectURL;
    URL.createObjectURL = (blob) => {
        downloads.push(blob);
        return blobUrl.call(URL, blob);
    };
    export const isGenerating = () => busy;
    let saves = 0, saveFailure = false;
    window.__host = {
        chat, downloads, emit: eventSource.emit,
        busy: (state) => { busy = state; },
        stream: (processor) => { streamingProcessor = processor; },
        failSave: (on) => { saveFailure = on; },
        setActor: (id) => { characterId = id; },
        setChat(id, messages, group = null) {
            chatId = id;
            groupId = group;
            characterId = 0;
            if (!metadata.has(id)) metadata.set(id, { title: id });
            chat.splice(0, chat.length, ...messages);
            eventSource.emit('CHAT_CHANGED', id);
        },
        context: () => ({
            chat, chatId, groupId, characterId, characters, streamingProcessor,
            groups: [{ id: 1, name: '测试群组' }],
            chatMetadata: metadata.get(chatId),
            saveMetadata: async () => {
                saves++;
                if (saveFailure) throw new Error('模拟会话规则保存被拒绝');
            }
        }),
        saves: () => saves,
        texts: () => Promise.all(downloads.map((blob) => blob.text()))
    };
    window.__host.setChat('A', []);
`;

async function checkChatWorkflow(page) {
    const host = (fn) => page.evaluate(fn);
    const footer = page.locator('.nvui-panel-footer .is-primary');
    const clickTab = (name) => page.locator('.nvui-tab[data-tab="' + name + '"]').click();
    const openAcc = (title) => page.getByRole('button', { name: new RegExp(title) }).click();
    await host(() => {
        let reads = 0;
        const h = window.__host;
        h.setChat('A', [{ is_user: true, mes: '开始。' }, { get mes() { reads++; return '<story>隐藏面板测试</story>'; } }]);
        h.emit('MESSAGE_RECEIVED', 1);
        window.__novelClosedReads = () => reads;
    });
    await page.waitForTimeout(350);
    check('关闭面板时跳过正文处理和标签扫描', await host(() => window.__novelClosedReads()), 0);
    await page.evaluate(() => { document.getElementById('extensionsMenu').hidden = false; });
    await page.locator('#novel-wand-menu-item').click();
    await host(() => window.__host.setChat('A', [
        { is_user: false, mes: '问候语。' }, { is_user: true, mes: '开始。' },
        { is_user: false, mes: '<story>正文一。</story><summary>摘要一。</summary>' },
        { is_user: true, mes: '下一轮。' }, { is_user: false, mes: '已删除的旧回复。' }
    ]));
    await host(() => {
        const h = window.__host;
        h.chat.splice(3);
        h.emit('MESSAGE_DELETED', h.chat.length);
        // 在刷新防抖执行前通过真实下载按钮导出。
        document.querySelector('.nvui-panel-footer .is-primary').click();
    });
    let texts = await host(() => window.__host.texts());
    checkTrue('删除整轮后立即导出，旧回复为零', texts.length === 1 && !texts[0].includes('已删除的旧回复'));
    await host(() => {
        const h = window.__host;
        h.busy(true);
        h.emit('GENERATION_STARTED', 'regenerate');
        h.chat[2].mes = '半截生成';
        document.querySelector('.nvui-panel-footer .is-primary').click();
    });
    await page.waitForFunction(() => document.querySelector('.nvui-panel-footer .is-primary').disabled);
    checkTrue('生成中禁用导出按钮', await footer.isDisabled());
    await clickTab('filter');
    const busyNotice = page.locator('.novel-generation-notice[role="status"]');
    checkTrue('过滤页上可见生成中不可导出的原因', await busyNotice.isVisible()
        && (await busyNotice.textContent()).includes('完成后可导出'));
    check('生成中禁止半截下载', await host(() => window.__host.downloads.length), 1);
    await host(() => {
        const h = window.__host;
        h.busy(false);
        h.emit('GENERATION_STOPPED');
        h.emit('GENERATION_ENDED');
    });
    await footer.click();
    check('停止生成后清除共用的生成提示', await busyNotice.textContent(), '');
    checkTrue('停止生成后导出宿主保留内容', (await host(() => window.__host.texts())).at(-1).includes('半截生成'));
    checkTrue('停止生成的导出包含提示', (await page.locator('.nvui-toast').allTextContents()).some((t) => t.includes('包含生成中断时保留的回复')));
    await host(() => {
        const h = window.__host;
        h.busy(true);
        h.emit('GENERATION_STARTED', 'regenerate');
        h.chat.splice(2);
        h.emit('MESSAGE_DELETED', h.chat.length);
        h.chat.push({ mes: '本次 Roll 成功。' });
        h.busy(false);
        h.emit('MESSAGE_RECEIVED', 2, 'regenerate');
        h.emit('GENERATION_ENDED');
    });
    await footer.click();
    texts = await host(() => window.__host.texts());
    checkTrue('Roll 完成后只导出新回复', texts.at(-1).includes('本次 Roll 成功。') && !texts.at(-1).includes('半截生成'));
    await host(() => {
        const h = window.__host;
        h.busy(true);
        h.emit('GENERATION_STARTED', 'regenerate');
        h.chat[2].mes = '失败后保留的回复。';
        h.busy(false);
        h.stream({ isStopped: true });
        h.emit('GENERATION_ENDED');
        h.stream(undefined);
    });
    await footer.click();
    checkTrue('流式失败后按宿主保留的回复导出', (await host(() => window.__host.texts())).at(-1).includes('失败后保留的回复。'));
    await host(() => {
        const h = window.__host;
        h.chat[2].mes = '<story>当前分支。</story><summary>摘要一。</summary>';
        h.emit('MESSAGE_SWIPED', 2);
    });
    await clickTab('filter');
    await openAcc('过滤预览');
    await page.locator('#novel-preview-floor').selectOption('2');
    checkTrue('预览显示当前分支的原文', (await page.locator('[data-kind="source"] pre').textContent()).includes('<story>当前分支'));
    await openAcc('正文白名单');
    const include = page.locator('#novel-include-tags');
    const override = page.getByRole('checkbox', { name: '为当前会话单独设置过滤和主角对白' });
    await override.check();
    await include.fill('story');
    check('修改会话规则后预览立即匹配分支', (await page.locator('[data-kind="chapter"] pre').textContent()).trim(), '当前分支。');
    check('规则写入会话元数据', await host(() => window.__host.context().chatMetadata.novelStreamFilters.include_tags), 'story');
    await include.press('Tab');
    checkTrue('会话规则请求宿主保存', await host(() => window.__host.saves()) > 0);
    await host(() => window.__host.failSave(true));
    await include.fill('story, scene');
    await include.press('Tab');
    checkTrue('会话规则保存失败有提醒', await host(() => window.__hostNotices.some(({ message, type }) =>
        type === 'error' && message.includes('会话规则保存失败'))));
    check('保存失败时本页保留当前正在使用的规则', await include.inputValue(), 'story, scene');
    await host(() => window.__host.failSave(false));
    await include.fill('story');
    await include.press('Tab');

    await clickTab('file');
    await openAcc('按章节范围导出');
    const from = page.getByRole('spinbutton', { name: '起始章节' });
    const to = page.getByRole('spinbutton', { name: '结束章节' });
    const range = page.getByRole('button', { name: '下载所选章节' });
    await from.fill('2');
    await to.fill('2');
    await range.click();
    texts = await host(() => window.__host.texts());
    checkTrue('范围导出保留第 2 章并匹配预览', texts.at(-1).includes('第 2 章') && texts.at(-1).includes('当前分支。')
        && !texts.at(-1).includes('问候语。') && !texts.at(-1).includes('摘要一。'));
    await host(() => {
        const h = window.__host;
        h.chat[2].mes = '<story>更新的分支。</story>';
        h.emit('MESSAGE_SWIPED', 2);
        [...document.querySelectorAll('button')].find((button) => button.textContent === '下载所选章节').click();
    });
    check('防抖期间也不能导出已经失效的范围', await host(() => window.__host.downloads.length), texts.length);
    await page.getByRole('button', { name: '确认更新后的范围' }).click();
    await range.click();
    checkTrue('确认更新后的范围即可导出当前内容', (await host(() => window.__host.texts())).at(-1).includes('更新的分支。'));

    await host(() => {
        const h = window.__host;
        h.busy(true);
        h.emit('GENERATION_STARTED', 'regenerate');
        h.setChat('B', [{ is_user: true, mes: '开始。' }, { mes: 'B 会话正文。' }], 1);
        h.emit('GENERATION_ENDED');
    });
    await footer.click();
    checkTrue('切到 B 会话不受 A 的迟到事件阻塞', (await host(() => window.__host.texts())).at(-1).includes('B 会话正文。'));
    await host(() => {
        const h = window.__host;
        h.emit('GROUP_WRAPPER_STARTED', { type: 'normal' });
        h.setActor(1);
    });
    const count = await host(() => window.__host.downloads.length);
    await page.waitForFunction(() => document.querySelector('.nvui-panel-footer .is-primary').disabled);
    await footer.evaluate((button) => button.click());
    check('群聊切换发言成员后仍阻止生成中导出', await host(() => window.__host.downloads.length), count);
    await host(() => {
        const h = window.__host;
        h.busy(false);
        h.emit('GROUP_WRAPPER_FINISHED');
    });
    await clickTab('filter');
    check('B 会话继承全局白名单', await include.inputValue(), '');
    await host(() => window.__host.setChat('A', [{ is_user: true, mes: '开始。' }, { mes: '<story>回到 A。</story>' }]));
    check('切回 A 会话恢复之前的规则', await include.inputValue(), 'story');
    await override.uncheck();
    check('恢复继承后移除会话规则', await host(() => typeof window.__host.context().chatMetadata.novelStreamFilters), 'undefined');
    await page.locator('#novel-preview-floor').selectOption('1');
    await host(() => {
        const h = window.__host;
        h.chat.splice(1);
        h.emit('MESSAGE_DELETED', h.chat.length);
    });
    await page.locator('.novel-preview [role="status"]').getByText(/已删除或被替换/).waitFor({ timeout: 5000 });
    check('预览选中的楼层被删除后明确提示', await page.locator('#novel-preview-floor').inputValue(), '0');
    await host(() => {
        const h = window.__host;
        h.chat.splice(0);
        h.emit('MESSAGE_DELETED', h.chat.length);
    });
    const endingCount = await host(() => window.__host.downloads.length);
    await footer.click();
    check('删除最后一条用户消息后不产生下载', await host(() => window.__host.downloads.length), endingCount);
    checkTrue('尚未开始对话时提醒先发消息', (await page.locator('.nvui-toast').allTextContents())
        .some((t) => t.includes('请先发出一条消息')));
    await host(() => window.__host.setChat('等待回复', [
        { is_user: true, mes: '开始。' }, { is_system: true, mes: '工具结果' }
    ]));
    await footer.click();
    checkTrue('只有用户发言和工具消息时提示等待回复',
        (await page.locator('.nvui-toast').allTextContents()).some((t) => t.includes('还没有可入书的回复')));
    await host(() => window.__host.setChat('空正文', [{ is_user: true, mes: '开始。' }, { mes: '<status>状态</status>' }]));
    await footer.click();
    check('过滤后无正文时仍不产生下载', await host(() => window.__host.downloads.length), endingCount);
    checkTrue('过滤后无正文时指向过滤页', (await page.locator('.nvui-toast').allTextContents())
        .some((t) => t.includes('请检查「过滤」页')));

    await host(() => {
        const h = window.__host;
        h.setChat('首字前断流', [{ is_user: true, mes: '开始。' }]);
        h.busy(true);
        h.emit('GENERATION_STARTED', 'normal');
        h.chat.push({ name: '艾莉丝', mes: '...', swipe_id: 0 });
        h.stream({ messageId: 1, firstMessageText: '...', result: '', isStopped: true });
        h.busy(false);
        h.emit('GENERATION_ENDED');
        h.stream(undefined);
    });
    await footer.click();
    check('首字前断流留下的占位符不产生下载', await host(() => window.__host.downloads.length), endingCount);
    checkTrue('占位符空回提示重新生成', (await page.locator('.nvui-toast').allTextContents())
        .some((t) => t.includes('酒馆只保留了占位符')));
    await host(() => {
        const h = window.__host;
        h.chat[1].swipe_id = 1;
        h.emit('MESSAGE_SWIPED', 1);
    });
    await footer.click();
    checkTrue('同一楼层另一回复分支的省略号仍可入书', (await host(() => window.__host.texts())).at(-1).includes('　　...'));
    await host(() => {
        const h = window.__host;
        h.chat[1].swipe_id = 0;
        h.emit('MESSAGE_SWIPED', 1);
    });
    const afterAlternate = await host(() => window.__host.downloads.length);
    await footer.click();
    check('切回中断分支后仍跳过原占位符', await host(() => window.__host.downloads.length), afterAlternate);
    await host(() => window.__host.emit('MESSAGE_EDITED', 1));
    await footer.click();
    check('手动编辑后保留用户选择的省略号', await host(() => window.__host.downloads.length), afterAlternate + 1);
    await host(() => {
        const h = window.__host;
        h.setChat('消息尚未写入时断流', [{ is_user: true, mes: '开始。' }]);
        h.busy(true);
        h.emit('GENERATION_STARTED', 'normal');
        h.chat.push({ name: '艾莉丝', mes: '...' });
        h.stream({ messageId: 1, firstMessageText: '...', result: '尚未写入聊天的模型输出。', isStopped: true });
        h.busy(false);
        h.emit('GENERATION_ENDED');
        h.stream(undefined);
    });
    await footer.click();
    check('断流时跳过宿主未更新的占位符，也不添加未写入聊天的内容',
        await host(() => window.__host.downloads.length), afterAlternate + 1);
}

async function checkDownloadedNovel(page) {
    const footer = page.locator('.nvui-panel-footer .is-primary');
    async function downloadFrom(button) {
        const [download] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }), button.click()]);
        const diskPath = await download.path();
        return { name: download.suggestedFilename(), bytes: fs.readFileSync(diskPath), diskPath };
    }

    await page.evaluate(() => window.__host.setChat('真实文件? / 核验', [
        { mes: '隐藏的工具结果', is_system: true },
        { name: '阿岚', mes: '旅途开始。' },
        { is_user: true, mes: '用户发言。' },
        { name: '阿岚', mes: '中\u0000文🙂。\r第二段。<status>外<status>内</status>外</status>' },
        { name: '露西', mes: 'Español · 日本語 · العربية。' }
    ], 1));
    const first = await downloadFrom(footer);
    const title = '\uFEFF《[群聊] 测试群组 - 真实文件? / 核验》\n\n';
    const greeting = '第 1 章 · 阿岚 (原楼层: 2)\n\n　　旅途开始。\n\n\n';
    const second = '第 2 章 · 阿岚 (原楼层: 4)\n\n　　中文🙂。\n\n　　第二段。\n\n\n';
    const third = '第 3 章 · 露西 (原楼层: 5)\n\n　　Español · 日本語 · العربية。\n\n\n';
    check('下载文件实际字节含 UTF-8 BOM、多语种和完整章节', first.bytes.equals(Buffer.from(title + greeting + second + third)), true);
    checkTrue('浏览器采用跨平台安全的 TXT 文件名', first.name.endsWith('.txt') && !/[<>:"/\\|?*]/.test(first.name));
    const repeat = await downloadFrom(footer);
    check('同一书稿连续下载两次的字节完全一致', repeat.bytes.equals(first.bytes), true);

    await page.locator('.nvui-tab[data-tab="file"]').click();
    const rangeBox = page.getByRole('button', { name: /按章节范围导出/ });
    if (await rangeBox.getAttribute('aria-expanded') === 'false') await rangeBox.click();
    await page.getByRole('spinbutton', { name: '起始章节' }).fill('2');
    await page.getByRole('spinbutton', { name: '结束章节' }).fill('3');
    const ranged = await downloadFrom(page.getByRole('button', { name: '下载所选章节' }));
    check('范围文件保留原章号和楼层并写入正确后缀', ranged.bytes.equals(Buffer.from(title + second + third))
        && ranged.name.endsWith(' - 第 2-3 章.txt'), true);

    await page.evaluate(() => {
        const host = window.__host;
        host.chat.splice(3, 1);
        host.chat[3].mes = '重新生成的结尾。';
        host.emit('MESSAGE_DELETED', host.chat.length);
        host.emit('MESSAGE_RECEIVED', 3, 'regenerate');
    });
    const edited = await downloadFrom(footer);
    check('删改后实际下载只含当前书稿且重新编号', edited.bytes.equals(Buffer.from(title + greeting
        + '第 2 章 · 露西 (原楼层: 4)\n\n　　重新生成的结尾。\n\n\n')), true);
    check('较早下载的文件保留原始快照', fs.readFileSync(first.diskPath).equals(first.bytes), true);

    const count = 4000;
    await page.evaluate((count) => {
        const messages = Array.from({ length: count }, (_, i) => ({
            name: '长篇作者',
            mes: `<story>第${i + 1}条正文。${'星空与远方🙂。'.repeat(20)}</story><status>应排除</status>`
        }));
        window.__host.setChat('长篇🙂'.repeat(80), [{ is_user: true, mes: '开始。' }, ...messages]);
    }, count);
    const long = await downloadFrom(footer);
    const text = new TextDecoder('utf-8', { fatal: true }).decode(long.bytes);
    const headings = [...text.matchAll(/^第 (\d+) 章 · 长篇作者 \(原楼层: (\d+)\)$/gm)];
    check('长书下载中 4,000 章的章号与楼层连续且文件未截断', headings.length === count
        && headings.every((match, i) => Number(match[1]) === i + 1 && Number(match[2]) === i + 2)
        && text.endsWith('星空与远方🙂。\n\n\n') && !text.includes('应排除'), true);
    checkTrue('长中文和表情标题的真实文件名仍在 255 字节内',
        Buffer.byteLength(long.name, 'utf8') <= 255 && long.name.endsWith('.txt'));

    await page.evaluate(() => {
        const click = HTMLAnchorElement.prototype.click;
        const revoke = URL.revokeObjectURL;
        let failedUrl;
        window.__novelFailedUrlReleased = false;
        HTMLAnchorElement.prototype.click = function () {
            failedUrl = this.href;
            throw new Error('模拟浏览器拒绝下载');
        };
        URL.revokeObjectURL = function (url) {
            revoke.call(URL, url);
            if (url === failedUrl) {
                window.__novelFailedUrlReleased = true;
                URL.revokeObjectURL = revoke;
            }
        };
        try {
            document.querySelector('.nvui-panel-footer .is-primary').click();
        } finally {
            HTMLAnchorElement.prototype.click = click;
        }
    });
    check('下载触发失败后不会留下临时下载链接', await page.locator('a[download]').count(), 0);
    await page.waitForFunction(() => window.__novelFailedUrlReleased);
    checkTrue('下载失败会回收 Blob URL 并提示用户',
        (await page.locator('.nvui-toast').allTextContents()).some((message) => message.includes('浏览器未能生成下载文件')));
}

async function checkAssetStartup(browser, mode) {
    const mobile = mode === 'mobile';
    const offline = mode === 'offline';
    const failed = mode === 'failed';
    const context = await browser.newContext(mobile ? { isMobile: true, hasTouch: true, viewport: { width: 320, height: 640 } } : {});
    const page = await context.newPage();
    const host = 'https://novel-stream.test';
    const extension = '/scripts/extensions/third-party/novel-stream';
    const kit = path.join(ROOT, 'ui-kit');
    const version = JSON.parse(fs.readFileSync(path.join(kit, 'package.json'), 'utf8')).version;
    const cdn = `https://cdn.jsdelivr.net/gh/zgy-beep/ui-kit@v${version}/`;
    const assets = ['components.css', 'nvui-api.js', 'tokens.css'];
    const cdnRequests = [];
    const localRequests = [];
    const errors = [];
    let failAssets;
    const assetGate = failed ? new Promise((resolve) => { failAssets = resolve; }) : null;
    page.on('pageerror', (err) => errors.push(err.message));
    await page.route('**/*', async (route) => {
        const url = route.request().url();
        const pathname = new URL(url).pathname;
        const asset = path.posix.basename(pathname);
        if (assets.includes(asset)) {
            if (failed) {
                await assetGate;
                return route.abort();
            }
            if (url.startsWith(cdn)) {
                cdnRequests.push(asset);
                if (offline) return route.abort();
            } else if (url === `${host}${extension}/ui-kit/${asset}`) {
                localRequests.push(asset);
            } else {
                return route.abort();
            }
            return route.fulfill({
                contentType: asset.endsWith('.css') ? 'text/css' : 'application/javascript',
                path: path.join(kit, asset)
            });
        }
        if (url === host + '/') {
            return route.fulfill({
                contentType: 'text/html',
                body: `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="${extension}/style.css">
<button id="extensionsMenuButton" onclick="document.getElementById('extensionsMenu').hidden = false">魔法棒</button>
<div id="extensionsMenu" onclick="this.hidden = true"></div>
<script>
globalThis.NVUI = { version: '2.3.0' };
window.__hostNotices = [];
globalThis.toastr = Object.fromEntries(['info','error'].map(type => [type, message => window.__hostNotices.push({ type, message })]));
</script>
<script type="module" src="${extension}/index.js"></script>`
            });
        }
        if (pathname === `${extension}/style.css`) {
            return route.fulfill({ contentType: 'text/css', path: path.join(ROOT, 'style.css') });
        }
        const modules = {
            [`${extension}/index.js`]: src,
            '/scripts/extensions.js': "import '/script.js'; export const extension_settings = {}; export const getContext = () => window.__host.context();",
            '/script.js': HOST_MODULE
        };
        if (modules[pathname]) {
            return route.fulfill({ contentType: 'application/javascript', body: modules[pathname] });
        }
        return route.abort();
    });
    try {
        await page.goto(host + '/', { waitUntil: 'domcontentloaded' });
        const wand = page.locator('#novel-wand-menu-item');
        if (failed) {
            await wand.getByText('正在加载', { exact: true }).waitFor({ timeout: 5000 });
            await wand.press('Enter');
            checkTrue('资源仍在加载时，键盘操作有提示', await page.evaluate(() =>
                window.__hostNotices.some(({ message, type }) => type === 'info' && message.includes('正在加载'))));
            failAssets();
            await page.locator('#novel_wand_menu_state').filter({ hasText: '加载失败' }).waitFor({ state: 'attached' });
            await page.locator('#extensionsMenuButton').click();
            await page.evaluate(() => { delete globalThis.toastr; });
            const [notice] = await Promise.all([page.waitForEvent('dialog').then(async (dialog) => {
                const message = dialog.message();
                await dialog.accept();
                return message;
            }), wand.click()]);
            checkTrue('CDN 与本地同时失败时仍提示排查方式', notice.includes('加载失败') && notice.includes('刷新页面'));
            check('资源失败期间不展示半初始化面板', await page.locator('.nvui-panel').count(), 0);
            check('资源失败由入口处理，无未捕获异常', errors.join(' | '), '');
            return;
        }
        await wand.getByText('连载中', { exact: true }).waitFor({ timeout: 5000 });
        if (mobile) await wand.tap();
        else await wand.press('Enter');
        await page.locator('.nvui-panel').waitFor({ state: 'visible', timeout: 5000 });
        if (mobile) {
            await page.evaluate(() => window.__host.setChat('手机连载', [
                { is_user: true, mes: '开始' }, { mes: '窄屏触控下载的正文🙂。' }
            ]));
            await page.locator('.nvui-bottom-nav-item[data-tab="file"]').tap();
            const downloadButton = page.locator('.nvui-panel-footer .is-primary');
            const [download] = await Promise.all([page.waitForEvent('download'), downloadButton.tap()]);
            const bytes = fs.readFileSync(await download.path());
            checkTrue('320px 窄屏触控可下载真实 UTF-8 文件', bytes.subarray(0, 3).equals(Buffer.from([239, 187, 191]))
                && bytes.toString('utf8').includes('窄屏触控下载的正文🙂。'));
            await page.emulateMedia({ reducedMotion: 'reduce', forcedColors: 'active' });
            await page.setViewportSize({ width: 568, height: 320 });
            await page.locator('.nvui-bottom-nav-item[data-tab="serial"]').tap();
            const bounds = await downloadButton.boundingBox();
            checkTrue('横屏 568×320 可达底部下载按钮', bounds && bounds.y >= 0 && bounds.y + bounds.height <= 320);
            await downloadButton.focus();
            checkTrue('减弱动效和强制颜色模式下仍可聚焦下载按钮',
                await downloadButton.evaluate((button) => document.activeElement === button && !button.disabled));
            check('窄屏与横屏流程无运行报错', errors.join(' | '), '');
            return;
        }
        const label = offline ? '离线回退' : 'CDN 加载';
        checkTrue(`${label}：键盘打开后收起魔法棒菜单`, !(await page.locator('#extensionsMenu').isVisible()));
        check(`${label}：尝试同版 CDN 的 JS 和 CSS`, cdnRequests.sort().join(','), assets.join(','));
        check(`${label}：本地资源请求`, localRequests.sort().join(','), offline ? assets.join(',') : '');
        check(`${label}：载入版本替换旧版全局 API`, await page.evaluate(() => globalThis.NVUI.version), version);
        check(`${label}：CSS 令牌与 JS 同版`, await page.locator('.nvui-panel').evaluate((el) =>
            getComputedStyle(el).getPropertyValue('--nvui-kit-version').trim()), version);

        // 其他扩展可在启动后重写全局 API，面板导出应继续使用自己的 Kit 实例。
        await page.evaluate(() => { globalThis.NVUI = { version: '2.3.0' }; });
        await page.locator('.nvui-panel-footer .is-primary').click();
        await page.locator('.nvui-toast').waitFor({ state: 'visible', timeout: 5000 });
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => document.activeElement.id === 'extensionsMenuButton', undefined, { timeout: 5000 });
        check(`${label}：菜单项隐藏时焦点归还魔法棒按钮`, await page.evaluate(() => document.activeElement.id), 'extensionsMenuButton');
        if (mode === 'cdn') {
            await checkChatWorkflow(page);
            await checkDownloadedNovel(page);
        }
        check(`${label}：模块启动和导出反馈无运行报错`, errors.join(' | '), '');
    } finally {
        failAssets?.();
        await context.close();
    }
}

(async function () {
    const browser = await playwright.chromium.launch({ executablePath, headless: true });
    try {
        /* ================= 桌面端 1280×900 ================= */
        const dctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
        const dpage = await dctx.newPage();
        const pageErrors = [];
        dpage.on('pageerror', (e) => pageErrors.push('desktop: ' + e.message));
        await dpage.goto('file:///' + harnessPath.replace(/\\/g, '/'), { waitUntil: 'load' });
        await dpage.waitForTimeout(300);

        console.log('=== ① AC-09 面板结构（未打开时已挂载）===');
        const st = await dpage.evaluate(() => window.__api.structure());
        checkTrue('载体 = dialog.nvui-tl', st.hasDialog);
        checkTrue('overlay.is-panel 是 dialog 直接子元素', st.overlayIsChild);
        checkTrue('.nvui-panel 是 overlay 直接子元素', st.panelIsChild);
        check('panel role=dialog', st.panelRole, 'dialog');
        check('panel aria-modal=true', st.ariaModal, 'true');
        check('面板标题', st.titleText, '小说连载阅读');
        checkTrue('面板根带 nvui-scope', st.scoped);
        check('全局唯一 overlay', st.singleOverlay, 1);
        check('底部按钮 = 关闭(ghost) + 导出整本 TXT(primary)',
            JSON.stringify(st.footerBtns),
            JSON.stringify([{ label: '关闭', variant: 'is-ghost' }, { label: '导出整本 TXT', variant: 'is-primary' }]));
        check('标题栏导出图标钮 aria-label', st.actionBtnLabel, '导出整本 TXT');
        check('标题栏关闭钮 aria-label', st.closeBtnLabel, '关闭面板');

        const before = await dpage.evaluate(() => window.__api.openState());
        checkTrue('初始未打开（dialog.open=false）', before.open === false);
        checkTrue('初始遮罩隐藏', before.hidden === true);

        console.log('\n=== ② 打开：非模态 show() + 焦点移入 ===');
        await dpage.evaluate(() => window.__api.open());
        await dpage.waitForTimeout(200);
        const opened = await dpage.evaluate(() => window.__api.openState());
        checkTrue('dialog.open=true', opened.open === true);
        checkTrue('非模态（:modal 不匹配）', opened.modal === false);
        checkTrue('遮罩显示', opened.hidden === false);
        checkTrue('打开后焦点移入面板', await dpage.evaluate(() => window.__api.activeInsidePanel()));
        checkTrue('打开后焦点落在激活分区内', await dpage.evaluate(() =>
            !!document.activeElement.closest('.nvui-tabpane.is-active')));

        console.log('\n=== ③ 内容排布（design.md §1.4）===');
        const heads = await dpage.evaluate(() => window.__api.headings());
        check('三个分区 heading 标题', heads.map((h) => h.title).join('|'), '连载设置|过滤设置|文件与导出');
        check('三个分区 heading 徽标版本', heads.map((h) => h.badge).join('|'), 'v2.3.3|v2.3.3|v2.3.3');
        checkTrue('heading 均带 FA 图标', heads.every((h) => h.icon));
        check('连载 pane 子元素顺序（heading→状态行→feature开关→3 折叠组）',
            (await dpage.evaluate(() => window.__api.serialChildren())).join('|'),
            'nvui-panel-heading|nvui-status-line novel-status-line|nvui-switch-row is-feature|nvui-acc|nvui-acc|nvui-acc');
        check('过滤 pane 子元素顺序（标题、会话设置、检测器、白名单、黑名单、预览）',
            (await dpage.evaluate(() => window.__api.filterChildren())).join('|'),
            'nvui-panel-heading|nvui-switch-row|nvui-acc|nvui-acc|nvui-acc|nvui-acc');
        check('文件 pane 子元素顺序（标题、命名、整本导出、范围导出）',
            (await dpage.evaluate(() => window.__api.fileChildren())).join('|'),
            'nvui-panel-heading|nvui-acc|nvui-acc|nvui-acc');

        const switches = await dpage.evaluate(() => window.__api.switchRows());
        check('开关行总数（连载总开关、缩进、主角对白、会话覆盖）', switches.length, 4);
        checkTrue('恰好 1 条 is-feature（Kit §12.8「最多 1 条」）', switches.filter((s) => s.feature).length === 1);
        checkTrue('feature 开关 label 包裹 input（整行可点）', switches.every((s) => s.wrapsInput));

        const accs = await dpage.evaluate(() => window.__api.accs());
        check('折叠组数量（连载 3 + 过滤 4 + 文件 3）', accs.length, 10);
        checkTrue('每个折叠组都有 summary（收起态唯一线索）', accs.every((a) => a.summary.length > 0));
        checkTrue('每个折叠组标题都带图标', accs.every((a) => a.hasIcon));
        check('默认全部收起（acc_open 为空）', await dpage.evaluate(() => window.__api.storedAccOpen()), '');
        checkTrue('默认 aria-expanded=false', accs.every((a) => a.aria === 'false'));

        console.log('\n=== ④ 分段控件（design.md §3.1 · AC-14 即改即存）===');
        const seg = await dpage.evaluate(() => window.__api.segState('novel-chapter-style'));
        check('章节格式 radiogroup', seg.role, 'radiogroup');
        check('章节格式 4 个选项', seg.count, 4);
        check('章节格式默认选中 numbered_floor', seg.active, 'numbered_floor');
        check('roving tabindex（仅选中项为 0）', seg.tabindex, '0,-1,-1,-1');
        check('aria-checked 同步', seg.checked, 'true,false,false,false');
        checkTrue('推荐项带徽标', seg.badge);
        await dpage.evaluate(() => window.__api.clickSegItem('novel-chapter-style', 'dialogue'));
        const seg2 = await dpage.evaluate(() => window.__api.segState('novel-chapter-style'));
        check('点击后选中 dialogue', seg2.active, 'dialogue');
        check('点击后 roving tabindex 跟随', seg2.tabindex, '-1,-1,-1,0');
        check('点击后 acc 摘要同步', await dpage.evaluate(() => window.__api.accSummary('章节格式')), '纯净戏剧体 (【角色名】)');
        check('点击后即改即存（save 被调）', (await dpage.evaluate(() => window.__api.savedCount())) > 0, true);
        check('settings.chapter_style 已写入', await dpage.evaluate(() => window.__api.settings().chapter_style), 'dialogue');
        await dpage.evaluate(() => window.__api.pressSegArrow('novel-chapter-style', 'ArrowUp'));
        check('方向键 ArrowUp 回移一项', (await dpage.evaluate(() => window.__api.segState('novel-chapter-style'))).active, 'separator');

        const naming = await dpage.evaluate(() => window.__api.segState('novel-naming-rule'));
        check('文件命名 2 个选项', naming.count, 2);
        check('文件命名默认 char_chat', naming.active, 'char_chat');

        console.log('\n=== ⑤ 标签字段（design.md §3.2）===');
        const inc = await dpage.evaluate(() => window.__api.fieldState('novel-include-tags'));
        checkTrue('白名单有可见 label', inc.hasLabel);
        check('白名单 label 文案', inc.labelText, '正文白名单');
        checkTrue('白名单输入框全宽', inc.fullWidth);
        await dpage.evaluate(() => window.__api.setField('novel-include-tags', 'story'));
        check('白名单 change 后摘要同步', await dpage.evaluate(() => window.__api.accSummary('正文白名单')), 'story');
        check('白名单 settings 写入', await dpage.evaluate(() => window.__api.settings().include_tags), 'story');
        await dpage.evaluate(() => window.__api.setField('novel-exclude-tags', 'ooc'));
        check('黑名单摘要 = N 个标签', await dpage.evaluate(() => window.__api.accSummary('排除黑名单')), '1 个标签');
        await dpage.evaluate(() => window.__api.resetDefaultTags());
        check('恢复默认后黑名单回到 DEFAULT_SETTINGS',
            await dpage.evaluate(() => window.__api.settings().exclude_tags),
            'status,memory,details,variables,analysis,ooc,note,draft,system,log');
        check('恢复默认后摘要 = 10 个标签', await dpage.evaluate(() => window.__api.accSummary('排除黑名单')), '10 个标签');

        console.log('\n=== ⑥ AC-10 标签同步（点击 / 方向键 / 不重建 DOM）===');
        check('3 个 tab', await dpage.evaluate(() => window.__api.tabKeys()), 'serial,filter,file');
        check('3 个 pane', await dpage.evaluate(() => window.__api.paneKeys()), 'serial,filter,file');
        check('初始激活 serial', await dpage.evaluate(() => window.__api.activeTab()), 'serial');
        check('初始 pane serial', await dpage.evaluate(() => window.__api.activePane()), 'serial');
        await dpage.evaluate(() => window.__api.captureNode());
        await dpage.evaluate(() => window.__api.setField('novel-include-tags', 'story, response'));
        await dpage.evaluate(() => window.__api.clickTab('file'));
        await dpage.waitForTimeout(80);
        check('点击切到 file（tab）', await dpage.evaluate(() => window.__api.activeTab()), 'file');
        check('点击切到 file（pane）', await dpage.evaluate(() => window.__api.activePane()), 'file');
        check('tab aria-selected/tabindex 同步',
            await dpage.evaluate(() => window.__api.tabAria()), 'serial:false:-1|filter:false:-1|file:true:0');
        check('底部导航 is-active/aria-current 同步',
            await dpage.evaluate(() => window.__api.bottomNavAria()), '0:-|0:-|1:page');
        const ident = await dpage.evaluate(() => window.__api.nodeIdentity());
        checkTrue('切 tab 往返后仍是同一 DOM 节点（未重建）', ident.same);
        check('切 tab 往返后输入内容完好', ident.value, 'story, response');
        await dpage.evaluate(() => window.__api.clickTab('filter'));
        await dpage.evaluate(() => window.__api.focusTab('filter'));
        await dpage.evaluate(() => window.__api.pressArrowOnTab('filter', 'ArrowRight'));
        await dpage.waitForTimeout(80);
        check('tabs 方向键 ArrowRight 切到 file', await dpage.evaluate(() => window.__api.activeTab()), 'file');
        check('方向键同步焦点到 file 标签', await dpage.evaluate(() => document.activeElement.dataset.tab), 'file');
        await dpage.evaluate(() => window.__api.clickBottomNav(0));
        await dpage.waitForTimeout(80);
        check('底部导航点击切到 serial', await dpage.evaluate(() => window.__api.activePane()), 'serial');

        console.log('\n=== ⑥.5 v2.1.1 宿主层级竞争回归（酒馆 #sheld z-30 遮挡 + elementFromPoint + 真实鼠标点击）===');
        // 2026-10-20 实机冒烟确诊：非模态 dialog.show() 不进浏览器 top layer（只有 showModal() 进，
        // 但其 inert 会废掉宿主交互），载体此无 z-index 时被酒馆 #sheld（position:absolute;
        // z-index:30，聊天容器）整块盖住，真实鼠标点击被 .mes 拦截。沙盒无宿主层级竞争，集体失明。
        // 此处页内复刻该遮挡物，用 elementFromPoint + dpage.mouse 真实点击双重断言。
        await dpage.evaluate(() => {
            const sheld = document.createElement('div');
            sheld.id = 'sheld';
            sheld.style.cssText = 'position:absolute; inset:0; z-index:30; background:rgba(0,0,0,.02);';
            document.body.appendChild(sheld);
        });
        await dpage.waitForTimeout(50);
        const sheldHit = await dpage.evaluate(() => {
            const tab = document.querySelector('.nvui-tab');
            const r = tab.getBoundingClientRect();
            const el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
            return {
                inPanel: !!el && !!el.closest('.nvui-panel'),
                carrierZ: getComputedStyle(document.querySelector('dialog.nvui-tl')).zIndex
            };
        });
        checkTrue('宿主 z-30 全屏遮挡物下 elementFromPoint 仍命中面板内元素', sheldHit.inPanel);
        check('载体 computed z-index = 1000000（--nvui-z-layer 档位）', sheldHit.carrierZ, '1000000');
        const tabBox = await dpage.evaluate(() => {
            const t = document.querySelectorAll('.nvui-tab')[2]; // file
            const r = t.getBoundingClientRect();
            return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        });
        await dpage.mouse.click(tabBox.x, tabBox.y); // 真实鼠标点击：被遮挡时会落到 #sheld 上、 pane 不切换
        await dpage.waitForTimeout(80);
        check('宿主 z-30 遮挡物下真实鼠标点击 tab 仍切 pane', await dpage.evaluate(() => window.__api.activePane()), 'file');
        await dpage.evaluate(() => { const s = document.getElementById('sheld'); if (s) s.remove(); });
        await dpage.evaluate(() => window.__api.clickTab('serial'));
        await dpage.waitForTimeout(50);

        console.log('\n=== ⑥.6 v2.2.0 会话标签检测器（扫描 / 一键增删 / 互斥 / 签名守门）===');
        // 2026-10-20 用户反馈「各种奇怪标签手写容易打错，手机端非常不方便」→ 恢复 v1.x 检测器：
        // bootstrap 聊天含 status（默认黑名单命中）/ story（自定义）/ thinking（辅助）/ note（默认黑名单命中）
        await dpage.evaluate(() => window.__api.setField('novel-include-tags', '')); // 脱离 ⑤⑥ 段残留状态
        await dpage.evaluate(() => window.__api.clickTab('filter'));
        await dpage.evaluate(() => window.__api.clickAcc('会话标签检测器'));
        await dpage.waitForTimeout(60);
        await dpage.evaluate(() => window.__api.refresh()); // 走生产同链：refreshStatus → applyNovelUIRefresh → chips 重渲染 + 摘要同步
        const chips0 = await dpage.evaluate(() => window.__api.chips());
        check('扫描出 4 个自定义标签（次数相同按字母序）', chips0.map((c) => c.tag).join(','), 'note,status,story,thinking');
        check('chip 展示标签名与命中次数', chips0.map((c) => c.name + c.count).join(','), 'note×1,status×1,story×1,thinking×1');
        check('thinking 打「自动」徽标（引擎已自动剔除）', chips0.find((c) => c.tag === 'thinking').auto, true);
        check('story 不打「自动」徽标', chips0.find((c) => c.tag === 'story').auto, false);
        check('status 初始命中默认黑名单', chips0.find((c) => c.tag === 'status').blackOn, true);
        check('story 初始不在任何名单', chips0.find((c) => c.tag === 'story').whiteOn === false && chips0.find((c) => c.tag === 'story').blackOn === false, true);
        check('激活态 aria-pressed 同步', chips0.find((c) => c.tag === 'status').blackPressed, 'true');
        check('检测器 acc 摘要 = 扫描出的标签数', await dpage.evaluate(() => window.__api.accSummary('会话标签检测器')), '4 个标签');

        await dpage.evaluate(() => window.__api.clickChipBtn('story', 'include'));
        const chipsW = await dpage.evaluate(() => window.__api.chips());
        check('点「白」后 chip 白钮激活', chipsW.find((c) => c.tag === 'story').whiteOn, true);
        check('点「白」后 aria-pressed=true', chipsW.find((c) => c.tag === 'story').whitePressed, 'true');
        check('settings.include_tags 写入', await dpage.evaluate(() => window.__api.settings().include_tags), 'story');
        check('白名单输入框实时同步', await dpage.evaluate(() => document.getElementById('novel-include-tags').value), 'story');
        check('白名单 acc 摘要同步', await dpage.evaluate(() => window.__api.accSummary('正文白名单')), 'story');

        await dpage.evaluate(() => window.__api.clickChipBtn('story', 'exclude'));
        const chipsB = await dpage.evaluate(() => window.__api.chips());
        check('互斥：加黑后白钮熄灭', chipsB.find((c) => c.tag === 'story').whiteOn, false);
        check('互斥：加黑后黑钮激活', chipsB.find((c) => c.tag === 'story').blackOn, true);
        check('互斥：settings.include_tags 已移除 story', await dpage.evaluate(() => window.__api.settings().include_tags), '');
        // 名单经 parseTagList 归一后以 ', ' 连接（与 v1.x toggleTagInList 同格式）
        check('互斥：settings.exclude_tags 追加 story', await dpage.evaluate(() => window.__api.settings().exclude_tags),
            'status, memory, details, variables, analysis, ooc, note, draft, system, log, story');

        await dpage.evaluate(() => window.__api.clickChipBtn('story', 'exclude'));
        check('再点「黑」取消', (await dpage.evaluate(() => window.__api.chips())).find((c) => c.tag === 'story').blackOn, false);

        await dpage.evaluate(() => window.__api.clickChipBtn('status', 'include'));
        const chipsS = await dpage.evaluate(() => window.__api.chips());
        check('反向互斥：status 加白后自动移出黑名单', chipsS.find((c) => c.tag === 'status').blackOn, false);
        check('反向互斥：settings.exclude_tags 移除 status', await dpage.evaluate(() => window.__api.settings().exclude_tags),
            'memory, details, variables, analysis, ooc, note, draft, system, log');

        // 渲染签名守门：扫描结果与名单均未变时 refresh 不得重建 DOM（否则用户连点会被打断）
        await dpage.evaluate(() => window.__api.captureChip('status'));
        await dpage.evaluate(() => window.__api.refresh());
        checkTrue('无变化时 refresh 不重建 chips（节点同一性）', (await dpage.evaluate(() => window.__api.chipIdentity('status'))).same);
        // 还原干净名单，避免污染 ⑩ 的 0 章用例与 ⑪ 导出
        await dpage.evaluate(() => window.__api.setField('novel-include-tags', ''));
        await dpage.evaluate(() => window.__api.resetDefaultTags());
        await dpage.evaluate(() => window.__api.clickAcc('会话标签检测器')); // 收起，避免影响 ⑧ 开合持久化断言

        console.log('\n=== ⑦ AC-11 焦点（陷阱 + 归还）===');
        await dpage.evaluate(() => window.__api.focusOpener());
        await dpage.evaluate(() => window.__api.open());
        await dpage.waitForTimeout(150);
        checkTrue('重新打开后焦点移入面板', await dpage.evaluate(() => window.__api.activeInsidePanel()));
        await dpage.evaluate(() => window.__api.focusLast());
        await dpage.evaluate(() => window.__api.pressTab(false));
        checkTrue('Tab 从最后一个循环回第一个（不逃逸）', await dpage.evaluate(() => window.__api.activeInsidePanel()));
        await dpage.evaluate(() => window.__api.focusFirst());
        await dpage.evaluate(() => window.__api.pressTab(true));
        checkTrue('Shift+Tab 从第一个循环回最后一个（不逃逸）', await dpage.evaluate(() => window.__api.activeInsidePanel()));
        check('面板内可见可聚焦控件数 ≥ 10', (await dpage.evaluate(() => window.__api.focusableCount())) >= 10, true);

        console.log('\n=== ⑧ AC-13 开合持久化 ===');
        await dpage.evaluate(() => window.__api.clickAcc('章节格式'));
        check('点击后展开', await dpage.evaluate(() => window.__api.accOpen('章节格式')), true);
        check('展开后 aria-expanded=true',
            (await dpage.evaluate(() => window.__api.accs())).find((a) => a.title === '章节格式').aria, 'true');
        check('开合写入 settings.acc_open', await dpage.evaluate(() => window.__api.storedAccOpen()), 'style');
        check('开合落盘（save 被调）', (await dpage.evaluate(() => window.__api.savedCount())) > 0, true);
        await dpage.evaluate(() => window.__api.close());
        await dpage.waitForTimeout(350);
        await dpage.evaluate(() => window.__api.open());
        await dpage.waitForTimeout(120);
        check('重开后恢复上次展开（章节格式）', await dpage.evaluate(() => window.__api.accOpen('章节格式')), true);
        check('未被记住的分组仍收起', await dpage.evaluate(() => window.__api.accOpen('主角对白')), false);

        console.log('\n=== ⑨ AC-12 关闭四路 + 焦点归还 + 防误触守卫 ===');
        await dpage.evaluate(() => window.__api.pressEscape());
        checkTrue('Esc 后进入退场（is-closing）', (await dpage.evaluate(() => window.__api.openState())).closing === true);
        await dpage.waitForTimeout(350);
        let os1 = await dpage.evaluate(() => window.__api.openState());
        checkTrue('Esc 退场后隐藏', os1.hidden === true && os1.open === false);
        check('关闭后焦点归还触发元素（__opener）', await dpage.evaluate(() => window.__api.activeDesc()).then((d) => d.split('/')[0]), '__opener');

        await dpage.evaluate(() => window.__api.open());
        await dpage.waitForTimeout(150);
        await dpage.evaluate(() => window.__api.clickCloseBtn());
        await dpage.waitForTimeout(350);
        checkTrue('关闭钮可关', (await dpage.evaluate(() => window.__api.openState())).hidden === true);

        await dpage.evaluate(() => window.__api.open());
        await dpage.waitForTimeout(150);
        await dpage.evaluate(() => window.__api.clickGhostClose());
        await dpage.waitForTimeout(350);
        checkTrue('ghost 关闭钮可关', (await dpage.evaluate(() => window.__api.openState())).hidden === true);

        await dpage.evaluate(() => window.__api.open());
        await dpage.waitForTimeout(500);
        await dpage.evaluate(() => window.__api.clickOverlay());
        await dpage.waitForTimeout(350);
        checkTrue('点遮罩可关', (await dpage.evaluate(() => window.__api.openState())).hidden === true);

        await dpage.evaluate(() => window.__api.open());
        await dpage.evaluate(() => window.__api.clickOverlay());
        checkTrue('打开后 400ms 内的遮罩点击被守卫忽略（移动端防误触）',
            (await dpage.evaluate(() => window.__api.openState())).hidden === false);
        await dpage.waitForTimeout(500);
        await dpage.evaluate(() => window.__api.clickOverlay());
        await dpage.waitForTimeout(350);
        checkTrue('守卫窗口过后遮罩点击生效', (await dpage.evaluate(() => window.__api.openState())).hidden === true);

        console.log('\n=== ⑩ AC-15 状态行四态 + 切聊天重算 ===');
        await dpage.evaluate(() => window.__api.open());
        await dpage.evaluate(() => window.__api.setChat([
            { is_user: true, name: '你', mes: '我们该出发了。' },
            { is_user: false, name: '艾莉丝', mes: '清晨的微风穿过树林。' },
            { is_user: false, name: '艾莉丝', mes: '远处的钟声敲了七下。' }
        ]));
        await dpage.evaluate(() => window.__api.refresh());
        let ss = await dpage.evaluate(() => window.__api.serialStatus());
        check('有章节：书稿名 + 第 N 章', ss.text + ' / ' + ss.meta, '当前书稿《艾莉丝 - 远征探索》 / 第 2 章');
        await dpage.evaluate(() => window.__api.setChat([]));
        await dpage.evaluate(() => window.__api.refresh());
        ss = await dpage.evaluate(() => window.__api.serialStatus());
        check('空聊天：尚未开始', ss.text, '尚未开始：发出第一句消息后，角色问候语将作为第 1 章入书');
        await dpage.evaluate(() => window.__api.setChat([{ is_user: false, name: '艾莉丝', mes: '你好呀。' }]));
        await dpage.evaluate(() => window.__api.refresh());
        ss = await dpage.evaluate(() => window.__api.serialStatus());
        check('仅有问候语（无用户消息）：尚未开始', ss.text, '尚未开始：发出第一句消息后，角色问候语将作为第 1 章入书');
        await dpage.evaluate(() => window.__api.setChat([
            { is_user: true, name: '你', mes: '在吗' },
            { is_user: false, name: '艾莉丝', mes: '<status>HP: 1/1</status>' }
        ]));
        await dpage.evaluate(() => window.__api.refresh());
        ss = await dpage.evaluate(() => window.__api.serialStatus());
        check('有用户消息但 0 章：提示检查过滤', ss.text,
            '没有可导出的正文。请检查「过滤」页的当前规则。');
        await dpage.evaluate(() => window.__api.setEnabled(false));
        await dpage.evaluate(() => window.__api.refresh());
        ss = await dpage.evaluate(() => window.__api.serialStatus());
        check('关闭连载：文案切换', ss.text, '连载状态已关闭，仍可导出当前会话。');
        await dpage.evaluate(() => window.__api.setEnabled(true));
        await dpage.evaluate(() => window.__api.refresh());

        console.log('\n=== ⑪ AC-08 导出反馈（Blob / 状态行 / toast / 0 章不下载）===');
        await dpage.evaluate(() => window.__api.setChat([
            { is_user: true, name: '你', mes: '我们该出发了。' },
            { is_user: false, name: '艾莉丝', mes: '清晨的微风穿过树林，艾莉丝背上行囊。' },
            { is_user: false, name: '艾莉丝', mes: '远处的钟声敲了七下。' }
        ]));
        await dpage.evaluate(() => window.__api.clickSegItem('novel-chapter-style', 'numbered_floor'));
        await dpage.evaluate(() => window.__api.runExport());
        const dls = await dpage.evaluate(() => window.__api.downloads());
        check('导出触发一次下载', dls.length, 1);
        check('下载文件名遵循命名规则', dls[0] && dls[0].name, '艾莉丝 - 远征探索.txt');
        const blobs = await dpage.evaluate(() => window.__api.blobTexts());
        checkTrue('导出内容带 UTF-8 BOM', blobs[0] && blobs[0].charCodeAt(0) === 0xFEFF);
        checkTrue('章节标题遵循 chapter_style（numbered_floor）',
            blobs[0] && blobs[0].indexOf('第 1 章 · 艾莉丝 (原楼层: 2)') >= 0);
        let es = await dpage.evaluate(() => window.__api.exportStatus());
        checkTrue('导出状态行切 is-success', es.success === true);
        checkTrue('导出状态行显示今天时间', /^今天 \d{2}:\d{2}$/.test(es.meta));
        check('导出状态行文件信息', es.file, '艾莉丝 - 远征探索.txt · 共 2 章');
        check('导出 acc 摘要同步', await dpage.evaluate(() => window.__api.accSummary('导出整本 TXT')).then((s) => /^今天 \d{2}:\d{2} · 第 2 章$/.test(s)), true);
        check('弹出 1 次性成功 toast', await dpage.evaluate(() => window.__api.toastCount('success')), 1);
        checkTrue('toast role=status', (await dpage.evaluate(() => window.__api.toastRole())) === 'status');
        checkTrue('toast 明确下载已发起，并含书名与章数',
            (await dpage.evaluate(() => window.__api.toastText())).includes('已发起下载《艾莉丝 - 远征探索》共 2 章'));

        await dpage.evaluate(() => window.__api.setChat([{ is_user: false, name: '艾莉丝', mes: '只有问候语。' }]));
        await dpage.evaluate(() => window.__api.runExport());
        const dls2 = await dpage.evaluate(() => window.__api.downloads());
        check('0 章时不产生新下载', dls2.length, 1);
        check('0 章时弹出警告 toast', await dpage.evaluate(() => window.__api.toastCount('warn')), 1);
        es = await dpage.evaluate(() => window.__api.exportStatus());
        checkTrue('0 章导出不清空状态行（保持上次成功记录）', es.success === true && es.file === '艾莉丝 - 远征探索.txt · 共 2 章');

        console.log('\n=== ⑫ AC-16 魔法棒入口 ===');
        check('菜单项注入成功', await dpage.evaluate(() => window.__api.injectWand()), true);
        const wand = await dpage.evaluate(() => window.__api.wand());
        check('菜单项 role=button', wand.role, 'button');
        check('菜单项 tabindex=0（键盘可达）', wand.tabindex, '0');
        check('菜单项图标 fa-book-bookmark', wand.icon, 'fa-solid fa-book-bookmark extensionsMenuExtensionButton');
        check('菜单项文案', wand.label, '小说连载阅读');
        check('副标：连载中', wand.stateText, '连载中');
        checkTrue('副标 is-on', wand.stateOn);
        await dpage.evaluate(() => window.__api.setEnabled(false));
        const wand2 = await dpage.evaluate(() => window.__api.wand());
        check('关闭连载后副标：已关闭', wand2.stateText, '已关闭');
        checkTrue('关闭连载后副标无 is-on', wand2.stateOn === false);
        await dpage.evaluate(() => window.__api.setEnabled(true));
        await dpage.evaluate(() => window.__api.close());
        await dpage.waitForTimeout(350);
        await dpage.evaluate(() => window.__api.clickWand());
        await dpage.waitForTimeout(200);
        checkTrue('点击魔法棒项打开面板', (await dpage.evaluate(() => window.__api.openState())).hidden === false);

        check('桌面端 tabs 常显 / 底部导航隐藏', JSON.stringify(await dpage.evaluate(() => window.__api.navDisplay())),
            JSON.stringify({ tabs: 'flex', bottomNav: 'none' }));

        check('桌面端全程无运行报错', pageErrors.length === 0 ? 'none' : pageErrors.join(' | '), 'none');
        await dctx.close();

        /* ================= 移动端 390×844 ================= */
        const mctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
        const mpage = await mctx.newPage();
        const mobileErrors = [];
        mpage.on('pageerror', (e) => mobileErrors.push('mobile: ' + e.message));
        await mpage.goto('file:///' + harnessPath.replace(/\\/g, '/'), { waitUntil: 'load' });
        await mpage.waitForTimeout(300);

        console.log('\n=== ⑬ 移动端（≤600px 底部抽屉）===');
        await mpage.evaluate(() => window.__api.open());
        await mpage.waitForTimeout(200);
        const mnav = await mpage.evaluate(() => window.__api.navDisplay());
        check('手机端 tabs 隐藏 / 底部导航常显', JSON.stringify(mnav), JSON.stringify({ tabs: 'none', bottomNav: 'flex' }));
        const mrect = await mpage.evaluate(() => {
            const p = document.querySelector('.nvui-panel').getBoundingClientRect();
            return { w: Math.round(p.width), top: Math.round(p.top) };
        });
        checkTrue('手机端面板贴底通栏（宽度≈视口宽）', mrect.w >= 375 && mrect.w <= 390);
        checkTrue('手机端面板顶部在视口内（底部抽屉）', mrect.top > 0);
        await mpage.evaluate(() => window.__api.clickBottomNav(1));
        await mpage.waitForTimeout(80);
        check('底部导航点击切到过滤 pane', await mpage.evaluate(() => window.__api.activePane()), 'filter');
        check('底部导航 aria-current 同步', await mpage.evaluate(() => window.__api.bottomNavAria()), '0:-|1:page|0:-');
        await mpage.locator('.nvui-bottom-nav-item[data-tab="filter"]').press('ArrowRight');
        check('手机底部导航方向键切换并移动焦点', await mpage.evaluate(() =>
            [window.__api.activePane(), document.activeElement.dataset.tab].join(',')), 'file,file');
        await mpage.evaluate(() => window.__api.clickBottomNav(1));

        /* ---- v2.2.0 检测器移动端：触屏目标 + 换行 + 真实 tap ---- */
        await mpage.evaluate(() => window.__api.clickAcc('会话标签检测器'));
        await mpage.waitForTimeout(60);
        const mbox = await mpage.evaluate(() => window.__api.chipsBox());
        check('chips 容器 flex-wrap=wrap', mbox.wrap, 'wrap');
        checkTrue('chips 容器限高滚动（overflow-y=auto）', mbox.overflow === 'auto');
        checkTrue('窄屏 chips 换行成多行', (await mpage.evaluate(() => window.__api.chipsWrapRows())) >= 2);
        const mrect2 = await mpage.evaluate(() => window.__api.chipBtnRect('story', 'include'));
        checkTrue('chip 钮触屏高度 ≥ 26px（可点）', mrect2.h >= 26);
        checkTrue('chip 钮触屏宽度 ≥ 28px（可点）', mrect2.w >= 28);
        await mpage.touchscreen.tap(mrect2.x, mrect2.y); // 真实触屏点击
        await mpage.waitForTimeout(80);
        check('触屏点「白」入白名单', await mpage.evaluate(() => window.__api.settings().include_tags), 'story');
        await mpage.evaluate(() => window.__api.clickAcc('过滤预览'));
        const previewView = mpage.getByRole('combobox', { name: '预览内容' });
        await previewView.selectOption('chapter');
        checkTrue('手机预览可切换到入书正文', await mpage.locator('.novel-preview [data-kind="chapter"]').isVisible());
        checkTrue('手机切换后隐藏原文列', !(await mpage.locator('.novel-preview [data-kind="source"]').isVisible()));

        check('移动端全程无运行报错', mobileErrors.length === 0 ? 'none' : mobileErrors.join(' | '), 'none');
        await mctx.close();

        console.log('\n=== ⑭ 真实模块启动：同版 CDN 与离线资源 ===');
        await checkAssetStartup(browser, 'cdn');
        await checkAssetStartup(browser, 'offline');
        await checkAssetStartup(browser, 'failed');
        await checkAssetStartup(browser, 'mobile');
    } finally {
        await browser.close();
        try { fs.unlinkSync(harnessPath); } catch (e) { /* 忽略 */ }
    }

    console.log(`\nMVP 面板测试结果: 通过: ${pass}, 失败: ${fail}`);
    if (fail > 0) {
        console.error('失败用例：' + failList.join('；'));
        process.exit(1);
    }
    console.log('面板结构、标签同步、焦点、关闭、开合持久化、状态行、导出反馈、会话标签检测器、魔法棒入口全部符合预期');
})().catch((e) => {
    console.error('[FAIL] 测试执行异常：' + (e && e.stack || e));
    process.exit(1);
});
