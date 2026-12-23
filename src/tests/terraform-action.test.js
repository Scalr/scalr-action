const test = require("node:test");
const assert = require("node:assert/strict");

const {
  getHomeDir,
  getTerraformRcPath,
  getWrapperSourcePath,
  main: realMain,
  resolveLatestScalrCliVersion,
  runAction: realRunAction,
  validateWorkspaceInputs,
  validateRequestedVersion,
} = require("../terraform");

// The fake toolcache returns placeholder archive paths, so skip checksum
// verification unless a test opts in with its own verifyDownloadChecksumImpl.
const skipChecksum = async () => {};
const runAction = (options) =>
  realRunAction({ verifyDownloadChecksumImpl: skipChecksum, ...options });
const main = (options) =>
  realMain({ verifyDownloadChecksumImpl: skipChecksum, ...options });

function createCore(inputs = {}) {
  const infoMessages = [];
  const exports = [];
  const outputs = [];
  const failures = [];
  const secrets = [];

  return {
    addPath: () => {},
    exportVariable: (name, value) => exports.push({ name, value }),
    getInput: (name) => inputs[name] || "",
    info: (message) => infoMessages.push(message),
    setFailed: (message) => failures.push(message),
    setOutput: (name, value) => outputs.push({ name, value }),
    setSecret: (value) => secrets.push(value),
    exports,
    failures,
    infoMessages,
    outputs,
    secrets,
  };
}

function createToolcache() {
  const cached = {};
  const downloads = [];
  const extracts = [];

  return {
    cacheDir: async (dir, toolName, version, arch) => {
      cached[`${toolName}@${version}@${arch}`] = dir;
      return dir;
    },
    downloadTool: async (url) => {
      downloads.push(url);
      return `archive:${downloads.length}`;
    },
    extractZip: async (archive) => {
      extracts.push(archive);
      return `/tool/${extracts.length}`;
    },
    find: (toolName, version, arch) =>
      cached[`${toolName}@${version}@${arch}`] || "",
    cached,
    downloads,
    extracts,
  };
}

function createFs() {
  const writes = [];
  const chmods = [];
  return {
    writeFile: async (file, contents, options) => {
      writes.push({ file, contents, options });
    },
    chmod: async (file, mode) => {
      chmods.push({ file, mode });
    },
    chmods,
    writes,
  };
}

test("resolveLatestScalrCliVersion fails on non-OK response", async () => {
  await assert.rejects(
    resolveLatestScalrCliVersion(async () => ({
      ok: false,
      status: 500,
      statusText: "Internal Server Error",
    })),
    /Failed to resolve latest Scalr CLI version: 500 Internal Server Error/
  );
});

test("validateRequestedVersion rejects auto-like explicit versions", () => {
  assert.throws(
    () => validateRequestedVersion("auto"),
    /binary_version does not support auto\/latest values/
  );
  assert.throws(
    () => validateRequestedVersion("latest"),
    /binary_version does not support auto\/latest values/
  );
  assert.doesNotThrow(() => validateRequestedVersion("1.4.7"));
});

test("validateWorkspaceInputs rejects conflicting or incomplete workspace selectors", () => {
  assert.throws(
    () =>
      validateWorkspaceInputs({
        environmentName: "prod",
        workspace: "ws-123",
        workspaceName: "network",
      }),
    /Provide either scalr_workspace or both scalr_workspace_name and scalr_environment_name, not both/
  );

  assert.throws(
    () =>
      validateWorkspaceInputs({
        environmentName: "",
        workspace: "",
        workspaceName: "network",
      }),
    /Provide both scalr_workspace_name and scalr_environment_name/
  );

  assert.doesNotThrow(() =>
    validateWorkspaceInputs({
      environmentName: "",
      workspace: "",
      workspaceName: "",
    })
  );
});

