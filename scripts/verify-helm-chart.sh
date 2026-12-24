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

for artifactserver_kubernetes_version in 1.34.0 1.35.0 1.36.0 1.37.0; do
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

artifactserver_group_roles=$(helm template artifact-server "$artifactserver_chart" \
  --kube-version 1.36.0 \
  "${artifactserver_values[@]}" \
  --set 'identity.oidcMemberGroups={artifact-users,engineering}' \
  --set 'identity.oidcAdministratorGroups={artifact-admins}')
if [[ "$artifactserver_group_roles" != *'value: "artifact-users,engineering"'* ||
  "$artifactserver_group_roles" != *'value: "artifact-admins"'* ]]; then
  echo "Helm did not render the OIDC group-role settings." >&2
  exit 1
fi

artifactserver_directory_sync=$(helm template artifact-server "$artifactserver_chart" \
  --kube-version 1.36.0 \
  "${artifactserver_values[@]}" \
  --set identity.oidcIssuer=https://idp.example.test/realms/main \
  --set 'identity.oidcMemberGroups={artifact-users}' \
  --set identity.oidcDirectoryClientId=artifact-server-directory \
  --set secret.keys.oidcDirectoryClientSecret=oidc-directory-client-secret \
  --set configuration.postgresConnectionBudget=23)
if [[ "$artifactserver_directory_sync" != *"name: artifact-server-sync-directory"* ||
  "$artifactserver_directory_sync" != *"- sync-directory"* ||
  "$artifactserver_directory_sync" != *"path: oidc-directory-client-secret"* ]]; then
  echo "Helm did not render the directory sync CronJob." >&2
  exit 1
