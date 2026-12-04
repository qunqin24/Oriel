/**
 * 构建产物验收。
 *
 * 全部基于 dist/ 的静态文件，不启动浏览器——本项目的验证一律走 CLI。
 * 每日数据刷新的 GitHub Action 会在 build 之后跑这个脚本，
 * 上游数据形状变了（比如某个榜单突然全空）能在提交前拦住。
 *
 *   pnpm verify
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import vm from "node:vm";
import { inspectFrontier } from "./lib/verify-frontier.mjs";
import { inspectEngineeringValue } from "./lib/verify-domain.mjs";

const ROOT = process.cwd();
const DIST = path.join(ROOT, "dist");
const read = (p) => fs.readFileSync(path.join(DIST, p), "utf8");
const exists = (p) => fs.existsSync(path.join(DIST, p));

let pass = 0;
let fail = 0;
const check = (label, ok, detail = "") => {
  console.log(`${ok ? "  ✓" : "  ✗"} ${label}${detail ? "  — " + detail : ""}`);
  ok ? pass++ : fail++;
};

function countPages(dir) {
  let n = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) n += countPages(path.join(dir, entry.name));
    else if (entry.name === "index.html") n += 1;
  }
  return n;
}

console.log("\n【2】页面数");
const total = countPages(DIST);
const enTotal = countPages(path.join(DIST, "en"));
check(`总页面 ${total}`, total > 1000);
check(`英文页面 ${enTotal}（应为总数的一半）`, enTotal === total / 2);
const languageEnvelope = JSON.parse(
  fs.readFileSync(path.join(ROOT, "data/language-models.json"), "utf8")
);
const modelCount = languageEnvelope.data.length;
const modelIds = languageEnvelope.data.map((model) => model.id);
const modelSlugs = languageEnvelope.data.map((model) => model.slug);
check("模型 id 全部唯一", new Set(modelIds).size === modelCount);
check("模型 slug 全部唯一", new Set(modelSlugs).size === modelCount);
const detailPageCount = fs
  .readdirSync(path.join(DIST, "models"), { withFileTypes: true })
  .filter((entry) => entry.isDirectory()).length;
check(
  `模型详情页 ${modelCount} × 2`,
  detailPageCount === modelCount
);

console.log("\n【4】零 JS 可读性");
const home = read("index.html");
check("首页无 island", !home.includes("<astro-island"));
for (const page of ["index.html", "en/index.html"]) {
  const frontier = inspectFrontier(read(page), languageEnvelope.data);
  check(
    `${page} 前沿图 SVG 完整渲染本次快照的模型点`,
    frontier.ok,
    `${frontier.actual} 个模型点 / 期望 ${frontier.expected}`
  );
}
check("前沿兜底表格存在", (home.match(/<tbody>/g) || []).length >= 1);
check(
  "主榜 Top 10 在 HTML 里",
  (home.match(/href="\/models\/[^"]+"/g) || []).length >= 10
);
// 这几页允许有 Astro 的预取脚本（2.4KB），但绝不能拉进 React 运行时。
for (const p of ["index.html", "changes/index.html", "media/index.html", "about/index.html"]) {
  const html = read(p);
  check(`${p} 无 React island`, !html.includes("<astro-island"));
  check(
    `${p} 未加载 React 运行时`,
    !/src="[^"]*\/(client|react|jsx-runtime)\.[A-Za-z0-9_-]+\.js"/.test(html)
  );
}
const models = read("models/index.html");
check(
  `探索器 SSR 出全部 ${modelCount} 行（关掉 JS 也能读）`,
  (models.match(/<tr class="border-b border-rule\/50/g) || []).length === modelCount
);

console.log("\n【5】双语");
const enHome = read("en/index.html");
check('zh lang="zh-CN"', home.includes('<html lang="zh-CN"'));
check('en lang="en"', enHome.includes('<html lang="en"'));
check("zh 用中文导航", home.includes("语言模型") && !home.includes(">Language models<"));
check("en 用英文导航", enHome.includes("Language models") && !enHome.includes("观测台"));
const zhAlt = home.match(/hreflang="en" href="([^"]+)"/)?.[1];
const enAlt = enHome.match(/hreflang="zh-Hans" href="([^"]+)"/)?.[1];
check("hreflang 互指", zhAlt?.endsWith("/en") && enAlt?.endsWith("/"), `${zhAlt} ⇄ ${enAlt}`);
const zhModel = read("models/glm-4-5v/index.html");
const enModel = read("en/models/glm-4-5v/index.html");
check("模型页双语都存在且内容不同", zhModel.length > 0 && enModel.length > 0 && zhModel !== enModel);
// Upstream may stop measuring any particular model. Pick a current v3 sample,
// never require a fixed model's deprecated performance field to be populated.
const speedSample = languageEnvelope.data.find((model) => {
  const value = model.performance_v3?.mean_output_tokens_per_second;
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
});
if (speedSample) {
  const zhSpeed = read(`models/${speedSample.slug}/index.html`);
  const enSpeed = read(`en/models/${speedSample.slug}/index.html`);
  const zhThroughput = zhSpeed.match(/([\d,.]+)\s*token\/秒/)?.[1];
  const enThroughput = enSpeed.match(/([\d,.]+)\s*tokens\/sec/)?.[1];
  const expected = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 })
    .format(speedSample.performance_v3.mean_output_tokens_per_second);
  check("模型页双语吞吐量均来自 performance_v3", zhThroughput === expected && enThroughput === expected,
    `${zhThroughput} / ${enThroughput}, expected ${expected}`);
} else {
  // All-null is an honest upstream state, not an excuse to reuse old medians.
  check("v3 全空时不展示旧中位数为当前吞吐量", languageEnvelope.data.every((model) =>
    !/[\d,.]+\s*token\/秒/.test(read(`models/${model.slug}/index.html`))));
}
check("双语模型页明确区分均值和历史中位数",
  zhModel.includes("均值") && enModel.includes("(mean)") &&
  zhModel.includes("中位数") && enModel.includes("medians"));
check("实时探索器无停发维度入口", !/>(?:Coding|Agentic|Value)<\/button>/.test(read("en/models/index.html")));
check("双语说明端到端耗时没有免费替代值",
  zhModel.includes("端到端") && enModel.includes("no equivalent replacement"));

console.log("\n【6】稀疏度降级");
// 动态挑一个三项评测全空的模型，不写死 slug——上游随时会改。
const allModels = JSON.parse(
  fs.readFileSync(path.join(ROOT, "data/language-models.json"), "utf8")
).data;
const sparseModel = allModels.find(
  (m) =>
    !m.evaluations.artificial_analysis_intelligence_index &&
    !m.evaluations.artificial_analysis_coding_index &&
    !m.evaluations.artificial_analysis_agentic_index &&
    !m.pricing
);
const sparse = sparseModel ? read(`models/${sparseModel.slug}/index.html`) : "";
check(`稀疏模型页能构建 (${sparseModel?.slug ?? "无此类模型"})`, !sparseModel || sparse.length > 1000);
check("显示「未评测」而不是空白", !sparseModel || sparse.includes("未评测"));
check(
  "无价格时显示说明而不是空区块",
  !sparseModel || sparse.includes("尚未发布该模型的这项数据")
);
check("不出现满屏破折号", !sparseModel || (sparse.match(/—/g) || []).length < 12);

console.log("\n【7】历史降级");
const historyDir = path.join(ROOT, "data/history");
const historyMonths = fs
  .readdirSync(historyDir)
  .filter((name) => /^\d{4}-\d{2}\.json$/.test(name))
  .map((name) =>
    JSON.parse(fs.readFileSync(path.join(historyDir, name), "utf8"))
  );
const days = historyMonths.reduce(
  (sum, month) => sum + Object.keys(month.snapshots).length,
  0
);
check(`历史 ${days} 天`, days >= 1);

// 快照按北京时间（UTC+8）日期归档，与 history-schema.ts 的 snapshotDate 一致。
const beijingDate = (iso) =>
  new Date(new Date(iso).getTime() + 8 * 3_600_000).toISOString().slice(0, 10);

const fetchedDate = /^\d{4}-\d{2}-\d{2}/.exec(beijingDate(languageEnvelope.fetched_at))?.[0];
check("主快照含有效 fetched_at", Boolean(fetchedDate), languageEnvelope.fetched_at);
const fetchedMonth = fetchedDate?.slice(0, 7);
const currentMonth = historyMonths.find((month) => month.month === fetchedMonth);
const currentSnapshot = fetchedDate
  ? currentMonth?.snapshots?.[fetchedDate]
  : undefined;
check(`历史包含本次快照 ${fetchedDate ?? "日期无效"}`, Boolean(currentSnapshot));
check(
  "本次历史快照模型数与主快照一致",
  currentSnapshot?.count === modelCount &&
    Object.keys(currentSnapshot?.models ?? {}).length === modelCount,
  `主快照 ${modelCount} / 历史 ${currentSnapshot?.count ?? "缺失"}`
);
check(
  "无变化的指标显示文字而不是平线",
  sparse.includes("天记录内无变化") || zhModel.includes("天记录内无变化")
);
const changes = read("changes/index.html");
const eventLog = JSON.parse(
  fs.readFileSync(path.join(ROOT, "data/history/events.json"), "utf8")
);
const eventCount = eventLog.events.length;
check(
  "事件流与本次快照同日生成",
  eventLog.generated_at ? beijingDate(eventLog.generated_at) === fetchedDate : false,
  eventLog.generated_at
);
check(`变化页渲染了 ${eventCount} 条事件`, eventCount === 0 || changes.includes("条变化"));
check(
  "价格下降标为上涨色（对使用者是好事）",
  changes.includes("text-rise")
);

console.log("\n【额外】行业评测与评测成本");
{
  // 英文文案取自 src/i18n/en.ts 的 models.dims，避免在这里写死第二份。
  const enSource = fs.readFileSync(path.join(ROOT, "src/i18n/en.ts"), "utf8");
  const dims = enSource.match(/dims:\s*\{([^}]*)\}/)?.[1] ?? "";
  const enDomains = dims.match(/domains:\s*"([^"]+)"/)?.[1];
  const enCost = dims.match(/cost:\s*"([^"]+)"/)?.[1];
  check("能从 en.ts 读到 dims.domains / dims.cost", Boolean(enDomains && enCost), `${enDomains} / ${enCost}`);

  const zhTabs = read("models/index.html");
  const enTabs = read("en/models/index.html");
  check(
    "中文探索器含「行业」「评测成本」维度 tab",
    zhTabs.includes(">行业<") && zhTabs.includes(">评测成本<")
  );
  check(
    `英文探索器含「${enDomains}」「${enCost}」维度 tab`,
    Boolean(enDomains && enCost) && enTabs.includes(`>${enDomains}<`) && enTabs.includes(`>${enCost}<`)
  );

  const DOMAIN_FIELDS = [
    "finance_and_accounting",
    "strategy_and_ops",
    "legal",
    "healthcare_and_medical",
    "engineering",
    "economics",
  ].map((key) => `artificial_analysis_${key}_index`);
  const domainOf = (m) => DOMAIN_FIELDS.map((f) => m.evaluations?.[f] ?? null);
  const totalCostOf = (m) => m.artificial_analysis_intelligence_index_cost?.total_cost ?? null;

  // 取页面里某个标题之后、到所在 </section> 为止的片段（找不到 </section> 就取 3000 字符）。
  // 同一标题可能出现多次（目录、锚点），所以返回全部片段。
  const sectionsAfter = (html, title) => {
    const slices = [];
    let from = html.indexOf(title);
    while (from !== -1) {
      const end = html.indexOf("</section>", from);
      slices.push(html.slice(from, end === -1 ? from + 3000 : end));
      from = html.indexOf(title, from + title.length);
    }
    return slices;
  };

  // —— 行业评测 ——
  const withDomain = allModels.find((m) => (m.evaluations?.artificial_analysis_engineering_index ?? null) != null);
  if (!withDomain) {
    console.log("  · 当日数据里没有工程指数有值的模型，跳过「有值」断言");
  } else {
    const html = read(`models/${withDomain.slug}/index.html`);
    const value = withDomain.evaluations.artificial_analysis_engineering_index;
    const slices = sectionsAfter(html, "行业评测");
    check(`有行业分的模型页含「行业评测」(${withDomain.slug})`, slices.length > 0);
    const zh = inspectEngineeringValue(html, value, "zh");
    const en = inspectEngineeringValue(read(`en/models/${withDomain.slug}/index.html`), value, "en");
    check(
      `双语行业评测区块里渲染了工程指数 ${zh.expected}`,
      zh.ok && en.ok,
      `zh: ${zh.actual.join(", ") || "缺失"} / ${zh.expected}; en: ${en.actual.join(", ") || "missing"} / ${en.expected}`
    );
  }

  const noDomain = allModels.find((m) => domainOf(m).every((v) => v == null));
  if (!noDomain) {
    console.log("  · 当日数据里每个模型都有行业分，跳过「全空」断言");
  } else {
    const html = read(`models/${noDomain.slug}/index.html`);
    check(`全无行业分的模型页显示「未评测」(${noDomain.slug})`, html.includes("未评测"));
    // 缺失不得被渲染成 0：区块内不能出现 >0< / >0.0< / >0%< 这类零值文本节点。
    const zeroNode = />\s*0(?:\.0+)?\s*(?:分|%)?\s*</;
    const slices = sectionsAfter(html, "行业评测");
    check(
      "行业评测区块里缺失不渲染成 0",
      slices.every((s) => !zeroNode.test(s)),
      slices.length ? "" : "页面没有该区块（也可接受）"
    );
  }

  // —— 评测成本 ——
  const withCost = allModels.find((m) => (totalCostOf(m) ?? 0) > 0);
  if (!withCost) {
    console.log("  · 当日数据里没有评测成本大于 0 的模型，跳过「有值」断言");
  } else {
    check(
      `有评测成本的模型页含「评测成本」(${withCost.slug})`,
      read(`models/${withCost.slug}/index.html`).includes("评测成本")
    );
  }

  const nullCost = allModels.find((m) => m.artificial_analysis_intelligence_index_cost == null);
  if (!nullCost) {
    console.log("  · 当日数据里每个模型都有评测成本，跳过「缺失」断言");
  } else {
    const html = read(`models/${nullCost.slug}/index.html`);
    // 价格为 0 的免费模型成本是真实的 0，不在此列——这里挑的是 null。
    const zeroMoney = /\$\s*0(?:\.0+)?(?![\d.])/;
    const slices = sectionsAfter(html, "评测成本");
    check(
      `评测成本为 null 的模型页不渲染 $0 (${nullCost.slug})`,
      slices.every((s) => !zeroMoney.test(s)),
      slices.length ? "" : "页面没有该区块（也可接受）"
    );
  }

  // —— 历史快照 ——
  const NEW_METRIC_KEYS = [
    "finance", "strategy", "legal", "healthcare",
    "engineering", "economics", "indexCost", "taskCost",
  ];
  const latestMonthFile = fs
    .readdirSync(historyDir)
    .filter((name) => /^\d{4}-\d{2}\.json$/.test(name))
    .sort()
    .at(-1);
  const latestMonth = JSON.parse(fs.readFileSync(path.join(historyDir, latestMonthFile), "utf8"));
  const latestDay = Object.keys(latestMonth.snapshots).sort().at(-1);
  const tuples = Object.values(latestMonth.snapshots[latestDay].models);
  const lengths = tuples.map((t) => t.length);
  check(
    `最新快照 ${latestDay} 每个模型元组长度 ≥ 7`,
    tuples.length > 0 && lengths.every((n) => n >= 7),
    `最短 ${Math.min(...lengths)}`
  );
  const wide = lengths.filter((n) => n >= 15).length;
  // 回填完成前这里是 0%，不作硬失败；只是让人在日志里看见进度。
  console.log(`  · 15 元组占比 ${wide}/${tuples.length}（${((wide / tuples.length) * 100).toFixed(1)}%），仅供参考，不作硬失败`);
  check(
    "事件日志里没有新指标的事件（新指标不产生变化事件）",
    !eventLog.events.some((e) => NEW_METRIC_KEYS.includes(e.metric)),
    eventLog.events.find((e) => NEW_METRIC_KEYS.includes(e.metric))?.metric ?? ""
  );
}

console.log("\n【额外】诚实性与主题");
const media = read("media/index.html");
// 并列警告只在并列数够多时才渲染（口径同 src/views/media.astro），
// 所以断言要跟着当天数据走：该显示时必须显示，不该显示时不应出现。
// 上游把精度提高、并列消失是好事，不该让每日更新因此失败。
const sttValues = JSON.parse(
  fs.readFileSync(path.join(ROOT, "data/media-speech-to-text.json"), "utf8")
)
  .data.map((model) => model.aa_wer_index)
  .filter((value) => value != null);
const sttStart = media.indexOf('id="speech-to-text"');
const sttSection = media.slice(
  sttStart,
  media.indexOf("<section", sttStart + 1) === -1
    ? undefined
    : media.indexOf("<section", sttStart + 1)
);
const sttBest = sttValues.length ? Math.min(...sttValues) : null;
const sttTied = sttValues.filter((value) => value === sttBest).length;
const sttTieMatters = sttTied >= Math.max(3, sttValues.length * 0.25);
check(
  "语音转文本仅在并列过多时标出并列数（该榜排不出先后）",
  sttStart !== -1 && sttSection.includes("并列最优") === sttTieMatters,
  `${sttTied}/${sttValues.length} 并列最优，${sttTieMatters ? "应" : "不应"}标出`
);
check("Elo 榜画出置信区间误差须", (media.match(/border-x border-mute/g) || []).length > 50);
const css = fs.readdirSync(path.join(DIST, "_astro")).find((f) => f.endsWith(".css"));
const cssText = fs.readFileSync(path.join(DIST, "_astro", css), "utf8");
// Tailwind 会把属性选择器的引号压掉，两种写法都算通过。
// 不校验具体色值——配色会调，这里只确认深色主题的变量块确实产出了。
// 简约白在 :root 上，是默认主题。
check(
  "深色主题变量存在",
  /\[data-theme=["']?dark["']?\][^{]*\{[^}]*--ground:/.test(cssText)
);
check(
  "dark: 变体已编译（主题图标切换靠它）",
  /\[data-theme=["']?dark["']?\][^{]*\{[^}]*display:(block|none)/.test(cssText)
);
check("默认主题是简约白", /:root\{[^}]*--ground:\s*#fff/i.test(cssText));
check("reduced-motion 已处理", cssText.includes("prefers-reduced-motion"));
check("跳到主内容链接存在", home.includes("跳到主要内容"));

// 首帧画布色：必须在样式表之前定好，否则深色主题每次导航会闪一次白底。
const headOnly = home.slice(0, home.indexOf("</head>"));
const scriptAt = headOnly.indexOf("__orielGround");
const cssAt = headOnly.indexOf('rel="stylesheet"');
check(
  "首帧脚本排在样式表之前",
  scriptAt !== -1 && cssAt !== -1 && scriptAt < cssAt
);

// 这两个色值是 global.css 里 --ground 的副本，必须一致，
// 否则首帧会是一个颜色、样式表加载完跳成另一个。
const inlineGround = Object.fromEntries(
  [...headOnly.matchAll(/(dark|light):\s*"(#[0-9a-f]{6})"/gi)].map((m) => [
    m[1],
    m[2].toLowerCase(),
  ])
);
const cssGround = {
  // 简约白在 :root（默认），深色在 [data-theme=dark]
  light: cssText.match(/:root\{[^}]*?--ground:\s*(#[0-9a-f]{3,6})/i)?.[1]?.toLowerCase(),
  dark: cssText
    .match(/\[data-theme=["']?dark["']?\][^{]*\{[^}]*?--ground:\s*(#[0-9a-f]{3,6})/i)?.[1]
    ?.toLowerCase(),
};
// Tailwind 可能把 #ffffff 压成 #fff，比较时归一化
const norm = (c) =>
  c && c.length === 4 ? "#" + [...c.slice(1)].map((x) => x + x).join("") : c;
check(
  "首帧画布色与 CSS 的 --ground 一致",
  inlineGround.dark === norm(cssGround.dark) &&
    inlineGround.light === norm(cssGround.light),
  `内联 ${inlineGround.light}/${inlineGround.dark} vs CSS ${norm(cssGround.light)}/${norm(cssGround.dark)}`
);

const themeHtml = read("index.html");
const head = themeHtml.slice(0, themeHtml.indexOf("</head>"));
const script = [...head.matchAll(/<script>([\s\S]*?)<\/script>/g)]
  .map((m) => m[1])
  .find((s) => s.includes("__orielGround"));

check("产物里能找到首帧主题脚本", !!script);

/** 最小 DOM：只实现这段脚本用到的部分。 */
function makeRoot() {
  return { dataset: {}, style: {} };
}

