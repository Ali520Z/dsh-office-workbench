# 架构与扩展指南

## 设计目标

Office 工作台预期会持续加入与 Word、Excel 有关的本地操作，因此从 v1.1.0 起把“怎么向 DSH 注册能力”和“某项能力怎么实现”分开：

1. **一个 bundle，多个工具**：每个模型工具用 `office_<domain>_<action>` 命名；面向人的斜杠命令可以保留更短的惯用名。
2. **共用基础设施，不共用业务状态**：进程启动、Python 定位、Word 导出、Office Kit 转换/渲染、临时目录、输出命名在 `src/core/`；每个工具的解析、校验和结果格式在自己的模块里。
3. **纯 CLI 能力脚本**：耗时、有文件副作用的文档处理放在 `scripts/<tool-id>/`，可以用 Python、PowerShell 或将来重构成其他语言，不改变 DSH 接口。脚本退出码非 0 时必须给 stderr，成功时给可供编排层解析的结果。
4. **不覆盖、不破坏源文件**：工具只读源文件，写到新路径；输出同名时拒绝或自动改名。

## 分层

```text
DSH tools / commands
          │
          ▼
index.js                         组合根（唯一接触 ctx.inject 的地方）
          │
          ▼
src/tools/index.js               工具目录（显式登记）
          │
          ▼
src/tools/<tool-id>.js           描述符：参数、输出 schema、execute、commands
          │
          ▼
src/core/office-runtime.js       OfficeRuntime 共享门面
          │
          ├── Node 子进程：bundled Python / Windows PowerShell
          ├── Office Kit：convert / renderImages
          └── scripts/<tool-id>/* + scripts/shared/*
```

### `OfficeRuntime` 提供什么

| 方法 | 用途 |
| --- | --- |
| `makeTempDir(prefix)` | 为一次调用创建隔离目录，调用方在 `finally` 删除 |
| `runPython(scriptPath, args, options)` | 用 DSH 自带的 Python 执行插件脚本（UTF-8），返回 `{code, stdout, stderr, signal}` |
| `pdfPageCount(pdfPath, signal)` | 用 `pypdf` 读取 PDF 张数 |
| `convertWordToPdf(path, bytes, ext, outPdf, signal)` | 首选桌面 Word 只读导出 PDF（版式权威）；Word 不可用时回退 Office Kit `convert` |
| `renderPdfPages(pdfBytes, {pages, dpi, signal})` | 调 Office Kit `renderImages`，当前按单张 A3 页调用以遵守 16M 像素上限 |
| `officeKit` getter | 取当前宿主可用的 Office Kit 服务；不可用时返回 undefined |

`src/core/paths.js` 提供 `quotePath`（去掉粘贴路径两边的引号、防误判）、`uniqueSiblingPdf`（不覆盖已有输出）、`resultFromError`（斜杠命令错误结构）。

### 为什么 Word 转换选桌面 Word

本机实测：同一份 A3 双栏 `.docx`，桌面 Word 导出为 2 张 A3 横向 PDF，Office Kit/LibreOffice 导出为 3 页且字体替换、分栏位置变化。因此 Word 输入**先**用桌面 Word；Office Kit 只作为没有 Word 时的 best-effort 回退。转换脚本只读打开源文件，不改原始文档。

### A3→A4 的关键点

- **不能按纸张一半剪**：本试卷装订线让两栏并不以 21 cm 中线对称，物理对半裁会切到左栏文字。
- **边界来自图像空白，不来自固定坐标**：把源 PDF 每张 A3 页按 120 dpi 渲染成 PNG；去掉贯穿页面的大于 55% 高度的细竖线（Word 的 column rule）后，在页面宽度 32%–68% 区间找最宽的连续无墨列。此空隙是两栏分界。
- **外框来自真实墨迹**：用 `min(RGB) < 245` 找着色像素，左右各自求并集外框；外框包含装订条、页脚和图片。
- **统一缩放**：`fit = min(1, (A4W-2M)/maxWidth, (A4H-2M)/maxHeight)`，同一份文档所有输出页用同一个 `fit`；不自动放大，显式 `scale` 也要通过完整性校验。然后把每个逻辑页的墨迹外框中心对齐 A4 中心。
- **矢量重建**：用 `pypdf.merge_transformed_page` 把整张源页按同一变换嵌入空白 A4 页，并在目标页上叠纯白遮罩，遮掉另一栏及原 column rule；文字、图片保持矢量。不把预览 PNG 当作输出。
- 输出页序：A3 第 1 张的左页、右页，再 A3 第 2 张的左页、右页……。

