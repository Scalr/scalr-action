const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { parseChecksums, verifyDownloadChecksum } = require("../checksum");

const sha = (text) => crypto.createHash("sha256").update(text).digest("hex");

function writeArchive(contents) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scalr-action-"));
  const file = path.join(dir, "archive.zip");
  fs.writeFileSync(file, contents);
  return file;
}

function sumsResponse(text) {
  return async () => ({ ok: true, text: async () => text });
}

test("parseChecksums reads sha256sum output, including binary-mode entries", () => {
  const sums = parseChecksums(
    `${"a".repeat(64)}  tofu_1.0.0_linux_amd64.zip\n${"B".repeat(64)} *tofu_1.0.0_darwin_arm64.zip\nnot a line\n`
  );
  assert.equal(sums.get("tofu_1.0.0_linux_amd64.zip"), "a".repeat(64));
  assert.equal(sums.get("tofu_1.0.0_darwin_arm64.zip"), "b".repeat(64));
  assert.equal(sums.size, 2);
});

test("verifyDownloadChecksum accepts a matching archive", async () => {
  const archivePath = writeArchive("good");
  await verifyDownloadChecksum({
    archivePath,
    checksumsUrl: "https://example.com/SHA256SUMS",
    fetchImpl: sumsResponse(`${sha("good")}  tool.zip\n`),
    fileName: "tool.zip",
  });
});

test("verifyDownloadChecksum rejects a tampered archive", async () => {
  const archivePath = writeArchive("tampered");
  await assert.rejects(
    verifyDownloadChecksum({
      archivePath,
      checksumsUrl: "https://example.com/SHA256SUMS",
      fetchImpl: sumsResponse(`${sha("good")}  tool.zip\n`),
      fileName: "tool.zip",
    }),
    /Checksum mismatch for tool.zip/
  );
});

test("verifyDownloadChecksum fails closed without a checksum entry or file", async () => {
  const archivePath = writeArchive("good");
  await assert.rejects(
    verifyDownloadChecksum({
      archivePath,
      checksumsUrl: "https://example.com/SHA256SUMS",
      fetchImpl: sumsResponse(`${sha("good")}  other.zip\n`),
      fileName: "tool.zip",
    }),
    /No checksum for tool.zip/
  );
  await assert.rejects(
    verifyDownloadChecksum({
      archivePath,
      checksumsUrl: "https://example.com/SHA256SUMS",
      fetchImpl: async () => ({ ok: false, status: 404, statusText: "Not Found" }),
      fileName: "tool.zip",
    }),
    /Failed to download checksums .* 404 Not Found/
  );
});