test("runAction skips autodetect when explicit binary_version is provided", async () => {
  const coreModule = createCore({
    binary_output: "false",
    binary_version: "1.11.5",
    iac_platform: "tofu",
    scalr_hostname: "example.scalr.io",
    scalr_token: "secret",
  });
  const toolcacheModule = createToolcache();
  const ioModule = {
    cp: async () => {
      throw new Error("wrapper copy should not be called");
    },
    mkdirP: async () => {},
    mv: async () => {
      throw new Error("wrapper move should not be called");
    },
  };
  const fsModule = createFs();
  let detectCalled = false;

  const result = await runAction({
    coreModule,
    detectWorkspaceVersionImpl: async () => {
      detectCalled = true;
      throw new Error("should not run");
    },
    env: { HOME: "/tmp/home" },
    fetchImpl: async () => ({
      ok: true,
      url: "https://github.com/Scalr/scalr-cli/releases/tag/v0.17.7",
    }),
    fsModule,
    ioModule,
    osModule: {
      arch: () => "x64",
      platform: () => "linux",
    },
    toolcacheModule,
  });

  assert.equal(detectCalled, false);
  assert.equal(result.iacPlatform, "tofu");
  assert.equal(result.version, "1.11.5");
  assert.deepEqual(toolcacheModule.downloads, [
    "https://github.com/Scalr/scalr-cli/releases/download/v0.17.7/scalr-cli_0.17.7_linux_amd64.zip",
    "https://github.com/opentofu/opentofu/releases/download/v1.11.5/tofu_1.11.5_linux_amd64.zip",
  ]);
  assert.deepEqual(coreModule.exports, [
    { name: "TF_IN_AUTOMATION", value: "TRUE" },
    { name: "TERRAFORM_OUTPUT", value: "false" },
    { name: "PR_COMMENT", value: "" },
  ]);
  assert.equal(fsModule.writes.length, 2);
});

test("runAction resolves workspace id from environment and workspace names", async () => {
  const coreModule = createCore({
    scalr_environment_name: "prod",
    scalr_hostname: "example.scalr.io",
    scalr_token: "secret",
    scalr_workspace_name: "network",
  });
  const toolcacheModule = createToolcache();
  const fsModule = createFs();
  let detectArgs;

  const result = await runAction({
    coreModule,
    detectWorkspaceVersionImpl: async (args) => {
      detectArgs = args;
      return { iacPlatform: "terraform", version: "1.4.7" };
    },
    env: { HOME: "/tmp/home" },
    fetchImpl: async () => ({
      ok: true,
      url: "https://github.com/Scalr/scalr-cli/releases/tag/v0.17.7",
    }),
    fsModule,
    ioModule: {
      cp: async () => {},
      mkdirP: async () => {},
      mv: async () => {},
    },
    osModule: {
      arch: () => "x64",
      platform: () => "linux",
    },
    resolveWorkspaceIdByNameImpl: async ({ environmentName, workspaceName }) => {
      assert.equal(environmentName, "prod");
      assert.equal(workspaceName, "network");
      return "ws-lookup";
    },
    toolcacheModule,
  });

  assert.equal(result.workspace, "ws-lookup");
  assert.equal(detectArgs.workspace, "ws-lookup");
  assert.equal(typeof detectArgs.spawnCommand, "function");
});

test("main reports a clear error when binary_version is set to auto", async () => {
  const coreModule = createCore({
    binary_version: "auto",
    scalr_hostname: "example.scalr.io",
    scalr_token: "secret",
  });

  await main({
    coreModule,
    env: { HOME: "/tmp/home" },
    fetchImpl: async () => {
      throw new Error("fetch should not run");
    },
  });

  assert.deepEqual(coreModule.failures, [
    "binary_version does not support auto/latest values; leave it empty and provide scalr_workspace for autodetect",
  ]);
});

