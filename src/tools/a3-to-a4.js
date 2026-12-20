import fs from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";

import { SCRIPT_PATHS } from "../core/office-runtime.js";
import { quotePath, resultFromError, uniqueSiblingPdf } from "../core/paths.js";

const TOOL_NAME = "office_a3_to_a4_split";
const COMMAND_NAME = "a3toa4";

const OUTPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    ok: { type: "boolean" },
    message: { type: "string" },
    inputPath: { type: "string" },
    outputPath: { type: "string" },
    sourceSheets: { type: "number" },
    outputPages: { type: "number" },
    scale: { type: "number" },
    scaleAuto: { type: "boolean" },
    marginMm: { type: "number" },
  },
  required: [
    "ok",
    "message",
    "inputPath",
    "outputPath",
    "sourceSheets",
    "outputPages",
    "scale",
    "scaleAuto",
    "marginMm",
  ],
};

async function splitA3ToA4(args, { signal, runtime }) {
  if (!args || typeof args.inputPath !== "string" || !args.inputPath.trim()) {
    throw new Error("缺少 inputPath：请给出 A3 横向试卷的绝对路径。");
  }
  const rawInput = quotePath(args.inputPath);
  if (!path.isAbsolute(rawInput)) throw new Error("inputPath 必须是本机绝对路径。");
  const inputPath = path.resolve(rawInput);
  const inputStat = await fs.stat(inputPath).catch(() => null);
  if (!inputStat?.isFile()) throw new Error(`找不到输入文件：${inputPath}`);
  const extension = path.extname(inputPath).toLowerCase();
  if (![".pdf", ".doc", ".docx"].includes(extension)) {
    throw new Error("目前只支持 .pdf、.doc 和 .docx 的 A3 横向试卷。");
  }

  const marginMm = args.marginMm === undefined ? 5 : Number(args.marginMm);
  if (!Number.isFinite(marginMm) || marginMm < 0 || marginMm > 30) {
    throw new Error("marginMm 须为 0～30 之间的数字（默认 5）。");
  }
  let requestedScale;
  if (args.scale !== undefined && args.scale !== null) {
    requestedScale = Number(args.scale);
    if (!Number.isFinite(requestedScale) || requestedScale < 0.5 || requestedScale > 1.5) {
      throw new Error("scale 须为 0.5～1.5 之间的数字；不填时按内容自动计算。");
    }
  }

  let outputPath;
  if (args.outputPdf !== undefined && args.outputPdf !== null) {
    const rawOutput = quotePath(args.outputPdf);
    if (!rawOutput || !path.isAbsolute(rawOutput)) throw new Error("outputPdf 必须是绝对路径。");
    outputPath = path.resolve(rawOutput);
    if (path.extname(outputPath).toLowerCase() !== ".pdf") {
      throw new Error("outputPdf 必须以 .pdf 结尾。");
    }
    if (existsSync(outputPath)) {
      throw new Error(`输出文件已存在，未覆盖：${outputPath}`);
    }
    await fs.mkdir(path.dirname(outputPath), { recursive: true });
  } else {
    outputPath = uniqueSiblingPdf(inputPath);
  }

  const tempRoot = await runtime.makeTempDir("dsh-office-a3a4-");
  const previewDir = path.join(tempRoot, "previews");
  await fs.mkdir(previewDir, { recursive: true });
  try {
    const sourceBytes = await fs.readFile(inputPath);
    let pdfBytes;
    if (extension === ".pdf") {
      pdfBytes = sourceBytes;
    } else {
      pdfBytes = await runtime.convertWordToPdf(
        inputPath,
        sourceBytes,
        extension.slice(1),
        path.join(tempRoot, "from-word.pdf"),
        signal,
      );
    }
    const sourcePdf = path.join(tempRoot, "source.pdf");
    await fs.writeFile(sourcePdf, pdfBytes);

    // Preview one A3 sheet per call to stay within the renderer's total pixel
    // limit and support longer papers.  Previews are used only for measuring
    // whitespace and ink bounds; the output is rebuilt from vector PDF data.
    let renderWarning = "";
    try {
      const sheetCount = await runtime.pdfPageCount(sourcePdf, signal);
      for (let sheet = 1; sheet <= sheetCount; sheet += 1) {
        const rendered = await runtime.renderPdfPages(pdfBytes, { pages: [sheet], signal });
        if (!rendered.images.length) throw new Error(`PDF 第 ${sheet} 张没有渲染结果。`);
        const target = path.join(previewDir, `page-${String(sheet).padStart(4, "0")}.png`);
        await fs.writeFile(target, rendered.images[0].png);
      }
    } catch (renderError) {
      if (signal?.aborted) throw signal.reason ?? renderError;
      renderWarning = `（版面预览失败：${renderError instanceof Error ? renderError.message : String(renderError)}）`;
    }
    if (!existsSync(previewDir) || (await fs.readdir(previewDir)).length === 0) {
      throw new Error(`无法渲染版面预览，未生成输出，原文件未修改。${renderWarning}`);
    }

    const pythonArgs = [
      "--input",
      sourcePdf,
      "--output",
      outputPath,
      "--previews",
      previewDir,
      "--margin-mm",
      String(marginMm),
      "--title",
      path.basename(inputPath, path.extname(inputPath)),
    ];
    if (requestedScale !== undefined) pythonArgs.push("--scale", String(requestedScale));
    const python = await runtime.runPython(SCRIPT_PATHS.a3ToA4, pythonArgs, { signal });
    if (python.code !== 0) {
      const detail = (python.stderr || python.stdout || "拆分脚本未知错误").trim();
      throw new Error(detail.replace(/^A3 拆 A4 失败：/, "") || "拆分失败。");
    }
    const lastLine = python.stdout.trim().split(/\r?\n/).filter(Boolean).at(-1);
    let analysis;
    try {
      analysis = JSON.parse(lastLine);
    } catch {
      throw new Error(`拆分脚本返回了无法解析的结果：${python.stdout.slice(0, 500)}`);
    }
    const outputStat = await fs.stat(outputPath).catch(() => null);
    if (!outputStat?.isFile() || outputStat.size < 1000) {
      throw new Error("拆分脚本结束但没有生成有效的 PDF。");
    }

    const percent = (analysis.scale * 100).toFixed(1).replace(/\.0$/, "");
    const message =
      `已把 ${analysis.sourceSheets} 张 A3 横向页拆成 ${analysis.outputPages} 页 A4 竖向 PDF` +
      `（每张 A3 拆为左右两页，顺序不变）；${analysis.scaleAuto ? "自动" : "指定"}等比缩放 ${percent}%` +
      `，留白约 ${marginMm} 毫米。原文件未修改。\n输出：${outputPath}`;
    return {
      ok: true,
      message,
      inputPath,
      outputPath,
      sourceSheets: analysis.sourceSheets,
      outputPages: analysis.outputPages,
      scale: analysis.scale,
      scaleAuto: analysis.scaleAuto,
      marginMm,
    };
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true }).catch(() => {});
  }
}

