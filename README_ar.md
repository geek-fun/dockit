<div align="center">

<img src="public/dockit.png" width="120" alt="شعار DocKit"/>

# DocKit

**عميل رسومي (GUI) مفتوح المصدر لقواعد البيانات Elasticsearch و OpenSearch و DynamoDB و MongoDB — تطبيق سطح مكتب أصلي واحد لجميع قواعد بيانات NoSQL لديك.**

**الخصوصية أولًا. بياناتك ومفاتيحك بيدك. مفتوح المصدر.**

[![Release](https://img.shields.io/github/v/release/geek-fun/dockit?color=orange&label=release&logo=github)](https://github.com/geek-fun/dockit/releases)
[![Downloads](https://img.shields.io/github/downloads/geek-fun/dockit/total?color=orange&logo=docusign)](https://github.com/geek-fun/dockit/releases)
[![License](https://img.shields.io/badge/License-Apache_2.0-blue.svg&logo=apache)](LICENSE)
[![Stars](https://img.shields.io/github/stars/geek-fun/dockit&logo=github)](https://github.com/geek-fun/dockit/stargazers)
[![CI](https://github.com/geek-fun/dockit/actions/workflows/node.yml/badge.svg)](https://github.com/geek-fun/dockit/actions/workflows/node.yml)
[![MCP Toplist](https://mcptoplist.com/badge/io.github.geek-fun%2Fdata-studio.svg)](https://mcptoplist.com/server/io.github.geek-fun%2Fdata-studio)

<p>
  <img src="https://img.shields.io/badge/macOS-000000&logo=apple&logoColor=white"/>
  <img src="https://img.shields.io/badge/Windows-0078D6&logo=windows&logoColor=white"/>
  <img src="https://img.shields.io/badge/Linux-FCC624&logo=linux&logoColor=black"/>
  <img src="https://img.shields.io/badge/Tauri-FFC131&logo=tauri&logoColor=black"/>
  <img src="https://img.shields.io/badge/Rust-000000&logo=rust&logoColor=white"/>
</p>

[التنزيل](https://www.geekfun.club/download) · [التوثيق](https://www.geekfun.club/docs/dockit/) · [الموقع](https://www.geekfun.club/products/dockit/) · [الإصدارات](https://github.com/geek-fun/dockit/releases)

[English](README.md) · [简体中文](README_zh.md) · [Português (BR)](README_pt-BR.md) · [日本語](README_ja.md) · [한국어](README_ko.md) · [Español](README_es.md) · العربية

</div>

---

يحل DocKit محل وحدات التحكم (consoles) في المتصفح مثل Kibana و AWS Console بتطبيق سطح مكتب أصلي واحد. صِف ما تحتاج إليه بلغة طبيعية لتحصل على استعلامات (queries) قابلة للتشغيل، أو استخدم المحررات المبنية على Monaco مباشرةً. يدعم OpenAI و Anthropic و DeepSeek — استخدم مفتاحك الخاص.

<p align="center">
  <img src="https://img.shields.io/badge/Elasticsearch-005571?logo=elasticsearch&logoColor=white" />
  <img src="https://img.shields.io/badge/OpenSearch-005EB8?logo=opensearch&logoColor=white" />
  <img src="https://img.shields.io/badge/DynamoDB-4053D6?logo=amazondynamodb&logoColor=white" />
  <img src="https://img.shields.io/badge/MongoDB-47A248?logo=mongodb&logoColor=white" />
  <img src="https://img.shields.io/badge/EasySearch-4A90D9?logoColor=white" />
</p>

<p align="center">
  <img src="docs/images/dockit-client-ui-demo.gif" width="800" alt="عرض توضيحي لواجهة عميل DocKit"/>
</p>

## التثبيت

نزّل أحدث مثبّت (installer) لنظام **macOS** (Apple Silicon و Intel بتنسيق &lrm;`.dmg`)، أو **Windows** (&lrm;`.exe` / &lrm;`.msi`)، أو **Linux** (&lrm;`.deb` و &lrm;`.rpm` و &lrm;`.AppImage`):&lrm;

- **[صفحة التنزيل (geekfun.club)](https://www.geekfun.club/download#dockit)** — مثبّتات مباشرة لأنظمة macOS و Windows و Linux
- **[إصدارات GitHub](https://github.com/geek-fun/dockit/releases/latest)** — جميع المثبّتات وملاحظات الإصدار

> يؤدي إغلاق نافذة DocKit إلى إبقاء المهام الخلفية وخادم MCP قيد التشغيل. استخدم **Show Window** من أيقونة DocKit في شريط القوائم أو في علبة النظام للعودة إلى جلستك. اختر **Quit** من تلك القائمة لإيقاف التطبيق.

### التكامل مع وكلاء الذكاء الاصطناعي (MCP)

عبر [&lrm;`@geek-fun/data-studio-mcp`](https://github.com/geek-fun/data-studio-agent)، اربط Claude Code أو OpenAI Codex أو Cursor أو Windsurf أو OpenCode أو أي عميل MCP بقواعد بيانات DocKit لديك.

```bash
# Claude Code
claude mcp add --transport stdio data-studio -- npx -y @geek-fun/data-studio-mcp

# OpenAI Codex
codex mcp add data-studio -- npx -y @geek-fun/data-studio-mcp

# Run directly
npx -y @geek-fun/data-studio-mcp
```

<details>
<summary dir="rtl"><strong>تهيئة JSON (لـ Cursor أو Windsurf أو &lrm;.mcp.json أو لمنفذ مخصص)</strong></summary>

أضف ما يلي إلى &lrm;`.mcp.json` أو &lrm;`.cursor/mcp.json` أو &lrm;`~/.cursor/mcp.json` (القيمة الافتراضية للمنفذ &lrm;`9120`&lrm;، وأغفل `env` لاكتشافه تلقائيًا):

```json
{
  "mcpServers": {
    "data-studio": {
      "command": "npx",
      "args": ["-y", "@geek-fun/data-studio-mcp"],
      "env": {
        "DOCKIT_MCP_PORT": "9120"
      }
    }
  }
}
```

</details>

- **محلي وخاص** — جسر HTTP محلي على &lrm;`127.0.0.1`&lrm;؛ تبقى بيانات الاعتماد داخل DocKit، ولا يرى الوكلاء (agents) سوى معرّفات اتصال مبهمة (opaque)
- **صلاحيات دقيقة** — اضبط **Settings → MCP Bridge → Default AI permissions** (**No access** و **Read** و **Read & modify data** و **Full access** و **Custom**) مع إمكانية تخصيصها (overrides) لكل اتصال
- **أدوات NoSQL** — عرض الاتصالات، وفحص الفهارس (indices) والتعيينات (mappings) والمجموعات (collections) وجداول DynamoDB، وتشغيل الاستعلامات، وتنفيذ العمليات المسموح بها

> **ملاحظة:** أبقِ DocKit قيد التشغيل مع تفعيل **Auto-start** في **Settings → MCP Bridge** (مفعّل افتراضيًا). شغّله إلى جانب [SqlKit](https://github.com/geek-fun/sqlkit) لإتاحة قواعد بيانات NoSQL و SQL معًا عبر خادم MCP نفسه.
>
> **التوثيق:** [دليل MCP Bridge](https://www.geekfun.club/docs/dockit/mcp-bridge) · [البدء السريع](https://www.geekfun.club/docs/data-studio-agent/quick-start) · [ملف README لخادم MCP](https://github.com/geek-fun/data-studio-agent/blob/master/packages/data-studio-mcp/README.md)

## الميزات الرئيسية

### استوديو البيانات القائم على الوكلاء (Agentic Data Studio)

صِف ما تحتاج إليه بلغة طبيعية — ويتولى الوكيل كتابة الاستعلامات وفحص المخططات (schemas) وتحديث المستندات وحذف السجلات وإنشاء الفهارس وإرجاع النتائج.

- **توليد الاستعلامات** — من اللغة الطبيعية إلى استعلامات Elasticsearch DSL و PartiQL و MongoDB
- **فحص المخطط** — يقرأ الوكيل مخطط قاعدة بياناتك ويشرحه
- **عمليات البيانات** — عمليات CRUD وإدارة الفهارس والإجراءات الجماعية (bulk actions) عبر المحادثة
- **السلامة** — صلاحيات لكل مصدر، وبوابة تأكيد للعمليات المدمّرة، وبيانات الاعتماد لا تُكشف أبدًا لنموذج اللغة الكبير (LLM)
- **المزوّدون المدعومون** — OpenAI، Anthropic، DeepSeek، Requesty، Opper، Atlas Cloud، [API Route](https://api-route.com)، Cheaper Inference، Runcrate، CloudGPU، cheapaimodel، [Standard Compute](https://standardcompute.com)، [MartLLM](https://martllm.com)، [onomeo](https://onomeo.com)، [LLMTR](https://llmtr.com)، [Morse](https://trymorse.ai/inference)، [WorldRouter](https://router.worldclaw.ai)، [Impact Relay](https://impact-relay.com)، Ollama، LM Studio

### &rlm;DynamoDB

أدوات مرئية لـ DynamoDB — منشئ الاستعلامات (query builder) ومحرر PartiQL وإدارة الجداول والاستيراد والتصدير.

- **منشئ الاستعلامات** — المسح (scan) والاستعلام مع التصفية بالمفتاح الأساسي و 13 عاملًا (operators) فأكثر
- **محرر PartiQL** — الإكمال التلقائي (autocomplete) وتمييز بناء الجملة (syntax highlighting) وعمليات CRUD المضمّنة (inline) على العناصر
- **إدارة الجداول** — إنشاء الجداول وتعديلها، وإدارة الفهارس (GSI/LSI) و TTL والتدفقات (streams) و PITR والتشفير
- &rlm;**DynamoDB Local** — التطوير دون اتصال (offline) وبلا حاجة إلى بيانات اعتماد AWS
- **المصادقة** — ملفات إعداد AWS (profiles) و SSO ومفاتيح الوصول وأدوار IAM

### &rlm;MongoDB

عميل MongoDB كامل المزايا يضم محرر استعلامات ومتصفح مستندات واستيرادًا وتصديرًا.

- **محرر الاستعلامات** — الإكمال التلقائي وتنسيق النتائج ودعم الكتابة الجماعية (bulk write)
- **متصفح المستندات** — ترقيم الصفحات (pagination) وعمليات CRUD المضمّنة
- **عرض الإدارة (Manage view)** — الفهارس وإحصاءات التخزين والبيانات الوصفية (metadata) للمجموعة بنظرة سريعة
- **الاتصالات** — المصادقة و TLS وتهيئة مجموعات النسخ المتماثلة (replica sets)
- **الاستيراد / التصدير** — JSON و CSV و JSONL

### &rlm;Elasticsearch و OpenSearch

أنواع اتصال منفصلة بتهيئة مستقلة لكل منها. محرر مبني على Monaco مع تمييز كامل لبناء الجملة وإكمال تلقائي.

- **إدارة العنقود (cluster)** — الحالة الصحية للعُقد (nodes) وحالة الأجزاء (shards) وتتبّع الفهارس والتحكم في الأسماء المستعارة (aliases)
- **المصادقة** — دعم أصلي لمفاتيح API في كل من ES و OpenSearch
- **المحرر** — Monaco (محرك VS Code) و JSON5 والتعليقات المضمّنة وإكمال الحقول تلقائيًا من التعيين الحي
- **كتالوج القواعد (Grammar catalog)** — 120 نقطة نهاية (endpoint) فأكثر من واجهات API الخاصة بـ ES و OpenSearch معًا، للرجوع إليها
- **دعم الإصدارات** — Elasticsearch 1.x–9.x و OpenSearch 1.x–3.x

### الإدارة والمراقبة

- **الحالة الصحية للعنقود** — حالة العُقد وحالات الأجزاء ومقاييس التخزين
- **إدارة الفهارس** — الإنشاء والحذف والفتح والإغلاق وإدارة الأسماء المستعارة والتعيينات
- **البيانات الوصفية للجداول والمجموعات** — عرض المخطط والفهارس والتهيئات وتعديلها

### محفوظات الاستعلامات

- **التسجيل التلقائي** — يُحفظ كل استعلام، دون حاجة إلى الحفظ يدويًا
- **500 إدخال لكل اتصال** — مخزّنة محليًا وقابلة للبحث
- **إعادة التشغيل** — نسخ الاستعلامات السابقة أو إعادة فتحها في المحرر أو إعادة تنفيذها
- **ما يشمله** — استعلامات PartiQL و MongoDB واستعلامات النماذج المرئية

### الاستيراد والتصدير

- **التنسيقات** — JSON و CSV و JSONL
- **الحجم** — تتعامل العمليات الدفعية (batch) مع ملايين السجلات
- **حالات الاستخدام** — ترحيل العنقود والنسخ الاحتياطي وتعبئة بيئة التطوير ببيانات أولية

### الخصوصية والأمان

- **بلا قياس عن بُعد (telemetry)** — لا يرسل DocKit أي بيانات إلى مطوّريه
- **تخزين محلي** — تبقى الاستعلامات وبيانات الاعتماد والتحليلات على جهازك
- **التشفير** — تُؤمَّن ملفات إعداد الاتصال بواسطة سلسلة المفاتيح (keychain) في نظام التشغيل لديك
- **العزل عن الشبكة (air gap)** — يمكنه العمل بالكامل دون اتصال، ولا يحتاج إلى الإنترنت

### إمكانية الوصول

- **التنقل بلوحة المفاتيح** — التنقل بمفتاح Tab بين جميع العناصر التفاعلية، ومفاتيح الأسهم في القوائم (lists) والأشجار (trees)، ومفتاحا Enter/Space للتفعيل
- **قارئ الشاشة** — يمكن الوصول إلى أزرار الإجراءات ونتائج الاستعلامات بالكامل
- **مؤشرات التركيز** — ظاهرة على جميع العناصر التفاعلية


## التطوير
بُني DocKit باستخدام [Tauri](https://tauri.app/) (Rust) و Vue 3 + TypeScript و [shadcn-vue](https://www.shadcn-vue.com/) و [UnoCSS](https://unocss.dev/) و [Monaco Editor](https://microsoft.github.io/monaco-editor/) و Pinia.

### المتطلبات الأساسية

- الإصدار 20 أو أحدث من Node.js
- الإصدار 10 أو أحدث من NPM
- سلسلة أدوات Rust (toolchain) اللازمة لـ Tauri

### الإعداد

```bash
git clone https://github.com/geek-fun/dockit.git --depth=1
cd dockit
npm install
npm run tauri dev
```

### البناء

```bash
npm run tauri build         # current platform
npm run build:macos         # macOS Universal
```


## المساهمة

نرحب بالمشكلات (issues) وطلبات السحب (pull requests). راجع [دليل المساهمة](CONTRIBUTION.md).

## المجتمع

<p align="center">
  <img src="docs/images/wechat_official.png" width="300" alt="الحساب الرسمي على WeChat">
</p>

<p align="center">
  <a href="https://x.com/geekfun_club"><img src="https://img.shields.io/badge/X-Follow-000000?logo=x&logoColor=white" alt="X / Twitter" /></a>
  &nbsp;&nbsp;&nbsp;
  <a href="https://www.youtube.com/@geekfun-club"><img src="https://img.shields.io/badge/YouTube-Subscribe-FF0000?logo=youtube&logoColor=white" alt="YouTube" /></a>
  &nbsp;&nbsp;&nbsp;
  <a href="https://github.com/geek-fun"><img src="https://img.shields.io/badge/GitHub-Follow-181717?logo=github&logoColor=white" alt="GitHub" /></a>
</p>

## الرعاية

<p align="center">
  <img src="docs/images/wechat_ponsor.jpg" width="140" alt="رمز QR للرعاية عبر WeChat">
  &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;
  <a href="https://github.com/sponsors/geek-fun"><img src="https://img.shields.io/badge/GitHub_Sponsors-%E2%9D%A4_Support-EA4AAA?logo=githubsponsors&logoColor=white" alt="GitHub Sponsors" /></a>
</p>

## الترخيص

&rlm;[Apache 2.0](LICENSE) © GEEKFUN