test("runAction autodetects Terraform version and installs wrapper using custom rc path", async () => {
  const coreModule = createCore({
    binary_output: "true",
    binary_wrapper: "true",
    scalr_hostname: "example.scalr.io",
    scalr_token: "secret",
    scalr_workspace: "ws-123",
  });
  const toolcacheModule = createToolcache();
  const fsModule = createFs();
  const copied = [];
  const moved = [];
  const createdDirs = [];

  const result = await runAction({
    coreModule,
    detectWorkspaceVersionImpl: async ({ workspace, spawnCommand }) => {
      assert.equal(workspace, "ws-123");
      assert.equal(typeof spawnCommand, "function");
      return { iacPlatform: "terraform", version: "1.4.7" };
    },
    entryFilePath: "/workspace/src/terraform.js",
    env: {
      HOME: "/tmp/home",
      TF_CLI_CONFIG_FILE: "/tmp/custom.tfrc",
    },
    fetchImpl: async () => ({
      ok: true,
      url: "https://github.com/Scalr/scalr-cli/releases/tag/v0.17.7",
    }),
    fsModule,
    ioModule: {
      cp: async (source, target) => copied.push({ source, target }),
      mkdirP: async (dir) => createdDirs.push(dir),
      mv: async (source, target) => moved.push({ source, target }),
    },
    osModule: {
      arch: () => "x64",
      platform: () => "win32",
    },
    toolcacheModule,
  });

  assert.equal(result.iacPlatform, "terraform");
  assert.equal(result.version, "1.4.7");
  assert.equal(result.terraformRcPath, "/tmp/custom.tfrc");
  assert.deepEqual(toolcacheModule.downloads, [
    "https://github.com/Scalr/scalr-cli/releases/download/v0.17.7/scalr-cli_0.17.7_windows_amd64.zip",
    "https://releases.hashicorp.com/terraform/1.4.7/terraform_1.4.7_windows_amd64.zip",
  ]);
  assert.deepEqual(moved, [
    {
      source: "/tool/2/terraform.exe",
      target: "/tool/2/terraform-bin.exe",
    },
  ]);
  assert.equal(copied.length, 1);
  assert.match(copied[0].source, /src[\\/]wrapper\.js$/);
  assert.equal(copied[0].target, "/tool/2/terraform");
  assert.deepEqual(createdDirs, ["/tmp/home/.scalr", "/tmp"]);
});

test("runAction uses USERPROFILE for Scalr config on Windows when HOME is unset", async () => {
  const coreModule = createCore({
    binary_output: "false",
    binary_version: "1.4.7",
    iac_platform: "terraform",
    scalr_hostname: "example.scalr.io",
    scalr_token: "secret",
  });
  const toolcacheModule = createToolcache();
  const fsModule = createFs();
  const createdDirs = [];

  const result = await runAction({
    coreModule,
    env: {
      APPDATA: "C:\\Users\\runner\\AppData\\Roaming",
      USERPROFILE: "C:\\Users\\runneradmin",
    },
    fetchImpl: async () => ({
      ok: true,
      url: "https://github.com/Scalr/scalr-cli/releases/tag/v0.17.7",
    }),
    fsModule,
    ioModule: {
      cp: async () => {},
      mkdirP: async (dir) => createdDirs.push(dir),
      mv: async () => {},
    },
    osModule: {
      arch: () => "x64",
      homedir: () => "C:\\fallback-home",
      platform: () => "win32",
    },
    toolcacheModule,
  });

  assert.equal(result.terraformRcPath, "C:\\Users\\runner\\AppData\\Roaming/terraform.rc");
  assert.deepEqual(createdDirs, ["C:\\Users\\runneradmin/.scalr", "C:\\Users\\runner\\AppData\\Roaming"]);
  assert.equal(fsModule.writes[0].file, "C:\\Users\\runneradmin/.scalr/scalr.conf");
});

