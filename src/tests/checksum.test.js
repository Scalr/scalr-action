const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { parseChecksums, verifyDownloadChecksum } = require("../checksum");

const CHECKSUMS_URL = "https://example.com/SHA256SUMS";

const sha = (text) => crypto.createHash("sha256").update(text).digest("hex");

function writeTempFile(contents) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scalr-action-"));
  const file = path.join(dir, "file");
  fs.writeFileSync(file, contents);
  return file;
}

function toolcacheServing(checksums) {
  return {
    downloadTool: async (url) => {
      assert.equal(url, CHECKSUMS_URL);
      return writeTempFile(checksums);
    },
  };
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
  await verifyDownloadChecksum({
    archivePath: writeTempFile("good"),
    checksumsUrl: CHECKSUMS_URL,
    fileName: "tool.zip",
    toolcacheModule: toolcacheServing(`${sha("good")}  tool.zip\n`),
  });
});

test("verifyDownloadChecksum rejects a tampered archive", async () => {
  await assert.rejects(
    verifyDownloadChecksum({
      archivePath: writeTempFile("tampered"),
      checksumsUrl: CHECKSUMS_URL,
      fileName: "tool.zip",
      toolcacheModule: toolcacheServing(`${sha("good")}  tool.zip\n`),
    }),
    /Checksum mismatch for tool.zip/
  );
});

test("verifyDownloadChecksum fails closed without a checksum entry or file", async () => {
  const archivePath = writeTempFile("good");
  await assert.rejects(
    verifyDownloadChecksum({
      archivePath,
      checksumsUrl: CHECKSUMS_URL,
      fileName: "tool.zip",
      toolcacheModule: toolcacheServing(`${sha("good")}  other.zip\n`),
    }),
    /No checksum for tool.zip/
  );
  await assert.rejects(
    verifyDownloadChecksum({
      archivePath,
      checksumsUrl: CHECKSUMS_URL,
      fileName: "tool.zip",
      toolcacheModule: {
        downloadTool: async () => {
          throw new Error("Unexpected HTTP response: 404");
        },
      },
    }),
    /Failed to download checksums .*SHA256SUMS: Unexpected HTTP response: 404/
  );
});