function run(storedTheme, prefersDark = false) {
  const listeners = {};
  const root = makeRoot();
  const store = new Map();
  if (storedTheme) store.set("oriel-theme", storedTheme);

  const context = {
    window: {},
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, v),
    },
    document: {
      documentElement: root,
      addEventListener: (name, fn) => {
        (listeners[name] ??= []).push(fn);
      },
    },
  };
  context.window.localStorage = context.localStorage;
  context.window.matchMedia = () => ({ matches: prefersDark });
  vm.createContext(context);
  vm.runInContext(script, context);

  return { root, listeners, context };
}

console.log("\n【客户端路由】");
for (const p of ["index.html", "changes/index.html", "models/index.html"]) {
  const html = read(p);
  check(
    `${p} 装了 ClientRouter`,
    /src="[^"]*ClientRouter[^"]*\.js"/.test(html)
  );
}
check(
  "主题挂在 before-swap 而不是 after-swap（after 会先闪一帧旧主题）",
  home.includes("astro:before-swap") && !home.includes("astro:after-swap")
);

console.log("\n【榜单返回时不闪总览】");
/*
 * /models 的静态 HTML 永远是「总览」那一屏。带 ?dim=… 回来时，
 * ClientRouter 先交换 DOM 再更新 location，交换后那一帧会被视图过渡
 * 完整持有——所以必须在交换前把探索器藏起来，等 React 渲染出目标维度
 * 再揭开。三个环节缺一不可，任何一环失配都会让总览重新闪出来。
 */
