/**
 * Shared Office runtime.
 *
 * Tool modules talk to this layer instead of locating binaries, spawning
 * processes, or touching temporary folders themselves.  Future Word/Excel
 * tools can reuse runPython(), convertWordToPdf(), renderPdfPages(), and the
 * Office Kit bridge while loading their own scripts from scripts/<feature>/.
 */
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

export const SCRIPT_PATHS = Object.freeze({
  wordToPdf: path.join(PLUGIN_ROOT, "scripts", "shared", "word_to_pdf.ps1"),
  a3ToA4: path.join(PLUGIN_ROOT, "scripts", "a3-to-a4", "split.py"),
});

const PYTHON_ENV = Object.freeze({
  PYTHONUTF8: "1",
  PYTHONIOENCODING: "utf-8",
});

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

export function resolvePython() {
  const candidates = [
    process.env.DSH_PYTHON_EXECUTABLE,
    path.join(
      process.env.DSH_HOME || path.join(os.homedir(), ".dsh"),
      "dsh-runtimes",
      "dsh-primary-runtime",
      "dependencies",
      "python",
      "python.exe",
    ),
    "python.exe",
  ];
  for (const candidate of candidates) {
    if (!candidate) continue;
    if (!candidate.includes(path.sep) || existsSync(candidate)) return candidate;
  }
  throw new Error("找不到 DSH 自带的 Python 运行时，无法启动 Office 工具脚本。");
}

export function resolveWindowsPowerShell() {
  const root = process.env.SystemRoot || process.env.WINDIR || "C:\\Windows";
  const full = path.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  return existsSync(full) ? full : "powershell.exe";
}

/** Run a process without showing a console window; rejects only on spawn errors. */
export function runProcess(executable, args, { signal, env, maxOutput = 8 * 1024 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, ...env },
      signal,
    });
    const out = [];
    const err = [];
    let size = 0;
    const collect = (bucket) => (chunk) => {
      size += chunk.length;
      if (size > maxOutput) {
        child.kill();
        return;
      }
      bucket.push(chunk);
    };
    child.stdout.on("data", collect(out));
    child.stderr.on("data", collect(err));
    child.on("error", reject);
    child.on("close", (code, terminationSignal) => {
      resolve({
        code,
        signal: terminationSignal,
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
      });
    });
  });
}

export function makeOfficeSource(bytes) {
  const digest = sha256(bytes);
  return {
    key: `dsh-office-workbench:${digest}`,
    version: digest,
    bytes: bytes.length,
    async read(signal, maxBytes) {
      if (signal?.aborted) throw signal.reason ?? new Error("aborted");
      if (bytes.length > maxBytes) throw new Error("源文件超过 Office 转换器允许的大小。");
      return { bytes: new Uint8Array(bytes), version: digest };
    },
  };
}

export class OfficeRuntime {
  constructor(ctx) {
    this.ctx = ctx;
    this.python = resolvePython();
  }

  get officeKit() {
    return this.ctx.get("officeKit");
  }

  /** Create a scratch folder owned by one tool invocation. */
  async makeTempDir(prefix = "dsh-office-") {
    return await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  }

  /** Run the bundled Python runtime against any script shipped by the plugin. */
  async runPython(scriptPath, args = [], { signal, maxOutput } = {}) {
    return await runProcess(this.python, ["-X", "utf8", scriptPath, ...args], {
      signal,
      env: PYTHON_ENV,
      maxOutput,
    });
  }

  async pdfPageCount(pdfPath, signal) {
    const result = await runProcess(
      this.python,
      [
        "-X",
        "utf8",
        "-c",
        "from pypdf import PdfReader; import sys; print(len(PdfReader(sys.argv[1]).pages))",
        pdfPath,
      ],
      { signal, env: PYTHON_ENV },
    );
    if (result.code !== 0) throw new Error((result.stderr || result.stdout || "PDF 检查失败").trim());
    const count = Number.parseInt(result.stdout.trim().split(/\r?\n/).at(-1), 10);
    if (!Number.isInteger(count) || count < 1) throw new Error("无法读取 PDF 页数。");
    return count;
  }

  /**
   * Export a Word document to a temporary PDF.  Desktop Word is preferred
   * because it is the layout authority; Office Kit is the fallback for hosts
   * without Word.  The source document is opened read-only.
   */
  async convertWordToPdf(inputPath, inputBytes, extension, outputPdf, signal) {
    let wordError;
    try {
      const result = await runProcess(
        resolveWindowsPowerShell(),
        [
          "-NoProfile",
          "-NonInteractive",
          "-ExecutionPolicy",
          "Bypass",
          "-File",
          SCRIPT_PATHS.wordToPdf,
          "-InputPath",
          inputPath,
          "-OutputPdf",
          outputPdf,
        ],
        { signal },
      );
      if (result.code !== 0) {
        const detail = (result.stderr || result.stdout || "").trim().split(/\r?\n/).slice(-3).join(" ");
        throw new Error(`Word 导出 PDF 失败${detail ? `：${detail}` : "。"}`);
      }
      return await fs.readFile(outputPdf);
    } catch (error) {
      if (signal?.aborted) throw signal.reason ?? error;
      wordError = error;
    }

    const office = this.officeKit;
    if (!office || typeof office.convert !== "function") {
      throw new Error(
        `把 Word 转为 PDF 失败：${wordError instanceof Error ? wordError.message : String(wordError)}；当前没有可用的 Office 转换服务。`,
      );
    }
    try {
      const converted = await office.convert(
        { extension, priority: "foreground", source: makeOfficeSource(inputBytes) },
        signal,
      );
      if (!converted?.pdf?.length) throw new Error("Office 转换服务没有返回 PDF。");
      return Buffer.from(converted.pdf);
    } catch (officeError) {
      throw new Error(
        `把 Word 转为 PDF 失败：${wordError instanceof Error ? wordError.message : String(wordError)}；` +
          `Office 转换器也失败：${officeError instanceof Error ? officeError.message : String(officeError)}`,
      );
    }
  }

  /**
   * Render selected PDF pages through the live Office Kit service.  Limits
   * stay below the provider's per-call pixel cap; callers can request pages
   * one at a time (the A3 splitter does).
   */
  async renderPdfPages(pdfBytes, { pages, dpi = 120, signal } = {}) {
    const office = this.officeKit;
    if (!office || typeof office.renderImages !== "function") {
      throw new Error("当前会话没有可用的版面渲染服务。");
    }
    return await office.renderImages(
      {
        extension: "pdf",
        source: makeOfficeSource(pdfBytes),
        renderer: "libreoffice",
        ...(pages ? { pages } : {}),
        dpi,
        maxImages: pages?.length || 200,
        maxPixels: 16_000_000,
        maxDimension: 4096,
        maxBytes: 24 * 1024 * 1024,
      },
      signal,
    );
  }
}

export function createOfficeRuntime(ctx) {
  return new OfficeRuntime(ctx);
}
