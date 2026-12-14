#!/usr/bin/env bash
set -euo pipefail

artifactserver_repository=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
readonly artifactserver_repository
readonly artifactserver_chart="$artifactserver_repository/packaging/helm/artifact-server"
readonly artifactserver_digest="sha256:0000000000000000000000000000000000000000000000000000000000000000"

artifactserver_values=(
  --set "image.digest=$artifactserver_digest"
  --set "configuration.installationId=static-verification"
  --set "configuration.bootstrapAdministratorEmail=admin@example.test"
  --set "configuration.applicationOrigin=https://artifacts.example.test"
  --set "configuration.contentDomain=content.example.net"
  --set "configuration.s3.bucket=artifact-server-static-verification"
  --set "configuration.s3.region=us-east-1"
  --set "identity.oidcClientId=artifact-server"
  --set "identity.oidcIssuer=https://idp.example.test"
  --set "secret.name=artifact-server-runtime"
)

helm lint "$artifactserver_chart" --strict "${artifactserver_values[@]}"

assert_admission_environment() {
  node --input-type=module -e '
    import assert from "node:assert/strict";
    import {readFileSync, realpathSync} from "node:fs";
    import {createRequire} from "node:module";
    const require = createRequire(realpathSync(`${process.argv[2]}/deploy/cloudflare/node_modules/wrangler/package.json`));
    const {parseAllDocuments} = require("yaml");
    const documents = parseAllDocuments(readFileSync(0, "utf8")).map((document) => document.toJS());
    const deployment = documents.find((document) => document.kind === "Deployment");
    const container = deployment.spec.template.spec.containers.find((entry) => entry.name === "artifact-server");
    const variables = new Map(container.env.map((entry) => [entry.name, entry.value]));
    const names = ["ARTIFACT_SERVER_OIDC_AUTO_ADMIT", "ARTIFACT_SERVER_OIDC_ALLOWED_EMAIL_DOMAINS"];
    const mode = process.argv[1];
    const expected = mode === "enabled" ? ["true", "example.test,ackstorm.com"] :
      mode === "disabled" ? ["false", ""] : [undefined, undefined];
    assert.deepEqual(names.map((name) => variables.get(name)), expected);
    if (mode === "workos") assert.ok(names.every((name) => !variables.has(name)));
  ' "$1" "$artifactserver_repository"
}

helm template artifact-server "$artifactserver_chart" \
  --kube-version 1.36.0 \
  "${artifactserver_values[@]}" \
  --set identity.oidcAutoAdmit=true \
  --set-json 'identity.oidcAllowedEmailDomains=["example.test","ackstorm.com"]' | \
  assert_admission_environment enabled

helm template artifact-server "$artifactserver_chart" \
  --kube-version 1.36.0 \
  "${artifactserver_values[@]}" | assert_admission_environment disabled

helm template artifact-server "$artifactserver_chart" \
  --kube-version 1.36.0 \
  "${artifactserver_values[@]}" \
  --set identity.oidcClientId= \
  --set identity.oidcIssuer= \
  --set identity.workosClientId=client_workos \
  --set identity.workosIssuer=https://auth.example.test \
  --set secret.keys.workosApiKey=workos-api-key | \
  assert_admission_environment workos

for artifactserver_kubernetes_version in 1.34.0 1.35.0 1.36.0; do
  helm template artifact-server "$artifactserver_chart" \
    --kube-version "$artifactserver_kubernetes_version" \
    "${artifactserver_values[@]}" >/dev/null
done

helm template artifact-server "$artifactserver_chart" \
  --kube-version 1.36.0 \
  "${artifactserver_values[@]}" \
  --set ingress.enabled=true \
  --set ingress.className=nginx \
  --set ingress.applicationTlsSecretName=artifact-server-application-tls \
  --set ingress.contentTlsSecretName=artifact-server-content-tls >/dev/null

readonly artifactserver_pull_secret="registry-credentials"
artifactserver_rendered=$(helm template artifact-server "$artifactserver_chart" \
  --kube-version 1.36.0 \
  "${artifactserver_values[@]}" \
  --set migration.enabled=true \
  --set cleanup.enabled=true \
  --set "imagePullSecrets[0].name=$artifactserver_pull_secret")