for (const p of ["models/index.html", "en/models/index.html"]) {
  const html = read(p);
  const cid = html.match(/<div data-explorer-mount (data-astro-cid-[a-z0-9]+)>/)?.[1];
  check(`${p} 探索器有挂载点`, Boolean(cid), cid ?? "缺 data-explorer-mount");
  check(
    `${p} 隐藏规则的作用域与挂载点一致`,
    Boolean(cid) &&
      html.includes(`[${cid}][data-explorer-mount][data-pending]{visibility:hidden}`)
  );
  check(
    `${p} 在 before-swap 时标记待定（不能等到 after-swap）`,
    html.includes("astro:before-swap") && html.includes("data-explorer-mount")
  );
}
const explorerBundle = fs
  .readdirSync(path.join(DIST, "_astro"))
  .find((f) => f.startsWith("model-explorer.") && f.endsWith(".js"));
check(
  "岛屿水合后会揭开（否则内容永远藏着）",
  Boolean(explorerBundle) &&
    read(`_astro/${explorerBundle}`).includes("[data-explorer-mount][data-pending]")
);
check(
  "榜单改写参数时保留 ClientRouter history state（否则浏览器返回只改 URL）",
  Boolean(explorerBundle) &&
    !read(`_astro/${explorerBundle}`).includes("replaceState(null") &&
    read(`_astro/${explorerBundle}`).includes("history.state")
);

