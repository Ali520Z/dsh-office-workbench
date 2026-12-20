# Office 工作台 · dsh-office-workbench

DeepSeek Harness 的本地 Word / Excel 文档工具箱。所有处理都在本机完成，不上传试卷内容。

当前版本：**v1.1.0**

## 已经能用

### A3 试卷拆 A4 竖向打印版

把 **A3 横向、左右两栏** 的试卷拆成 **A4 竖向打印版 PDF**。每条 A3 横向页输出左右两张 A4，按原第 1、2…页顺序排列。

- 支持 `.doc`、`.docx`、`.pdf`
- 自动寻找两栏之间的白色空隙，**不假设分栏线在纸张正中**
- 自动计算统一的等比缩放比例并居中；默认留约 5 mm 安全边距，不放大超过 100%
- 由矢量 PDF 重新组页，文字和图片保持清晰，不重排内容
- 不修改源文件；默认在源文件旁生成 `原文件名_A4竖版拆分.pdf`，同名已存在时自动加序号

用法：

```text
把这份 A3 试卷拆成 A4 竖版：
C:\Users\Administrator\Desktop\2026年秋季一年级数学上册期末模拟卷B.doc
```

也可以直接输入：

```text
/a3toa4 "C:\Users\Administrator\Desktop\2026年秋季一年级数学上册期末模拟卷B.doc"
```

模型可调用工具名：`office_a3_to_a4_split`。可选参数：

| 参数 | 说明 |
| --- | --- |
| `inputPath` | 必填，A3 试卷绝对路径（`.doc` / `.docx` / `.pdf`） |
| `outputPdf` | 可选，输出 PDF 绝对路径；目标已存在时拒绝覆盖 |
| `scale` | 可选，如 `0.92`；不填则按内容自动计算能留出边距的最大比例 |
| `marginMm` | 可选，自动缩放时最小安全边距，默认 `5` 毫米 |

适用边界：面向双栏间有明显白色竖向空隙的电子版或 Word 导出试卷。全页扫描/整页图片、深色或彩色底纹、没有明显栏间空白的页面可能无法自动识别；工具会报错且不输出坏文件。输出是可重复打印的矢量 PDF，不是把 A4 版重新排回可编辑 Word；原 Word 文件保持原样。

## 安装

在 DeepSeek Harness 的插件页面添加本仓库的本地目录，或从 GitHub Release 的预构建包安装：

```text
dsh plugin --profile desktop add https://github.com/Ali520Z/dsh-office-workbench/releases/download/v1.1.0/dsh-office-workbench-1.1.0.tgz
```

需要 DSH `0.3.0-rc.4`；`.doc` / `.docx` 输入优先使用本机桌面 Word 只读导出 PDF，以保留 Word 的原始版式。DSH 自带的 Python 运行时（含 `pypdf`、`Pillow`、`numpy`）和 Office Kit 渲染服务用于版面分析与预览。

## 为什么是一个“工作台”而不是单个工具

这个 bundle 按“**工具注册表 + 共享 Office 运行时 + 独立能力脚本**”组织：

```text
index.js                      组合根：只负责把工具和命令接到 DSH
src/tools/index.js            工具注册表；新增 Word/Excel 工具在这里登记
src/tools/a3-to-a4.js         单个工具的参数、结果、命令与流程
src/core/office-runtime.js    共享：Python/Word/OfficeKit、进程、预览、临时目录
src/core/paths.js             共享：路径与不覆盖的输出命名
scripts/a3-to-a4/split.py     能力的纯 CLI 实现（可用任何语言重写）
scripts/shared/word_to_pdf.ps1 共享的 Word→PDF 适配器
docs/ARCHITECTURE.md          扩展步骤、命名约定、边界
```

后续新增 Word/Excel 能力时，不需要把逻辑继续堆进入口文件：新增一个工具模块、一个脚本目录、在注册表中加一行即可复用现有运行时。详见 [架构与扩展指南](docs/ARCHITECTURE.md)。

## 开发

```text
npm test
```

仓库不依赖构建步骤，Node 直接加载 ESM。许可证：MIT。
