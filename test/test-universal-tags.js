/**
 * 通用全标签清洗引擎回归测试（v2.0.0 起改为「抽真源码」模式）
 * 运行方式: node test/test-universal-tags.js
 *
 * v1.x 本文件维护着 cleanNovelTextUniversal 手抄副本；v2.0.0 重写为抽取模式：
 * 直接抽取 index.js 中 INLINE_TAGS / DEFAULT_SETTINGS / parseTagList / cleanNovelText
 * 的真实定义执行，锁死线上引擎行为（任意自定义无头标签、思维链变体、三态黑名单）。
 */

const fs = require('fs');
const path = require('path');

const INDEX_PATH = path.join(__dirname, '..', 'index.js');
const src = fs.readFileSync(INDEX_PATH, 'utf8');

function extract(name, re) {
    const m = src.match(re);
    if (!m) {
        console.error(`[FAIL] index.js 中未找到 ${name} 定义（v2.0.0 重构是否漏搬引擎？）`);
        process.exit(1);
    }
    return m[0];
}

const ENGINE = [
    extract('INLINE_TAGS', /const INLINE_TAGS = new Set\([^;]*\);/),
    extract('AUX_WORDS', /const AUX_WORDS = new Set\([^;]*\);/),
    extract('isAuxiliaryTag', /function isAuxiliaryTag\(tagName\) \{[\s\S]*?\n\}/),
    extract('DEFAULT_SETTINGS', /const DEFAULT_SETTINGS = \{[\s\S]*?\n\};/),
    extract('parseTagList', /function parseTagList\(str\) \{[\s\S]*?\n\}/),
    extract('decodeEscapedTagMarkup', /function decodeEscapedTagMarkup\(source\) \{[\s\S]*?\n\}/),
    extract('cleanNovelText', /function cleanNovelText\(rawText, settings = \{\}\) \{[\s\S]*?\n\}/)
].join('\n\n');

const { cleanNovelText } = new Function(ENGINE + '\nreturn { cleanNovelText };')();