fi
# The directory client can read every realm user: only the sync CronJob gets it.
artifactserver_serving_pods=$(awk '
  /^---$/ { keep = 0 }
  /^# Source: / { keep = ($3 !~ /directory-sync-cronjob\.yaml$/) }
  keep { print }
' <<<"$artifactserver_directory_sync")
if [[ "$artifactserver_serving_pods" == *"oidc-directory-client-secret"* ||
  "$artifactserver_serving_pods" == *"ARTIFACT_SERVER_OIDC_DIRECTORY_"* ]]; then
  echo "Helm gave the directory client secret or settings to a pod other than the sync CronJob." >&2
  exit 1
fi
if [[ "$(helm template artifact-server "$artifactserver_chart" --kube-version 1.36.0 \
  "${artifactserver_values[@]}")" == *"sync-directory"* ]]; then
  echo "Helm rendered a directory sync CronJob without a directory client." >&2
  exit 1
fi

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

# The migration Job, the CronJobs, and the chart test pod follow the Deployment's nodeSelector, tolerations, and
# priorityClassName but never its affinity, and only the migration Job can name its own service account.
assert_batch_pod_placement() {
  node --input-type=module -e '
    import assert from "node:assert/strict";
    import {readFileSync, realpathSync} from "node:fs";
    import {createRequire} from "node:module";
    const require = createRequire(realpathSync(`${process.argv[2]}/deploy/cloudflare/node_modules/wrangler/package.json`));
    const {parseAllDocuments} = require("yaml");
    const documents = parseAllDocuments(readFileSync(0, "utf8")).map((document) => document.toJS());
    const podSpec = (document) => document.kind === "CronJob" ? document.spec.jobTemplate.spec.template.spec :
      document.kind === "Pod" ? document.spec : document.spec.template.spec;
    const find = (kind, name) => documents.find((document) => document.kind === kind && document.metadata.name === name);
    const deployment = podSpec(find("Deployment", "artifact-server"));
    const batch = {
      migration: podSpec(find("Job", "artifact-server-migrate")),
      cleanup: podSpec(find("CronJob", "artifact-server-cleanup-staging")),
      directorySync: podSpec(find("CronJob", "artifact-server-sync-directory")),
      test: podSpec(find("Pod", "artifact-server-test-ready")),
    };
    const mode = process.argv[1];
    for (const [name, spec] of Object.entries(batch)) {
      if (mode === "default") {
        for (const key of ["nodeSelector", "tolerations", "priorityClassName", "affinity"]) {
          assert.equal(spec[key], undefined, `${name} must not set ${key} by default`);
        }
        continue;
      }
      assert.deepEqual(spec.nodeSelector, {pool: "general"}, `${name} nodeSelector`);
      assert.deepEqual(spec.tolerations, deployment.tolerations, `${name} tolerations`);
      assert.equal(spec.priorityClassName, "batch-ok", `${name} priorityClassName`);
      const pool = spec.affinity?.nodeAffinity?.requiredDuringSchedulingIgnoredDuringExecution
        ?.nodeSelectorTerms?.[0]?.matchExpressions?.[0]?.values?.[0];
      assert.equal(spec.affinity?.podAntiAffinity, undefined, `${name} must not inherit the Deployment affinity`);
      assert.equal(pool, {migration: "migrate", cleanup: "cleanup", directorySync: "sync", test: undefined}[name],
        `${name} affinity`);
    }
    assert.ok(deployment.affinity.podAntiAffinity, "the Deployment keeps its own affinity");
    assert.equal(batch.migration.serviceAccountName, mode === "default" ? undefined : "artifact-server");
    for (const name of ["cleanup", "directorySync"]) {
      assert.equal(batch[name].serviceAccountName, "artifact-server", `${name} service account`);
    }
  ' "$1" "$artifactserver_repository"
}

artifactserver_batch_directory_sync=(
  --set identity.oidcIssuer=https://idp.example.test/realms/main
  --set 'identity.oidcMemberGroups={artifact-users}'
  --set identity.oidcDirectoryClientId=artifact-server-directory
  --set secret.keys.oidcDirectoryClientSecret=oidc-directory-client-secret
  --set configuration.postgresConnectionBudget=23
)
helm template artifact-server "$artifactserver_chart" \
  --kube-version 1.36.0 \
  "${artifactserver_values[@]}" \
  "${artifactserver_batch_directory_sync[@]}" \
  --set 'affinity.podAntiAffinity.requiredDuringSchedulingIgnoredDuringExecution[0].topologyKey=kubernetes.io/hostname' | \
  assert_batch_pod_placement default
helm template artifact-server "$artifactserver_chart" \
  --kube-version 1.36.0 \
  "${artifactserver_values[@]}" \
  "${artifactserver_batch_directory_sync[@]}" \
  --set nodeSelector.pool=general \
  --set priorityClassName=batch-ok \
  --set 'tolerations[0].key=dedicated' --set 'tolerations[0].operator=Equal' \
  --set 'tolerations[0].value=apps' --set 'tolerations[0].effect=NoSchedule' \
  --set 'affinity.podAntiAffinity.requiredDuringSchedulingIgnoredDuringExecution[0].topologyKey=kubernetes.io/hostname' \
  --set migration.serviceAccountName=artifact-server \
  --set 'migration.affinity.nodeAffinity.requiredDuringSchedulingIgnoredDuringExecution.nodeSelectorTerms[0].matchExpressions[0].key=pool' \
  --set 'migration.affinity.nodeAffinity.requiredDuringSchedulingIgnoredDuringExecution.nodeSelectorTerms[0].matchExpressions[0].operator=In' \
  --set 'migration.affinity.nodeAffinity.requiredDuringSchedulingIgnoredDuringExecution.nodeSelectorTerms[0].matchExpressions[0].values[0]=migrate' \
  --set 'cleanup.affinity.nodeAffinity.requiredDuringSchedulingIgnoredDuringExecution.nodeSelectorTerms[0].matchExpressions[0].key=pool' \
  --set 'cleanup.affinity.nodeAffinity.requiredDuringSchedulingIgnoredDuringExecution.nodeSelectorTerms[0].matchExpressions[0].operator=In' \
  --set 'cleanup.affinity.nodeAffinity.requiredDuringSchedulingIgnoredDuringExecution.nodeSelectorTerms[0].matchExpressions[0].values[0]=cleanup' \
  --set 'directorySync.affinity.nodeAffinity.requiredDuringSchedulingIgnoredDuringExecution.nodeSelectorTerms[0].matchExpressions[0].key=pool' \
  --set 'directorySync.affinity.nodeAffinity.requiredDuringSchedulingIgnoredDuringExecution.nodeSelectorTerms[0].matchExpressions[0].operator=In' \
  --set 'directorySync.affinity.nodeAffinity.requiredDuringSchedulingIgnoredDuringExecution.nodeSelectorTerms[0].matchExpressions[0].values[0]=sync' | \
  assert_batch_pod_placement configured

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

expect_render_failure "identity.oidcAdministratorGroups require identity.oidcClientId and identity.oidcIssuer" \
  "${artifactserver_values[@]}" \
  --set identity.oidcClientId= \
  --set identity.oidcIssuer= \
  --set 'identity.oidcAdministratorGroups={artifact-admins}'

expect_render_failure "cannot be combined with identity.oidcMemberGroups or identity.oidcAdministratorGroups" \
  "${artifactserver_values[@]}" \
  --set 'identity.oidcMemberGroups={artifact-users}' \
  --set identity.oidcAutoAdmit=true

expect_render_failure "identity.oidcGroupsClaim requires identity.oidcMemberGroups or identity.oidcAdministratorGroups" \
  "${artifactserver_values[@]}" \
  --set identity.oidcGroupsClaim=groups

expect_render_failure "does not match pattern" \
  "${artifactserver_values[@]}" \
  --set 'identity.oidcMemberGroups={artifact-users\,engineering}'

expect_render_failure "secret.keys.oidcDirectoryClientSecret require identity.oidcClientId, identity.oidcIssuer, and identity.oidcMemberGroups" \
  "${artifactserver_values[@]}" \
  --set identity.oidcDirectoryClientId=artifact-server-directory \
  --set secret.keys.oidcDirectoryClientSecret=oidc-directory-client-secret

expect_render_failure "identity.oidcDirectoryClientId and secret.keys.oidcDirectoryClientSecret must be configured together" \
  "${artifactserver_values[@]}" \
  --set 'identity.oidcMemberGroups={artifact-users}' \
  --set identity.oidcDirectoryClientId=artifact-server-directory \
  --set configuration.postgresConnectionBudget=23

expect_render_failure "for 2 replicas and the enabled migration, cleanup, and directory sync Jobs" \
  "${artifactserver_values[@]}" \
  --set 'identity.oidcMemberGroups={artifact-users}' \
  --set identity.oidcDirectoryClientId=artifact-server-directory \
  --set secret.keys.oidcDirectoryClientSecret=oidc-directory-client-secret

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

artifactserver_gcs_values=(
  --set "image.digest=$artifactserver_digest"
  --set "configuration.installationId=static-verification"
  --set "configuration.bootstrapAdministratorEmail=admin@example.test"
  --set "configuration.applicationOrigin=https://artifacts.example.test"
  --set "configuration.contentDomain=content.example.net"
  --set "configuration.objectStorage.provider=gcs"
  --set "configuration.gcs.bucket=artifact-server-static-verification"
  --set "configuration.gcs.projectId=example-gcp-project"
  --set "identity.oidcClientId=artifact-server"
  --set "identity.oidcIssuer=https://idp.example.test"
  --set "secret.name=artifact-server-runtime"
)

helm lint "$artifactserver_chart" --strict "${artifactserver_gcs_values[@]}"

artifactserver_gcs_rendered=$(helm template artifact-server "$artifactserver_chart" \
  --kube-version 1.36.0 \
  "${artifactserver_gcs_values[@]}")
if [[ "$artifactserver_gcs_rendered" != *'ARTIFACT_SERVER_OBJECT_STORAGE_PROVIDER'* ||
  "$artifactserver_gcs_rendered" != *'value: "gcs"'* ||
  "$artifactserver_gcs_rendered" != *'ARTIFACT_SERVER_GCS_BUCKET'* ||
  "$artifactserver_gcs_rendered" != *'ARTIFACT_SERVER_GCS_PROJECT_ID'* ||
  "$artifactserver_gcs_rendered" == *'ARTIFACT_SERVER_S3_BUCKET'* ]]; then
  echo "Helm did not render native GCS object storage environment variables." >&2
  exit 1
fi

expect_render_failure "secret.keys.s3AccessKeyId and secret.keys.s3SecretAccessKey must be empty when configuration.objectStorage.provider is gcs" \
  "${artifactserver_gcs_values[@]}" \
  --set secret.keys.s3AccessKeyId=s3-access-key-id \
  --set secret.keys.s3SecretAccessKey=s3-secret-access-key

expect_render_failure "gcs" \
  "${artifactserver_gcs_values[@]}" \
  --set configuration.gcs.bucket=

mkdir -p -- "$artifactserver_repository/release"
helm package "$artifactserver_chart" \
  --destination "$artifactserver_repository/release" >/dev/null