console.log("\n【主题在软导航中的存活】");
{
  const { root } = run(null, false);
  check(
    "未存储偏好且系统浅色时默认简约白",
    root.dataset.theme === "light" &&
      root.style.backgroundColor === "#ffffff" &&
      root.style.colorScheme === "light",
    `theme=${root.dataset.theme} bg=${root.style.backgroundColor}`
  );
}
{
  const { root } = run(null, true);
  check(
    "未存储偏好且系统深色时跟随深色",
    root.dataset.theme === "dark" &&
      root.style.backgroundColor === "#171c26" &&
      root.style.colorScheme === "dark",
    `theme=${root.dataset.theme} bg=${root.style.backgroundColor}`
  );
}
{
  const { root } = run("dark");
  check(
    "存储了 dark 时还原深色",
    root.dataset.theme === "dark" && root.style.backgroundColor === "#171c26",
    `theme=${root.dataset.theme} bg=${root.style.backgroundColor}`
  );
}


{
  const { listeners, context } = run("dark");
  check("注册了 astro:before-swap 监听", !!listeners["astro:before-swap"]?.length);

  // 模拟 ClientRouter：新文档的 <html> 是干净的，没有 data-theme
  const incoming = makeRoot();
  listeners["astro:before-swap"][0]({ newDocument: { documentElement: incoming } });
  check(
    "交换前已把主题写进新文档",
    incoming.dataset.theme === "dark" &&
      incoming.style.backgroundColor === "#171c26" &&
      incoming.style.colorScheme === "dark",
    `theme=${incoming.dataset.theme} bg=${incoming.style.backgroundColor}`
  );

  // swapRootAttributes 会把新文档的属性搬到当前根上——搬过去的已经是对的
  check(
    "搬过去的属性就是最终状态（不需要二次修正）",
    incoming.dataset.theme === "dark" && incoming.style.backgroundColor !== ""
  );

  // 重复执行不应重复注册（Astro 判定同内容脚本已执行，但防御性检查）
  vm.runInContext(script, context);
  check(
    "脚本重跑不会重复注册监听",
    listeners["astro:before-swap"].length === 1,
    `监听数 ${listeners["astro:before-swap"].length}`
  );
}