test("main reports missing workspace when autodetect is requested", async () => {
  const coreModule = createCore({
    scalr_hostname: "example.scalr.io",
    scalr_token: "secret",
  });

  await main({
    coreModule,
    env: { HOME: "/tmp/home" },
    fetchImpl: async () => ({
      ok: true,
      url: "https://github.com/Scalr/scalr-cli/releases/tag/v0.17.7",
    }),
    fsModule: createFs(),
    ioModule: { cp: async () => {}, mkdirP: async () => {}, mv: async () => {} },
    osModule: {
      arch: () => "x64",
      platform: () => "linux",
    },
    toolcacheModule: {
      cacheDir: async (dir) => dir,
      downloadTool: async () => "archive",
      extractZip: async () => "/tool/path",
      find: () => "",
    },
  });

  assert.deepEqual(coreModule.failures, [
    "Please specify workspace to autodetect OpenTofu/Terraform version",
  ]);
});

test("main reports a clear error when workspace id and name inputs are both provided", async () => {
  const coreModule = createCore({
    scalr_environment_name: "prod",
    scalr_hostname: "example.scalr.io",
    scalr_token: "secret",
    scalr_workspace: "ws-123",
    scalr_workspace_name: "network",
  });

  await main({
    coreModule,
    env: { HOME: "/tmp/home" },
    fetchImpl: async () => {
      throw new Error("fetch should not run");
    },
  });

  assert.deepEqual(coreModule.failures, [
    "Provide either scalr_workspace or both scalr_workspace_name and scalr_environment_name, not both",
  ]);
});

test("main reports a clear error when only one workspace name input is provided", async () => {
  const coreModule = createCore({
    scalr_hostname: "example.scalr.io",
    scalr_token: "secret",
    scalr_workspace_name: "network",
  });

  await main({
    coreModule,
    env: { HOME: "/tmp/home" },
    fetchImpl: async () => {
      throw new Error("fetch should not run");
    },
  });

  assert.deepEqual(coreModule.failures, [
    "Provide both scalr_workspace_name and scalr_environment_name to resolve a workspace by name",
  ]);
});

test("getTerraformRcPath uses platform defaults when TF_CLI_CONFIG_FILE is unset", () => {
  assert.equal(
    getTerraformRcPath({
      env: { APPDATA: "C:\\Users\\runner\\AppData\\Roaming" },
      iacPlatform: "terraform",
      platform: "windows",
    }),
    "C:\\Users\\runner\\AppData\\Roaming/terraform.rc"
  );
  assert.equal(
    getTerraformRcPath({
      env: { HOME: "/home/runner" },
      iacPlatform: "tofu",
      platform: "linux",
    }),
    "/home/runner/.tofurc"
  );
});

test("getHomeDir falls back across common runner env vars", () => {
  assert.equal(
    getHomeDir({
      env: { HOME: "/home/runner" },
      osModule: { homedir: () => "/fallback" },
    }),
    "/home/runner"
  );
  assert.equal(
    getHomeDir({
      env: { USERPROFILE: "C:\\Users\\runneradmin" },
      osModule: { homedir: () => "C:\\fallback" },
    }),
    "C:\\Users\\runneradmin"
  );
  assert.equal(
    getHomeDir({
      env: { HOMEDRIVE: "C:", HOMEPATH: "\\Users\\runneradmin" },
      osModule: { homedir: () => "C:\\fallback" },
    }),
    "C:\\Users\\runneradmin"
  );
  assert.equal(
    getHomeDir({
      env: {},
      osModule: { homedir: () => "/fallback" },
    }),
    "/fallback"
  );
});

test("runAction masks the Scalr token as a secret", async () => {
  const coreModule = createCore({
    binary_output: "false",
    binary_version: "1.4.7",
    iac_platform: "terraform",
    scalr_hostname: "example.scalr.io",
    scalr_token: "super-secret-token",
  });

  await runAction({
    coreModule,
    env: { HOME: "/tmp/home" },
    fetchImpl: async () => ({
      ok: true,
      url: "https://github.com/Scalr/scalr-cli/releases/tag/v0.17.7",
    }),
    fsModule: createFs(),
    ioModule: { cp: async () => {}, mkdirP: async () => {}, mv: async () => {} },
    osModule: { arch: () => "x64", platform: () => "linux" },
    toolcacheModule: createToolcache(),
  });

  assert.deepEqual(coreModule.secrets, ["super-secret-token"]);
});

