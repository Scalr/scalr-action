#!/usr/bin/env node

const core = require("@actions/core");
const cp = require("child_process");
const fs = require("fs");

function shouldCollectTerraformOutputs({ code, terraformOutput, argv }) {
  if (code) return false;
  if (String(terraformOutput || "").toLowerCase() !== "true") return false;

  return argv[0] === "apply" || argv[1] === "apply";
}

const DEFAULT_COMMENT_AUTHOR = "github-actions[bot]";

// Shorter values such as `1`, `true` or `{}` would turn unrelated log text into
// *** and make the runner drop every job output that contains them.
const MIN_MASK_LENGTH = 6;

function shouldPostPrComment({ prComment, argv }) {
  if (String(prComment || "").toLowerCase() !== "true") return false;
  return argv[0] === "plan" || argv[1] === "plan";
}

function setCommandOutputs(coreModule, stdout, stderr, code) {
  coreModule.setOutput("stdout", stdout);
  coreModule.setOutput("stderr", stderr);
  coreModule.setOutput("exitcode", code);
}

function logChunk(consoleModule, chunk) {
  consoleModule.log(chunk.toString().trim());
}

function formatPlanComment(stdout, stderr, exitcode) {
  const marker = "<!-- scalr-action-plan -->";
  const status = exitcode === 0 ? "succeeded" : `failed (exit code ${exitcode})`;
  const parts = [marker, `## Terraform Plan ${status}`, ""];

  if (stdout.trim()) {
    parts.push(
      "<details><summary>Show Plan Output</summary>",
      "",
      "```",
      stdout.trim(),
      "```",
      "",
      "</details>"
    );
  }

  if (stderr.trim()) {
    parts.push(
      "",
      "<details><summary>Show Errors</summary>",
      "",
      "```",
      stderr.trim(),
      "```",
      "",
      "</details>"
    );
  }

  return parts.join("\n");
}

// GITHUB_TOKEN may hold a personal or GitHub App token, so ask GitHub who it
// belongs to. `viewer` also works for installation tokens, unlike REST /user.
async function resolveTokenLogin({ env, fetchImpl, headers }) {
  try {
    const response = await fetchImpl(
      env.GITHUB_GRAPHQL_URL || "https://api.github.com/graphql",
      {
        method: "POST",
        headers,
        body: JSON.stringify({ query: "query { viewer { login } }" }),
      }
    );
    if (!response.ok) return DEFAULT_COMMENT_AUTHOR;
    const payload = await response.json();
    return payload?.data?.viewer?.login || DEFAULT_COMMENT_AUTHOR;
  } catch {
    return DEFAULT_COMMENT_AUTHOR;
  }
}

async function postPlanComment({
  exitcode,
  stderr,
  stdout,
  env = process.env,
  fetchImpl = fetch,
  readEventFileImpl = (p) => fs.readFileSync(p, "utf8"),
  warn = () => {},
}) {
  const token = env.GITHUB_TOKEN;
  const eventName = env.GITHUB_EVENT_NAME;
  const repo = env.GITHUB_REPOSITORY;
  const eventPath = env.GITHUB_EVENT_PATH;
  const apiUrl = env.GITHUB_API_URL || "https://api.github.com";

  if (!token || !repo || !eventPath) return;
  if (eventName !== "pull_request" && eventName !== "pull_request_target") return;

  let prNumber;
  try {
    const eventData = JSON.parse(readEventFileImpl(eventPath));
    prNumber = eventData.pull_request && eventData.pull_request.number;
  } catch {
    return;
  }
  if (!prNumber) return;

  const [owner, repoName] = repo.split("/");
  const apiBase = `${apiUrl}/repos/${owner}/${repoName}`;
  const marker = "<!-- scalr-action-plan -->";
  const body = formatPlanComment(stdout, stderr, exitcode);
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "Content-Type": "application/json",
    "X-GitHub-Api-Version": "2022-11-28",
  };

  try {
    const listResp = await fetchImpl(
      `${apiBase}/issues/${prNumber}/comments?per_page=100`,
      { headers }
    );
    if (listResp.ok) {
      const comments = await listResp.json();
      const marked = comments.filter(
        (c) => c.user && c.body && c.body.includes(marker)
      );
      // Anyone can post a comment containing the marker. Only reuse a comment
      // written with the same token, or the plan would land in a comment an
      // outsider can edit afterwards.
      const author =
        marked.length > 0
          ? await resolveTokenLogin({ env, fetchImpl, headers })
          : "";
      const existing = marked.find((c) => c.user.login === author);
      if (existing) {
        await fetchImpl(`${apiBase}/issues/comments/${existing.id}`, {
          method: "PATCH",
          headers,
          body: JSON.stringify({ body }),
        });
        return;
      }
    }

    await fetchImpl(`${apiBase}/issues/${prNumber}/comments`, {
      method: "POST",
      headers,
      body: JSON.stringify({ body }),
    });
  } catch (e) {
    warn(`Failed to post PR plan comment: ${e.message}`);
  }
}

