import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const SCRIPT = fileURLToPath(new URL("./pdf-pages.jxa.js", import.meta.url));

// [{ page, quote }]마다 { image, boxes }를 돌려준다. 맥의 PDFKit을 쓰므로 맥에서만 된다.
export async function renderPages(pdf, jobs) {
  const dir = await mkdtemp(join(tmpdir(), "quiz-pdf-"));
  try {
    const path = join(dir, "document.pdf");
    await writeFile(path, pdf);
    const { stdout } = await promisify(execFile)(
      "/usr/bin/osascript",
      ["-l", "JavaScript", SCRIPT, path, JSON.stringify(jobs)],
      { timeout: 30_000, maxBuffer: 100 * 1024 * 1024 }
    );
    return JSON.parse(stdout);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