# Every rendered pod spec must list the secret in an imagePullSecrets key at the same
# indentation as its containers key, and the chart test pod must be among the pods.
artifactserver_pods_without_pull_secrets=$(awk -v secret="$artifactserver_pull_secret" '
  function report() {
    if (pod && source ~ /\/templates\/tests\//) tests = 1
    if (pod && pulls != pod) print (source == "" ? "(unnamed document)" : source)
  }
  /^---$/ { report(); source = ""; pod = 0; pulls = 0 }
  /^# Source: / { source = $3 }
  /^ *imagePullSecrets:$/ { secrets = index($0, "i"); next }
  secrets && /^ *- name: / { if ($3 == secret) pulls = secrets; next }
  { secrets = 0 }
  /^ *containers:$/ { pod = index($0, "c"); pods++ }
  END {
    report()
    if (pods == 0) print "(no pod rendered)"
    if (!tests) print "(no chart test pod rendered)"
  }
' <<<"$artifactserver_rendered")
if [[ -n "$artifactserver_pods_without_pull_secrets" ]]; then
  echo "Expected every pod spec to list imagePullSecrets $artifactserver_pull_secret. Missing in:" >&2
  echo "$artifactserver_pods_without_pull_secrets" >&2
  exit 1
fi

expect_render_failure() {
  local artifactserver_expected=$1
  shift
  local artifactserver_output
  if artifactserver_output=$(helm template artifact-server "$artifactserver_chart" \
    --kube-version 1.36.0 "$@" 2>&1); then
    echo "Expected Helm rendering to fail with: $artifactserver_expected" >&2
    exit 1
  fi
  if [[ "$artifactserver_output" != *"$artifactserver_expected"* ]]; then
    echo "Helm failed for an unexpected reason: $artifactserver_output" >&2
    exit 1
  fi
}

expect_render_failure "image.digest is required" \
  --set configuration.installationId=static-verification \
  --set configuration.bootstrapAdministratorEmail=admin@example.test \
  --set configuration.applicationOrigin=https://artifacts.example.test \
  --set configuration.contentDomain=content.example.net \
  --set configuration.s3.bucket=artifact-server-static-verification \
  --set configuration.s3.region=us-east-1 \
  --set identity.oidcClientId=artifact-server \
  --set identity.oidcIssuer=https://idp.example.test \
  --set secret.name=artifact-server-runtime

expect_render_failure "must be configured together" \
  "${artifactserver_values[@]}" \
  --set secret.keys.s3AccessKeyId=s3-access-key-id

expect_render_failure "identity.oidcClientId and identity.oidcIssuer must be configured together" \
  "${artifactserver_values[@]}" \
  --set identity.oidcIssuer=

expect_render_failure "and secret.keys.oidcClientSecret require identity.oidcClientId and identity.oidcIssuer" \
  "${artifactserver_values[@]}" \
  --set identity.oidcClientId= \
  --set identity.oidcIssuer= \
  --set identity.oidcScopes="openid email profile"

expect_render_failure "and secret.keys.oidcClientSecret require identity.oidcClientId and identity.oidcIssuer" \
  "${artifactserver_values[@]}" \
  --set identity.oidcClientId= \
  --set identity.oidcIssuer= \
  --set identity.oidcMcpAudience=00000000-0000-4000-8000-0000000000a1

expect_render_failure "one installation has one browser-login provider" \
  "${artifactserver_values[@]}" \
  --set identity.workosClientId=client_workos \
  --set identity.workosIssuer=https://auth.example.test \
  --set secret.keys.workosApiKey=workos-api-key

expect_render_failure "identity.oidcAutoAdmit and identity.oidcAllowedEmailDomains require" \
  "${artifactserver_values[@]}" \
  --set identity.oidcClientId= \
  --set identity.oidcIssuer= \
  --set identity.oidcAutoAdmit=true

expect_render_failure "identity.oidcAutoAdmit and identity.oidcAllowedEmailDomains require" \
  "${artifactserver_values[@]}" \
  --set identity.oidcClientId= \
  --set identity.oidcIssuer= \
  --set-json 'identity.oidcAllowedEmailDomains=["example.test"]'

expect_render_failure "oidcAllowedEmailDomains" \
  "${artifactserver_values[@]}" \
  --set-json 'identity.oidcAllowedEmailDomains=["*.example.test"]'

expect_render_failure "oidcAutoAdmit" \
  "${artifactserver_values[@]}" \
  --set-string identity.oidcAutoAdmit=yes

expect_render_failure "oidcAllowedEmailDomains" \
  "${artifactserver_values[@]}" \
  --set identity.oidcAllowedEmailDomains=example.test

expect_render_failure "private-team deployments require exactly one browser-login provider" \
  "${artifactserver_values[@]}" \
  --set identity.oidcClientId= \
  --set identity.oidcIssuer=

expect_render_failure "terminationGracePeriodSeconds must be longer" \
  "${artifactserver_values[@]}" \
  --set terminationGracePeriodSeconds=5

expect_render_failure "postgresConnectionBudget must be at least 32" \
  "${artifactserver_values[@]}" \
  --set replicaCount=3

expect_render_failure "ingress.applicationTlsSecretName is required" \
  "${artifactserver_values[@]}" \
  --set ingress.enabled=true

expect_render_failure "application origin with no path or explicit port" \
  "${artifactserver_values[@]}" \
  --set configuration.applicationOrigin=https://artifacts.example.test:8443 \
  --set ingress.enabled=true \
  --set ingress.applicationTlsSecretName=artifact-server-application-tls \
  --set ingress.contentTlsSecretName=artifact-server-content-tls

expect_render_failure "podLabels cannot replace the chart-owned label" \
  "${artifactserver_values[@]}" \
  --set-string podLabels.app\\.kubernetes\\.io/component=other

mkdir -p -- "$artifactserver_repository/release"
helm package "$artifactserver_chart" \
  --destination "$artifactserver_repository/release" >/dev/null
