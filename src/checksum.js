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

function sha256File(filePath, fsModule = fs) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    fsModule
      .createReadStream(filePath)
      .on("error", reject)
      .on("data", (chunk) => hash.update(chunk))
      .on("end", () => resolve(hash.digest("hex")));
  });
}

// Verify a downloaded release archive against the SHA256SUMS file published
// next to it. Fails closed: a missing checksums file or entry aborts the run.
async function verifyDownloadChecksum({
  archivePath,
  checksumsUrl,
  fileName,
  fetchImpl = fetch,
  sha256FileImpl = sha256File,
}) {
  const response = await fetchImpl(checksumsUrl);
  if (!response.ok) {
    throw new Error(
      `Failed to download checksums from ${checksumsUrl}: ${response.status} ${response.statusText}`
    );
  }

  const expected = parseChecksums(await response.text()).get(fileName);
  if (!expected) {
    throw new Error(`No checksum for ${fileName} in ${checksumsUrl}`);
  }

  const actual = await sha256FileImpl(archivePath);
  if (actual !== expected) {
    throw new Error(
      `Checksum mismatch for ${fileName}: expected ${expected}, got ${actual}`
    );
  }
}

module.exports = {
  parseChecksums,
  sha256File,
  verifyDownloadChecksum,
};
