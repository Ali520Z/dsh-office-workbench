/**
 * Office Workbench — composition root only.
 *
 * Tool definitions live in src/tools/<feature>.js and shared document
 * plumbing lives in src/core/.  Adding a Word or Excel feature should not
 * require editing process, conversion, or registration mechanics here.
 */
import { createOfficeRuntime } from "./src/core/office-runtime.js";
import { OFFICE_TOOLS } from "./src/tools/index.js";

export function apply(ctx) {
  const runtime = createOfficeRuntime(ctx);

  try {
    ctx.inject(["tools"], (inner) => {
      for (const pack of OFFICE_TOOLS) {
        try {
          inner.tools.register({
            ...pack.tool,
            execute: (args, exec) => pack.tool.execute(args, exec, runtime),
          });
        } catch {
          /* One malformed or conflicting tool must not hide the others. */
        }
      }
    });
  } catch {
    /* Optional services: keep loading in profiles without a tool registry. */
  }

  try {
    ctx.inject(["commands"], (inner) => {
      for (const pack of OFFICE_TOOLS) {
        for (const command of pack.commands ?? []) {
          try {
            inner.commands.register({
              ...command,
              handler: (input) => command.handler(input, runtime),
            });
          } catch {
            /* Commands are optional on headless compositions. */
          }
        }
      }
    });
  } catch {
    /* The plugin can still expose model-callable tools. */
  }
}
