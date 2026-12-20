/**
 * Tool registry.
 *
 * Add a new Word/Excel tool by creating ./<tool-id>.js (default-exporting
 * { id, tool, commands? }) and appending it to this list.  index.js is the
 * only wiring layer; tools should use the shared OfficeRuntime for processes,
 * conversion, rendering, temporary folders, and file naming.
 */
import a3ToA4 from "./a3-to-a4.js";

export const OFFICE_TOOLS = Object.freeze([a3ToA4]);