{
  const { listeners, context, root } = run(null);
  // 模拟用户点了切换：写 localStorage + 改当前根
  context.localStorage.setItem("oriel-theme", "dark");
  root.dataset.theme = "dark";

  const incoming = makeRoot();
  listeners["astro:before-swap"][0]({ newDocument: { documentElement: incoming } });
  check(
    "切换后的选择在下一次导航中保持",
    incoming.dataset.theme === "dark" &&
      incoming.style.backgroundColor === "#171c26",
    `theme=${incoming.dataset.theme}`
  );
}

console.log("\n【猫榜】第三方社区数据");
check("/cat-board 页面存在", exists("cat-board/index.html"));
check("/en/cat-board 页面存在", exists("en/cat-board/index.html"));
if (exists("cat-board/index.html")) {
  const catHtml = read("cat-board/index.html");
  check("含来源仓库链接", catHtml.includes("llm2014/llm_benchmark"));
  check("无 React island（这页也不该加载 React）", !catHtml.includes("<astro-island"));
  check(
    "无 React 运行时",
    !/src="[^"]*\/(client|react|jsx-runtime)\.[A-Za-z0-9_-]+\.js"/.test(catHtml)
  );

  const catBoardFile = path.join(ROOT, "data", "cat-board.json");
  if (fs.existsSync(catBoardFile)) {
    const catBoard = JSON.parse(fs.readFileSync(catBoardFile, "utf8"));
    // 三个面板在源视图里顺序固定（logic → code → vision），用「下一个面板的
    // 起始位置」而不是固定字节数做右边界——固定窗口在表格大小不均时
    // 会截断大的、又会把小的那份和下一个面板的行混进来数。
    const order = ["logic", "code", "vision"];
    const starts = order.map((id) => catHtml.indexOf(`data-panel="${id}"`));
    order.forEach((id, index) => {
      const category = catBoard.categories?.[id];
      if (!category) return;
      const from = starts[index];
      const to = index + 1 < starts.length ? starts[index + 1] : catHtml.length;
      const chunk = catHtml.slice(from, to);
      const rendered = (chunk.match(/<tr class="border-b border-rule\/50">/g) || [])
        .length;
      check(
        `${id} 类目渲染了全部 ${category.rows.length} 行`,
        rendered === category.rows.length
      );
    });
  } else {
    // 没跑过 fetch:cat-board 时，页面必须能优雅降级，而不是构建失败。
    check("data/cat-board.json 缺失时页面仍显示降级提示", catHtml.includes("暂时不可用"));
  }
}