test("runAction obtains a Scalr token via OIDC when scalr_token is empty", async () => {
  const coreModule = createCore({
    binary_output: "false",
    binary_version: "1.4.7",
    iac_platform: "terraform",
    scalr_hostname: "example.scalr.io",
    scalr_service_account_email: "sa@example.com",
    scalr_oidc_audience: "https://github.com/acme",
  });
  const fsModule = createFs();
  let oidcArgs;

  await runAction({
    coreModule,
    env: { HOME: "/tmp/home" },
    fetchImpl: async () => ({
      ok: true,
      url: "https://github.com/Scalr/scalr-cli/releases/tag/v0.17.7",
    }),
    fsModule,
    ioModule: { cp: async () => {}, mkdirP: async () => {}, mv: async () => {} },
    osModule: { arch: () => "x64", platform: () => "linux" },
    resolveScalrTokenFromOidcImpl: async (args) => {
      oidcArgs = args;
      return "oidc-scalr-token";
    },
    toolcacheModule: createToolcache(),
  });

  assert.equal(oidcArgs.hostname, "example.scalr.io");
  assert.equal(oidcArgs.serviceAccountEmail, "sa@example.com");
  assert.equal(oidcArgs.audience, "https://github.com/acme");
  // The exchanged token is masked and written to the credential files.
  assert.deepEqual(coreModule.secrets, ["oidc-scalr-token"]);
  const scalrConf = JSON.parse(fsModule.writes[0].contents);
  assert.equal(scalrConf.token, "oidc-scalr-token");
});

test("main fails when neither scalr_token nor service account email are provided", async () => {
  const coreModule = createCore({
    binary_version: "1.4.7",
    scalr_hostname: "example.scalr.io",
  });

  await main({
    coreModule,
    env: { HOME: "/tmp/home" },
    fetchImpl: async () => {
      throw new Error("fetch should not run");
    },
  });

  assert.deepEqual(coreModule.failures, [
    "Provide scalr_token, or scalr_service_account_email to authenticate via GitHub OIDC workload identity federation",
  ]);
});

test("runAction prefers an explicit scalr_token over OIDC", async () => {
  const coreModule = createCore({
    binary_version: "1.4.7",
    iac_platform: "terraform",
    scalr_hostname: "example.scalr.io",
    scalr_token: "static-token",
    scalr_service_account_email: "sa@example.com",
  });

  await runAction({
    coreModule,
    env: { HOME: "/tmp/home" },
    fetchImpl: async () => ({
      ok: true,
      url: "https://github.com/Scalr/scalr-cli/releases/tag/v0.17.7",
    }),
    fsModule: createFs(),
    ioModule: { cp: async () => {}, mkdirP: async () => {}, mv: async () => {} },
    osModule: { arch: () => "x64", platform: () => "linux" },
    resolveScalrTokenFromOidcImpl: async () => {
      throw new Error("OIDC should not run when scalr_token is set");
    },
    toolcacheModule: createToolcache(),
  });

  assert.deepEqual(coreModule.secrets, ["static-token"]);
});

test("runAction writes credential files with restricted permissions", async () => {
  const coreModule = createCore({
    binary_output: "false",
    binary_version: "1.4.7",
    iac_platform: "terraform",
    scalr_hostname: "example.scalr.io",
    scalr_token: "secret",
  });
  const fsModule = createFs();

  await runAction({
    coreModule,
    env: { HOME: "/tmp/home" },
    fetchImpl: async () => ({
      ok: true,
      url: "https://github.com/Scalr/scalr-cli/releases/tag/v0.17.7",
    }),
    fsModule,
    ioModule: { cp: async () => {}, mkdirP: async () => {}, mv: async () => {} },
    osModule: { arch: () => "x64", platform: () => "linux" },
    toolcacheModule: createToolcache(),
  });

  for (const write of fsModule.writes) {
    assert.equal(
      write.options && write.options.mode,
      0o600,
      `Expected 0o600 mode on ${write.file}`
    );
  }
  // writeFile does not change the mode of an existing file, so chmod as well.
  assert.deepEqual(
    fsModule.chmods,
    fsModule.writes.map((write) => ({ file: write.file, mode: 0o600 }))
  );
});