// 自动化测试集
const cases = [
    {
        name: '测试1: 任意自定义标签孤立闭合（如 </custom_logic~>），无需手动配置',
        input: '这是前置逻辑推导过程...\n角色心境分析...\n</custom_logic~>\n第一章 启程\n少年走在青石街道上。',
        expected: '　　第一章 启程\n\n　　少年走在青石街道上。'
    },
    {
        name: '测试2: 冒号命名的特殊标签（如 </agent:cot>）',
        input: '思考当前任务...\n</agent:cot>\n微风吹拂。',
        expected: '　　微风吹拂。'
    },
    {
        name: '测试3: 带有空格的闭合标签（如 </ think_fox~ >）',
        input: '思考中...\n</ think_fox~ >\n窗外下着小雨。',
        expected: '　　窗外下着小雨。'
    },
    {
        name: '测试4: 多层嵌套或连续无头标签（如 </scratchpad> 后跟 </plan>）',
        input: '草稿分析1...\n</scratchpad>\n剧情步骤2...\n</plan>\n他握紧了手中的剑。',
        expected: '　　他握紧了手中的剑。'
    },
    {
        name: '测试5: 黑名单标签末尾未闭合（如最后附带 <status>HP:100 但没有 </status>）',
        input: '正文内容第一段。\n正文内容第二段。\n<status>\nHP: 100\nMP: 50',
        settings: { exclude_tags: '<status>' },
        expected: '　　正文内容第一段。\n\n　　正文内容第二段。'
    },
    {
        name: '测试6: 带有属性的成对排除标签（如 <details type="memory" version="1.0">...</details>）',
        input: '<details type="memory" version="1.0">记忆碎片内容</details>\n这是真正的小说正文。',
        settings: { exclude_tags: '<details>' },
        expected: '　　这是真正的小说正文。'
    },
    {
        name: '测试7: 普通正文内含合法标签不被误伤（如 <b>加粗</b> 与 <i>斜体</i>）',
        input: '他大喊一声：<b>快走！</b>随后冲入<i>暴风雨</i>中。',
        expected: '　　他大喊一声：快走！随后冲入暴风雨中。'
    },
    {
        name: '测试8: HTML 隐藏注释过滤（如 <!-- Lorebook: 世界观提示 -->）',
        input: '<!-- [Lorebook: 艾莉丝对主角的好感度+10] -->\n艾莉丝微笑着递来一杯热茶。<!-- 隐藏心理描写 -->',
        expected: '　　艾莉丝微笑着递来一杯热茶。'
    },
    {
        name: '测试9: Markdown 表情图片与 img 标签过滤',
        input: '艾莉丝露出了笑容。![微笑表情](https://example.com/smile.png)\n<img src="avatar.jpg" alt="头像" />“今天天气真好呀。”',
        expected: '　　艾莉丝露出了笑容。\n\n　　“今天天气真好呀。”'
    },
    {
        name: '测试10: max_tokens 截断导致末尾未闭合的思考链（如 <think>正在分析...）',
        input: '艾莉丝叹了一口气。<think>正在构思下一步行动，但是突然被截断了',
        expected: '　　艾莉丝叹了一口气。'
    },
    {
        name: '测试11: 白名单命中多个标签块时按序拼接（parseTagList 真实参与）',
        input: '<story>第一段故事。</story><ooc>旁注</ooc><story>第二段故事。</story>',
        settings: { include_tags: 'story', exclude_tags: '' },
        expected: '　　第一段故事。\n\n　　第二段故事。'
    },
    {
        name: '测试12: 白名单未命中任何块时保留全文，不得静默清空（AC-05）',
        input: '没有任何指定标签的普通正文。',
        settings: { include_tags: 'story' },
        expected: '　　没有任何指定标签的普通正文。'
    },
    {
        name: '测试13: 标签名含 plan 子串的正文标签不被思维链误删（如 <planets>）',
        input: '<planets>行星列表如下</planets>他从不说谎。',
        expected: '　　行星列表如下他从不说谎。'
    },
    {
        name: '测试14: 末尾未闭合但非辅助标签不截断（如 <airplane>，旧实现会砍掉其后全部正文）',
        input: '他打开了舱门。<airplane>机型：AX-9',
        expected: '　　他打开了舱门。机型：AX-9'
    },
    {
        name: '测试15: 分隔变体思维链照常剔除（如 <my_cot_2>，防止精确名单收得过窄）',
        input: '<my_cot_2>内部推理过程</my_cot_2>正文保留。',
        expected: '　　正文保留。'
    },
    {
        name: '黑名单仅匹配完整标签名，保留同前缀的正文',
        input: '前文。<statusStory>保留这一段</statusStory><status>状态信息</status>后文。',
        expected: '　　前文。保留这一段后文。'
    },
    {
        name: '自闭合的黑名单和思考标签保留后续正文',
        input: '前文。<think/><status />后文。',
        expected: '　　前文。后文。'
    },
    {
        name: '不同白名单标签的正文按原文顺序拼接',
        input: '<scene>第一段。</scene><story>第二段。</story><scene>第三段。</scene>',
        settings: { include_tags: 'story, scene' },
        expected: '　　第一段。\n\n　　第二段。\n\n　　第三段。'
    },
    {
        name: '白名单标签与同前缀正文标签严格区分',
        input: '<storyNote>旁注</storyNote><story>正文</story>',
        settings: { include_tags: 'story' },
        expected: '　　正文'
    },
    {
        name: 'BBI 图片标记和提示词从 TXT 去除，保留前后的正文',
        input: '她停下脚步。<bbi_image>1girl, rain > night\r\n远处有灯光。',
        expected: '　　她停下脚步。\n\n　　远处有灯光。'
    },
    {
        name: '黑名单同名嵌套保护块前后的正文',
        input: '开头<status>外<status>内</status>外</status>结尾',
        expected: '　　开头结尾'
    },
    {
        name: '同名和异名白名单嵌套只收录一次',
        input: '<story>前<scene>内<story>核心</story></scene>后</story>',
        settings: { include_tags: 'story,scene' },
        expected: '　　前内核心后'
    },
    {
        name: '排除块内的白名单不能使状态或思考过程入书',
        input: '<think><story>思考过程</story></think><status label="HP > 100"><story>内部状态</story></status><story>正文</story>',
        settings: { include_tags: 'story' },
        expected: '　　正文'
    },
    {
        name: '旧式换行和粘贴的空字节不会影响段落',
        input: '一\r二\r\n三\u0000四\u2028五',
        expected: '　　一\n\n　　二\n\n　　三四\n\n　　五'
    },
    {
        name: '图片链接中的括号和标题不会残留到正文',
        input: '前![说明](a(b).png "图片标题")后',
        expected: '　　前后'
    },
    {
        name: '属性中的大于号和脚本内的伪闭标签不会污染或截断正文',
        input: '前<script>const tag = "</story>";</script><span title="A > B">中</span>后',
        expected: '　　前中后'
    },
    {
        name: 'HTML 实体转义的正文标签可正常进入白名单提取',
        input: '&lt;prex&gt;审稿报告&lt;/prex&gt;&lt;content&gt;&lt;maintext&gt;&lt;game&gt;正文内容&lt;/game&gt;&lt;/maintext&gt;&lt;/content&gt;',
        settings: { include_tags: 'game' },
        expected: '　　正文内容'
    },
    {
        name: '转义后的辅助标签内部白名单不得入书',
        input: '&lt;think&gt;&lt;story&gt;思考过程&lt;/story&gt;&lt;/think&gt;&lt;status&gt;状态&lt;/status&gt;&lt;story&gt;正文&lt;/story&gt;',
        settings: { include_tags: 'story' },
        expected: '　　正文'
    },
    {
        name: '转义后的自定义黑名单标签可完整剔除',
        input: '&lt;prex&gt;审稿报告&lt;/prex&gt;&lt;content&gt;&lt;maintext&gt;&lt;game&gt;正文内容&lt;/game&gt;&lt;/maintext&gt;&lt;/content&gt;',
        settings: { exclude_tags: 'prex' },
        expected: '　　正文内容'
    },
    {
        name: 'JSON 转义的闭标签与普通开标签可配对剔除',
        input: '<think>思考过程<\\/think>正文保留。',
        expected: '　　正文保留。'
    },
    {
        name: '数字 HTML 实体的思维链标签同样剔除',
        input: '&#x3c;think&#x3e;推理&#x3c;/think&#x3e;正文保留。',
        expected: '　　正文保留。'
    },
    {
        name: '思维链与审稿报告里的转义示例标签不会截断后续正文',
        input: '<think>引用格式：&lt;prex&gt;示例&lt;/prex&gt; &lt;options&gt; &lt;summary&gt; &lt;comment&gt; &lt;so_seq&gt; 思考继续</think>\n'
            + '<type>类型</type>\n<prex>报告里引用 &lt;game&gt;示例&lt;/game&gt;</prex>\n'
            + '<content><maintext><game>真正的正文内容。</game></maintext>'
            + '<options><option>A</option></options><summary>摘要</summary>'
            + '<comment>注释</comment><so_seq>序列</so_seq></content>',
        settings: {
            include_tags: 'content,game,maintext',
            exclude_tags: 'status,memory,details,variables,analysis,ooc,note,draft,system,log,prex,options,summary,comment,so_seq'
        },
        expected: '　　真正的正文内容。'
    },
    {
        name: 'HTML 注释包住的思维链闭标签不会吞掉后续正文',
        input: '<think>思考过程<!--</think>-->\n<type>类型</type>\n<content><maintext><game>真正的正文内容。</game></maintext></content>',
        settings: { include_tags: 'content,game,maintext', exclude_tags: 'status,memory,details,variables,analysis,ooc,note,draft,system,log' },
        expected: '　　真正的正文内容。'
    },
    {
        name: '普通 HTML 注释仍被完整剔除',
        input: '前文<!-- Lorebook: 备注 -->后文',
        expected: '　　前文后文'
    }
];

let allPassed = true;
for (const tc of cases) {
    const result = cleanNovelText(tc.input, tc.settings || {});
    if (result === tc.expected) {
        console.log(`[PASS] ${tc.name}`);
    } else {
        console.error(`[FAIL] ${tc.name}`);
        console.error('Expected:\n' + JSON.stringify(tc.expected));
        console.error('Got:\n' + JSON.stringify(result));
        allPassed = false;
    }
}

if (!allPassed) {
    process.exit(1);
} else {
    console.log('\n=== 通用全标签清洗引擎自动化测试全部通过！（引擎实现抽自 index.js 真实源码） ===');
}