// `terraform output -json` reveals sensitive values in clear text. Register
// them, and every string inside them, as secrets so the runner masks them in
// logs. Outputs are serialized as JSON when not strings, so mask that too.
function maskValue(stderrStream, value) {
  if (value === null || value === undefined) return;
  if (typeof value === "object") {
    maskText(stderrStream, JSON.stringify(value));
    for (const key in value) maskValue(stderrStream, value[key]);
    return;
  }
  maskText(stderrStream, String(value));
}

// core.setSecret prints the value to stdout, which users redirect to files or
// pipe to jq as plain terraform output. The runner reads commands from stderr
// as well, so register the masks there.
function maskText(stderrStream, text) {
  // The runner registers every line of a multi-line secret as its own mask, so
  // split here to apply the minimum length to each of them.
  for (const line of text.split(/[\r\n]+/)) {
    const secret = line.trim();
    if (secret.length < MIN_MASK_LENGTH) continue;
    stderrStream.write(`::add-mask::${secret.replace(/%/g, "%25")}\n`);
  }
}

function collectTerraformOutputs(coreModule, cpModule, stderrStream) {
  return new Promise((resolve) => {
    cpModule.execFile(
      "terraform-bin",
      ["output", "-json"],
      (error, outputJson) => {
        if (error) {
          resolve();
          return;
        }
        try {
          const data = JSON.parse(outputJson);
          for (const prop in data) {
            if (data[prop].sensitive) maskValue(stderrStream, data[prop].value);
            coreModule.setOutput(prop, data[prop].value);
          }
        } catch (parseError) {
          coreModule.warning(
            `Failed to parse terraform output: ${parseError.message}`
          );
        }
        resolve();
      }
    );
  });
}

function runWrapper({
  coreModule = core,
  cpModule = cp,
  argv = process.argv.slice(2),
  env = process.env,
  consoleModule = console,
  exit = process.exit.bind(process),
  fetchImpl = fetch,
  readEventFileImpl = (p) => fs.readFileSync(p, "utf8"),
  stderrStream = process.stderr,
} = {}) {
  let stderr = "";
  let stdout = "";

  const child = cpModule.spawn("terraform-bin", argv);

  child.on("exit", async function (code) {
    setCommandOutputs(coreModule, stdout, stderr, code);

    if (
      shouldCollectTerraformOutputs({
        code,
        terraformOutput: env.TERRAFORM_OUTPUT,
        argv,
      })
    ) {
      await collectTerraformOutputs(coreModule, cpModule, stderrStream);
      exit(0);
      return;
    }

    if (shouldPostPrComment({ prComment: env.PR_COMMENT, argv })) {
      await postPlanComment({
        exitcode: code,
        env,
        fetchImpl,
        readEventFileImpl,
        stderr,
        stdout,
        warn: (msg) => coreModule.warning(msg),
      });
    }

    exit(code);
  });

  child.on("error", function () {
    coreModule.setFailed("Unable to find terraform-bin in PATH");
  });

  child.stdout.on("data", (data) => {
    logChunk(consoleModule, data);
    stdout += data;
  });

  child.stderr.on("data", (data) => {
    logChunk(consoleModule, data);
    stderr += data;
  });

  return child;
}

if (require.main === module) {
  runWrapper();
}

module.exports = {
  formatPlanComment,
  runWrapper,
  setCommandOutputs,
  shouldCollectTerraformOutputs,
  shouldPostPrComment,
};