test("runAction writes credential files with safe JSON/HCL content", async () => {
  const coreModule = createCore({
    binary_output: "false",
    binary_version: "1.4.7",
    iac_platform: "terraform",
    // Adversarial token with quotes, backslashes, newlines and HCL templates
    scalr_hostname: "host.scalr.io",
    scalr_token: 'tok"en\\value\n}\ninjected = "x" ${file("/etc/passwd")}',
  });
  const fsModule = createFs();

  await runAction({
    coreModule,
    env: { HOME: "/tmp/home" },
    fetchImpl: async () => ({
      ok: true,
      url: "https://github.com/Scalr/scalr-cli/releases/tag/v0.17.7",
    }),
    fsModule,
    ioModule: { cp: async () => {}, mkdirP: async () => {}, mv: async () => {} },
    osModule: { arch: () => "x64", platform: () => "linux" },
    toolcacheModule: createToolcache(),
  });

  // scalr.conf must be valid parseable JSON
  const [scalrConf] = fsModule.writes;
  assert.doesNotThrow(
    () => JSON.parse(scalrConf.contents),
    "scalr.conf must be valid JSON even with special characters in inputs"
  );

  // terraformrc must keep the token inside one quoted HCL string
  const [, terraformRc] = fsModule.writes;
  assert.equal(terraformRc.contents.split("\n").length, 3);
  assert.doesNotMatch(terraformRc.contents, /^injected/m);
  // HCL 1 has no escape for template sequences: `$${` would corrupt the token
  assert.match(terraformRc.contents, / \$\{file/);
});

test("main rejects hostnames that are not plain hosts", async () => {
  for (const scalr_hostname of [
    'host.scalr.io" , "injected": "x',
    "evil.example/path?x=",
    "host.scalr.io\nother",
  ]) {
    const coreModule = createCore({
      binary_version: "1.4.7",
      scalr_hostname,
      scalr_token: "secret",
    });

    await main({
      coreModule,
      fetchImpl: async () => {
        throw new Error("fetch should not be called");
      },
    });

    assert.match(coreModule.failures[0], /Invalid scalr_hostname/);
  }
});

test("main rejects binary_version values that are not semantic versions", async () => {
  for (const binary_version of ["x/../../evil/repo", "1.4", "1.4.7 ", "v1.4.7"]) {
    const coreModule = createCore({
      binary_version,
      scalr_hostname: "example.scalr.io",
      scalr_token: "secret",
    });

    await main({
      coreModule,
      fetchImpl: async () => {
        throw new Error("fetch should not be called");
      },
    });

    assert.match(coreModule.failures[0], /Invalid binary_version/);
  }
});

test("main rejects an autodetected version that is not a semantic version", async () => {
  const coreModule = createCore({
    scalr_hostname: "example.scalr.io",
    scalr_token: "secret",
    scalr_workspace: "ws-123",
  });
  const toolcacheModule = createToolcache();

  await main({
    coreModule,
    detectWorkspaceVersionImpl: async () => ({
      iacPlatform: "tofu",
      version: "1.0.0/../../../evil",
    }),
    env: { HOME: "/tmp/home" },
    fetchImpl: async () => ({
      ok: true,
      url: "https://github.com/Scalr/scalr-cli/releases/tag/v0.17.7",
    }),
    fsModule: createFs(),
    ioModule: { cp: async () => {}, mkdirP: async () => {}, mv: async () => {} },
    osModule: { arch: () => "x64", platform: () => "linux" },
    toolcacheModule,
  });

  assert.match(coreModule.failures[0], /Invalid OpenTofu\/Terraform version/);
  assert.equal(toolcacheModule.downloads.length, 1);
});

test("runAction verifies every downloaded archive and stops on a mismatch", async () => {
  const verified = [];
  const coreModule = createCore({
    binary_version: "1.11.5",
    iac_platform: "tofu",
    scalr_hostname: "example.scalr.io",
    scalr_token: "secret",
  });
  const toolcacheModule = createToolcache();

  await realMain({
    coreModule,
    env: { HOME: "/tmp/home" },
    fetchImpl: async () => ({
      ok: true,
      url: "https://github.com/Scalr/scalr-cli/releases/tag/v0.17.7",
    }),
    fsModule: createFs(),
    ioModule: { cp: async () => {}, mkdirP: async () => {}, mv: async () => {} },
    osModule: { arch: () => "x64", platform: () => "linux" },
    toolcacheModule,
    verifyDownloadChecksumImpl: async (args) => {
      verified.push(args);
      if (args.fileName.startsWith("tofu_")) throw new Error("Checksum mismatch");
    },
  });

  assert.deepEqual(
    verified.map(({ archivePath, checksumsUrl, fileName }) => ({
      archivePath,
      checksumsUrl,
      fileName,
    })),
    [
      {
        archivePath: "archive:1",
        checksumsUrl:
          "https://github.com/Scalr/scalr-cli/releases/download/v0.17.7/scalr-cli_0.17.7_SHA256SUMS",
        fileName: "scalr-cli_0.17.7_linux_amd64.zip",
      },
      {
        archivePath: "archive:2",
        checksumsUrl:
          "https://github.com/opentofu/opentofu/releases/download/v1.11.5/tofu_1.11.5_SHA256SUMS",
        fileName: "tofu_1.11.5_linux_amd64.zip",
      },
    ]
  );
  assert.deepEqual(coreModule.failures, ["Checksum mismatch"]);
  assert.equal(toolcacheModule.extracts.length, 1);
});

test("runAction skips downloads when binaries are cached", async () => {
  const coreModule = createCore({
    binary_output: "false",
    binary_version: "1.4.7",
    iac_platform: "terraform",
    scalr_hostname: "example.scalr.io",
    scalr_token: "secret",
  });
  const toolcacheModule = createToolcache();
  // Pre-populate cache as if a previous run already stored these
  toolcacheModule.cached["scalr-cli@0.17.7@amd64"] = "/cache/scalr-cli";
  toolcacheModule.cached["terraform@1.4.7@amd64"] = "/cache/terraform";

  await runAction({
    coreModule,
    env: { HOME: "/tmp/home" },
    fetchImpl: async () => ({
      ok: true,
      url: "https://github.com/Scalr/scalr-cli/releases/tag/v0.17.7",
    }),
    fsModule: createFs(),
    ioModule: {
      cp: async () => { throw new Error("cp must not be called on cache hit"); },
      mkdirP: async () => {},
      mv: async () => { throw new Error("mv must not be called on cache hit"); },
    },
    osModule: { arch: () => "x64", platform: () => "linux" },
    toolcacheModule,
  });

  assert.deepEqual(toolcacheModule.downloads, []);
});

test("getWrapperSourcePath resolves source and bundled wrapper locations", () => {
  assert.match(
    getWrapperSourcePath(
      {
        basename: (value) => value.split("/").pop(),
        dirname: (value) => value.split("/").slice(0, -1).join("/"),
        resolve: (...parts) => parts.join("/"),
      },
      "/workspace/src/terraform.js"
    ),
    /\/workspace\/src\/wrapper\.js$/
  );

  assert.match(
    getWrapperSourcePath(
      {
        basename: (value) => value.split("/").pop(),
        dirname: (value) => value.split("/").slice(0, -1).join("/"),
        resolve: (...parts) => parts.join("/"),
      },
      "/workspace/dist/terraform/index.js"
    ),
    /\/workspace\/dist\/terraform\/\.\.\/wrapper\/index\.js$/
  );
});
