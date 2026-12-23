const crypto = require("crypto");
const fs = require("fs");

function parseChecksums(text) {
  const checksums = new Map();
  for (const line of String(text).split(/\r?\n/)) {
    const match = line.trim().match(/^([0-9a-fA-F]{64})\s+\*?(\S+)$/);
    if (match) checksums.set(match[2], match[1].toLowerCase());
  }
  return checksums;
}

function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    fs.createReadStream(filePath)
      .on("error", reject)
      .on("data", (chunk) => hash.update(chunk))
      .on("end", () => resolve(hash.digest("hex")));
  });
}

// Verify a downloaded release archive against the SHA256SUMS file published
// next to it. Fails closed: a missing checksums file or entry aborts the run.
// The checksums file goes through downloadTool, which retries network errors.
async function verifyDownloadChecksum({
  archivePath,
  checksumsUrl,
  fileName,
  toolcacheModule,
}) {
  let checksumsPath;
  try {
    checksumsPath = await toolcacheModule.downloadTool(checksumsUrl);
  } catch (error) {
    throw new Error(
      `Failed to download checksums from ${checksumsUrl}: ${error.message}`
    );
  }

  const checksums = await fs.promises.readFile(checksumsPath, "utf8");
  const expected = parseChecksums(checksums).get(fileName);
  if (!expected) {
    throw new Error(`No checksum for ${fileName} in ${checksumsUrl}`);
  }

  const actual = await sha256File(archivePath);
  if (actual !== expected) {
    throw new Error(
      `Checksum mismatch for ${fileName}: expected ${expected}, got ${actual}`
    );
  }
}

module.exports = {
  parseChecksums,
  verifyDownloadChecksum,
};