console.log("\n【额外】内链完整性");
const linkRe = /href="(\/(?:en\/)?(?:models|changes|media|compare|about)[^"#?]*)"/g;
const seen = new Set();
for (const file of ["index.html", "models/index.html", "changes/index.html", "media/index.html", "about/index.html"]) {
  for (const m of read(file).matchAll(linkRe)) seen.add(m[1]);
}
const broken = [...seen].filter((href) => {
  const clean = href.replace(/\/$/, "");
  return !exists(path.join(clean, "index.html")) && !exists(clean + ".html");
});
check(`站内链接全部有对应产物（检查 ${seen.size} 个）`, broken.length === 0, broken.slice(0, 5).join(", "));

console.log("\n【额外】体积");
// 默认预算 70KB。模型榜页要把探索器的行数据当 props 内联给水合用，
// 接入行业指数与评测成本（8 个字段）后真实增量约 5KB，单独放宽到 80KB；
// 预算的目的是拦住「整份数据集被打进页面」，不是卡死在某个数上。
const PAGE_BUDGET_KB = { "models/index.html": 80 };
for (const p of ["index.html", "models/index.html", "media/index.html"]) {
  const raw = read(p);
  const gz = zlib.gzipSync(raw).length;
  const budget = PAGE_BUDGET_KB[p] ?? 70;
  check(`${p} gzip ${(gz / 1024).toFixed(1)}KB（预算 ${budget}KB）`, gz < budget * 1024);
}
const js = fs
  .readdirSync(path.join(DIST, "_astro"))
  .filter((f) => f.endsWith(".js"))
  .map((f) => ({ f, size: fs.statSync(path.join(DIST, "_astro", f)).size }));
const biggestApp = js.filter((x) => !x.f.startsWith("client.")).sort((a, b) => b.size - a.size)[0];
check(
  `最大业务 JS ${biggestApp.f} ${(biggestApp.size / 1024).toFixed(1)}KB（数据集未被打包）`,
  biggestApp.size < 40 * 1024
);

console.log(`\n────────────\n通过 ${pass} · 失败 ${fail}\n`);
process.exit(fail ? 1 : 0);