const a3ToA4 = {
  id: "a3-to-a4",
  tool: {
    name: TOOL_NAME,
    description:
      "把 A3 横向双栏试卷（本机 .doc、.docx 或 .pdf）自动拆成 A4 竖向打印版 PDF。每条 A3 横向页生成两页 A4竖版，按原第1、2…页顺序输出；自动识别两栏之间的空白，等比缩放并居中留白至约5毫米，不改原文件。用户要拆A3试卷、转成A4竖版或生成A4打印版时调用。需要本机绝对路径。",
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        inputPath: {
          type: "string",
          description: "A3 横向双栏试卷的绝对路径（.doc / .docx / .pdf）。",
        },
        outputPdf: {
          type: "string",
          description: "可选：输出 PDF 的绝对路径；省略时在源文件旁生成不重名的“_A4竖版拆分.pdf”。",
        },
        scale: {
          type: "number",
          description: "可选：等比缩放系数；省略时自动按内容算出能留出安全边距的最大比例（不超过1）。",
        },
        marginMm: {
          type: "number",
          description: "可选：自动缩放时保留的最小安全边距，单位毫米，默认5。",
        },
      },
      required: ["inputPath"],
    },
    output: {
      schema: OUTPUT_SCHEMA,
      render: (_args, value) => [{ type: "text", text: value.message }],
    },
    timeoutMs: 240000,
    async execute(args, exec, runtime) {
      return await splitA3ToA4(args, { signal: exec?.signal, runtime });
    },
  },
  commands: [
    {
      name: COMMAND_NAME,
      description: "把 A3 横向双栏试卷拆成 A4 竖向打印版 PDF",
      input: { hint: "A3 试卷的绝对路径（.doc / .docx / .pdf）" },
      async handler({ rawInput, signal }, runtime) {
        try {
          const inputPath = quotePath(rawInput);
          if (!inputPath) return { kind: "error", text: "用法：/a3toa4 <A3试卷的绝对路径>" };
          const result = await splitA3ToA4({ inputPath }, { signal, runtime });
          return { kind: "success", text: result.message };
        } catch (error) {
          return resultFromError(error);
        }
      },
    },
  ],
};

export default a3ToA4;
