# scalr-action

The Scalr GitHub Action is used to automate Terraform and OpenTofu runs within Scalr, a cost-effective, drop-in replacement for Terraform Cloud with feature parity and better GitOps support. This action allows you to trigger and manage Terraform plans and applies, streamline CI/CD pipelines, and integrate infrastructure automation directly into your GitHub workflows.

The `scalr-action` is written in JavaScript that sets up the Scalr and OpenTofu/Terraform CLI. The action does the following:

- Downloads the latest version of [Scalr CLI](https://github.com/Scalr/scalr-cli), adds it to the `PATH`, and caches it in the runner tool cache so subsequent runs reuse it.
- Downloads a specific (or autodetected) version of OpenTofu/Terraform CLI, adds it to the `PATH`, and caches it for reuse on subsequent runs.
- Checks every downloaded archive against the `SHA256SUMS` file of its release and fails if the checksum is missing or does not match.
- Configures the Scalr CLI and [Terraform CLI configuration file](https://www.terraform.io/docs/commands/cli-config.html) with a Scalr Hostname and Token. Credential files are written with `0600` permissions, and the token is registered via `core.setSecret` so it is masked in all subsequent log output.
- Optionally: Installs a script to wrap following calls of the `tofu/terraform` binary. Exposes the STDOUT, STDERR, and exit code as outputs named `stdout`, `stderr`, and `exitcode`. Enabled by default.
- Optionally: After a successful `tofu/terraform apply`, [Terraform output variables](https://www.terraform.io/language/values/outputs) are exported as action output variables. Values of `sensitive` outputs are masked in logs. Disabled by default.
- Optionally: After `tofu/terraform plan` runs on a `pull_request` workflow, posts the plan output as a PR comment that updates in place on subsequent runs. Disabled by default.
- On job completion (including failure) the action's `post:` step deletes the credential files it wrote so tokens do not persist on the runner.

After the action has been used, the following steps in the job can run the standard Opentofu/Terraform commands using [the GitHub Actions `run` command](https://help.github.com/en/actions/reference/workflow-syntax-for-github-actions#jobsjob_idstepsrun).

You will also have access to the Scalr CLI which communicates directly with the Scalr API and allows you to perform Scalr specific tasks, such as creating users, pull statistics, etc.

## Usage

Supported on the following GitHub Actions runners\:

- `ubuntu-latest`
- `windows-latest` (be sure to set the shell to Bash)
- `macos-latest`

If manually specifying an OpenTofu/Terraform version, provide a concrete version and make sure it matches the version you expect to use.
To autodetect the version from Scalr, leave `binary_version` empty and set `scalr_workspace`.
As an alternative to `scalr_workspace`, you can provide both `scalr_environment_name` and `scalr_workspace_name` to resolve the workspace ID by name.
Values such as `auto` and `latest` are not valid explicit `binary_version` values.
You also need to generate a [Scalr API Token](https://docs.scalr.io/docs/creating-a-workspace-1#cli--workspace) and store it as a [GitHub Secret](https://docs.github.com/en/actions/security-guides/encrypted-secrets).

The following steps can access OpenTofu/Terraform outputs:

```yaml
steps:
  - uses: actions/checkout@v6
  - uses: Scalr/scalr-action@v1
    with:
      scalr_hostname: "<your-account>.scalr.io"
      scalr_token: ${{ secrets.SCALR_TOKEN }}
      scalr_environment_name: production
      scalr_workspace_name: network
      iac_platform: tofu
      binary_output: true

  - run: tofu init

  - id: plan
    run: tofu plan

  - run: echo "${{ steps.plan.outputs.stdout }}"
  - run: echo "${{ steps.plan.outputs.stderr }}"
  - run: echo "${{ steps.plan.outputs.exitcode }}"

  - id: apply
    run: tofu apply -auto-approve

  - run: echo ${{ steps.apply.outputs.server_ip }}
```

## Workload identity federation (OIDC)

Instead of storing a long-lived `scalr_token` secret, the action can authenticate with [GitHub OIDC workload identity federation](https://docs.scalr.io/docs/identity-and-access-management#update-third-party). The action requests a short-lived GitHub Actions OIDC ID token and exchanges it for a temporary Scalr token, so you no longer need to wrap the *Generate GitHub Actions OIDC ID token* and *Exchange OIDC ID token for Scalr token* steps yourself — this works the same way `azure/login` and `aws-actions/configure-aws-credentials` do for their platforms.

Prerequisites (one-time setup in Scalr, see the docs linked above):

1. Register a GitHub Actions workload identity provider (issuer `https://token.actions.githubusercontent.com`, allowed audience `https://github.com/<owner>`).
2. Create a service account and attach an assume policy that trusts the provider (for example, restricted to your `owner/repository`).

Then set `scalr_service_account_email` instead of `scalr_token`, and grant the job `id-token: write` permission:

```yaml
jobs:
  plan:
    runs-on: ubuntu-latest
    permissions:
      id-token: write
      contents: read
    steps:
      - uses: actions/checkout@v6
      - uses: Scalr/scalr-action@v1
        with:
          scalr_hostname: "<your-account>.scalr.io"
          scalr_service_account_email: "my-sa@env-xxxxxxxx.scalr.io"
          scalr_workspace: ws-xxxxxxxx
      - run: terraform init
      - run: terraform plan
```

The exchanged token is registered with `core.setSecret` so it is masked in logs, and the `post:` cleanup step removes the credential files as usual. If both `scalr_token` and `scalr_service_account_email` are set, the static `scalr_token` takes precedence. If GitHub does not issue the default audience your provider expects, set `scalr_oidc_audience` to override it.

## OpenTofu/Terraform configuration

Make sure your OpenTofu/Terraform configuration includes the minimal parameters for Scalr.
Here is an example for a minimal `main.tf`:

```
terraform {
  backend "remote" {
    hostname = "example.scalr.io"
    organization = "env-abcdef123456"

    workspaces {
      name = "helloworld"
    }
  }
}
```

## Inputs

The action supports the following inputs:

- `scalr_hostname` - The hostname of your Scalr account on scalr.io. Example: `example.scalr.io`.

- `scalr_token` - The API token used to authenticate with the credentials block of the Terraform CLI config file. Optional when using [workload identity federation](#workload-identity-federation-oidc); leave it empty and set `scalr_service_account_email` instead.

- `scalr_service_account_email` - The email of the Scalr service account to assume via GitHub OIDC [workload identity federation](#workload-identity-federation-oidc). Used only when `scalr_token` is empty. Requires the workflow to grant `permissions: id-token: write`.

- `scalr_oidc_audience` - Optional audience for the GitHub OIDC ID token requested during workload identity federation. Defaults to the GitHub-provided audience (the repository owner URL, e.g. `https://github.com/<owner>`), which must match the provider's allowed-audiences configured in Scalr.

- `scalr_workspace` - The Scalr workspace ID you plan on working in. This is required if you want to autodetect the OpenTofu/Terraform version.

- `scalr_workspace_name` - The Scalr workspace name to resolve before the action runs. Must be used together with `scalr_environment_name`.

- `scalr_environment_name` - The Scalr environment name that contains `scalr_workspace_name`. Must be used together with `scalr_workspace_name`.

- `iac_platform` - Specifies if you want to use the `tofu` or `terraform` platform. Default is `terraform`.

- `binary_version` - The concrete version of OpenTofu/Terraform CLI to install. Leave it empty and set `scalr_workspace` to autodetect from Scalr. Do not set it to `auto` or `latest`.

Do not set `scalr_workspace` together with `scalr_workspace_name` or `scalr_environment_name`. Use either the workspace ID or the name-based pair.

- `binary_wrapper` - Whether or not to install a wrapper to wrap calls of the `tofu/terraform` binary and expose its STDOUT, STDERR, and exit code. Defaults to `true`.

- `binary_output` - true/false. Export OpenTofu/Terraform output variables as Action output variables after a successful `apply`. The OpenTofu/Terraform wrapper needs to be enabled for this to work. Example: `steps.<step-name>.outputs.<terraform_output_name>`. Disabled by default. See [Sensitive outputs](#sensitive-outputs).

- `pr_comment` - true/false. When set to `true` on a `pull_request` workflow, the plan output from the next `tofu/terraform plan` is posted as a PR comment. The comment is updated in-place on subsequent runs (idempotent). The step that runs `plan` needs `GITHUB_TOKEN` in its environment, see [PR plan comments](#pr-plan-comments). Disabled by default.

The deprecated inputs `terraform_version`, `terraform_wrapper`, and `terraform_output` are still accepted as aliases for `binary_version`, `binary_wrapper`, and `binary_output` respectively. New workflows should use the `binary_*` names.

## Outputs

The following outputs are available for further steps that call the `tofu/terraform` binary if the wrapper has not been set to false.

- `stdout` - The STDOUT of the call to the `tofu/terraform` binary.

- `stderr` - The STDERR of the call to the `tofu/terraform` binary.

- `exitcode` - The exit code of the call to the `tofu/terraform` binary.

- `<terraform_output_var_name>` - Stores the Terraform output variables from last successful `tofu/terraform apply` run if `binary_output: true`.

### Sensitive outputs

With `binary_output: true`, values of `sensitive` outputs are registered as masks after `apply`:

- Values and lines shorter than 6 characters are not masked. Masking `1` or `true` would garble unrelated log lines.
- GitHub does not pass masked values between jobs. A job output that contains one is skipped with the warning `Skip output '<name>' since it may contain secret`. Read the value in the job that ran `apply`, or fetch it again in the next job.
- The masks are sent to the runner through STDERR. Do not redirect the STDERR of `apply` to a file or a pipe (`2> apply.log`, `2>&1 | tee apply.log`): the file would contain the values in clear text and the runner may never see the masks. Redirecting STDOUT is safe.

## PR plan comments

Set `pr_comment: true` on a workflow triggered by `pull_request` to have the next `tofu/terraform plan` output posted as a comment on the pull request:

> **Warning:** do not run `plan` from a `pull_request_target` workflow on code from the pull request. `pull_request_target` gives the job your secrets, and a plan of untrusted code can read them, for example through an `external` data source or a malicious provider. On `pull_request`, GitHub withholds secrets from fork PRs.

```yaml
on:
  pull_request:

permissions:
  pull-requests: write
  contents: read

jobs:
  plan:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v6
      - uses: Scalr/scalr-action@v1
        with:
          scalr_hostname: "<your-account>.scalr.io"
          scalr_token: ${{ secrets.SCALR_TOKEN }}
          scalr_workspace: ws-xxxxxxxx
          pr_comment: true
      - run: terraform init
      - run: terraform plan
        env:
          GITHUB_TOKEN: ${{ github.token }}
```

The comment includes a hidden `<!-- scalr-action-plan -->` marker so re-runs update the existing comment instead of creating a new one. Only comments written by the owner of `GITHUB_TOKEN` are updated; a marker in anyone else's comment is ignored. GitHub does not add `GITHUB_TOKEN` to the environment of `run` steps, so set it on the step that runs `plan`; without it no comment is posted. The default `github.token` needs the `pull-requests: write` permission. A personal or GitHub App token works too. Comment posting failures are non-fatal — the step still exits with the plan's exit code.

## Credential cleanup

The action registers a `post:` step that deletes `~/.scalr/scalr.conf` and the OpenTofu/Terraform RC file (`~/.terraformrc` or `~/.tofurc`) after every job, including on failure.

> **Note for self-hosted runners:** if a workflow previously relied on these files persisting between jobs without re-running the action (for example, by reusing runner state across workflow runs), the files will no longer be present. Re-run the action in each job that needs Scalr credentials.

## Scalr CLI

More information about how to use the Scalr CLI provided by this Action, please refer to the [Scalr CLI repository](https://github.com/Scalr/scalr-cli).

## Development

This repository uses [Bun](https://bun.sh/) as the primary package manager.

```bash
bun install
bun run test
bun run build
```

## Contributing

To contribute to this project, please see the [contribution guidelines](https://github.com/Scalr/scalr-action/blob/master/CONTRIBUTING.md). Also please fill out the [Contribution Agreement](https://github.com/Scalr/scalr-action/blob/master/Contribution_Agreement.md) and send it to support@scalr.com
