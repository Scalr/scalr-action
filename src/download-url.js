// Versions come from action inputs, the Scalr API and a GitHub redirect. They
// end up in URL paths and tool-cache directory names, so anything but a plain
// semver (e.g. "../") must be rejected before it is used.
const VERSION_PATTERN = /^\d+\.\d+\.\d+(-[0-9A-Za-z]+(\.[0-9A-Za-z]+)*)?$/;

function assertSafeVersion(version, label = "version") {
  if (typeof version !== "string" || !VERSION_PATTERN.test(version)) {
    throw new Error(
      `Invalid ${label} '${version}': expected a semantic version such as 1.6.2 or 1.7.0-rc1`
    );
  }
  return version;
}

function buildTerraformDownloadUrl(version, platform, arch) {
  assertSafeVersion(version, "Terraform version");
  return `https://releases.hashicorp.com/terraform/${version}/terraform_${version}_${platform}_${arch}.zip`;
}

function buildTerraformChecksumsUrl(version) {
  assertSafeVersion(version, "Terraform version");
  return `https://releases.hashicorp.com/terraform/${version}/terraform_${version}_SHA256SUMS`;
}

function buildOpenTofuDownloadUrl(version, platform, arch) {
  assertSafeVersion(version, "OpenTofu version");
  return `https://github.com/opentofu/opentofu/releases/download/v${version}/tofu_${version}_${platform}_${arch}.zip`;
}

function buildOpenTofuChecksumsUrl(version) {
  assertSafeVersion(version, "OpenTofu version");
  return `https://github.com/opentofu/opentofu/releases/download/v${version}/tofu_${version}_SHA256SUMS`;
}

function buildScalrCliDownloadUrl(version, platform, arch) {
  assertSafeVersion(version, "Scalr CLI version");
  return `https://github.com/Scalr/scalr-cli/releases/download/v${version}/scalr-cli_${version}_${platform}_${arch}.zip`;
}

function buildScalrCliChecksumsUrl(version) {
  assertSafeVersion(version, "Scalr CLI version");
  return `https://github.com/Scalr/scalr-cli/releases/download/v${version}/scalr-cli_${version}_SHA256SUMS`;
}

module.exports = {
  assertSafeVersion,
  buildOpenTofuChecksumsUrl,
  buildOpenTofuDownloadUrl,
  buildScalrCliChecksumsUrl,
  buildScalrCliDownloadUrl,
  buildTerraformChecksumsUrl,
  buildTerraformDownloadUrl,
};