## 新增一个 Word / Excel 工具

以将来的 `word_fix_margins`（仅示意）为例：

1. **写能力脚本**：`scripts/word-fix-margins/run.py` 或 `.ps1`，自包含、只读源文件、输出新文件、失败非 0 退出并在 stderr 给中文原因。若与多个工具共享，放 `scripts/shared/` 并在 `SCRIPT_PATHS` 登记。
2. **写工具模块**：`src/tools/word-fix-margins.js`，默认导出：

   ```js
   export default {
     id: "word-fix-margins",
     tool: {
       name: "office_word_fix_margins", // 必须 office_ 前缀且全局唯一
       description: "用户何时该调用、输入约束、会产出什么。",
       parameters: { type: "object", additionalProperties: false, properties: { /* ... */ }, required: ["inputPath"] },
       output: { schema: RESULT_SCHEMA, render: (_args, value) => [{ type: "text", text: value.message }] },
       timeoutMs: 120000,
       async execute(args, exec, runtime) {
         // 校验绝对路径/扩展名/参数 -> 建临时目录 -> runtime.* -> 返回 JSON 可序列化对象
       },
     },
     commands: [{ name: "word-fix", input: { hint: "文件绝对路径" }, handler: async ({ rawInput, signal }, runtime) => { /* ... */ } }],
   };
   ```

3. **登记**：在 `src/tools/index.js` 导入并加入 `OFFICE_TOOLS` 数组。`index.js` 不需要改。
4. **验证**：给工具模块加入 `tests/smoke.mjs` 的结构检查；真实文件做端到端测试（源文件不改、输出存在且可打开、无临时文件残留、无孤儿 Word 进程）。提交样本不要包含真实学生信息。
5. **发布**：更新 `package.json` 的 minor 版本与 `CHANGELOG.md`。若依赖新的 Python 包，确认 DSH 内置运行时已有它；不要静默调用系统 Python 或要求用户装包。

## 命名与兼容约定

- 工具：`office_<domain>_<action>`，例如 `office_word_*`、`office_excel_*`、`office_pdf_*`；参数描述写清「绝对路径」「不覆盖」「输出在哪」。已有名字/deprecated 名字保留时至少在 `description` 中说明。
- 斜杠命令：保留短命令 `/a3toa4`；新命令如 `word-*`、`excel-*`，不要与已有宿主命令冲突（注册失败不得拖垮其它工具）。
- 返回对象至少含 `ok`, `message`, `inputPath`, `outputPath`；所有返回必须 JSON 可序列化并满足自己的 `output.schema`。
- 一个工具失败只影响自己：入口以 `try/catch` 包每个注册；`ctx.inject` 内注册随插件卸载自动清理。
- 所有模块用 ESM；不引入构建步骤，发布包包含完整 JS/Python/PowerShell 源码。不要依赖 `@deepseek-ai/*` 的私有导出；Office Kit 是运行时服务而不是构建依赖。

## Word / Excel 的推荐路线

- **Word 编辑/修复**：优先用 Word COM（Windows，本机已安装 Office16）或 `python-docx`（适合 OOXML 文本/样式/表格修改，不能直接处理旧 `.doc`）。跨引擎需要保真时应先只读导出 PDF 做渲染校验，再把可见差异反馈给用户。
- **Excel**：DSH 自带 Python 已有 `openpyxl`、`pandas`、`xlsxwriter`；公式计算可用 Office Kit `recalculate`（当前 `OfficeRuntime` 还没包，加入 Excel 工具时在此门面增加 `recalculateWorkbook`，不要让单个工具直接操作 `ctx.get('officeKit')`）。所有写入都用新输出路径，保留原工作簿。
- **版式验证**：`renderPdfPages` 返回 PNG，可以复用未来的可视化校验；长文档分批按页请求。
- **权限/隐私**：本地 Word/Excel 文件可能含个人信息，日志/错误只回显路径和必要诊断，不上传。公开提交测试数据请合成或充分脱敏。
