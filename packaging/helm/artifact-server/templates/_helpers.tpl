{{- define "artifact-server.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{- define "artifact-server.fullname" -}}
{{- if .Values.fullnameOverride -}}
{{- .Values.fullnameOverride | trunc 63 | trimSuffix "-" -}}
{{- else -}}
{{- $name := include "artifact-server.name" . -}}
{{- if contains $name .Release.Name -}}
{{- .Release.Name | trunc 63 | trimSuffix "-" -}}
{{- else -}}
{{- printf "%s-%s" .Release.Name $name | trunc 63 | trimSuffix "-" -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{- define "artifact-server.chart" -}}
{{- printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{- define "artifact-server.selectorLabels" -}}
app.kubernetes.io/name: {{ include "artifact-server.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end -}}

{{- define "artifact-server.serverSelectorLabels" -}}
{{ include "artifact-server.selectorLabels" . }}
app.kubernetes.io/component: server
{{- end -}}

{{- define "artifact-server.labels" -}}
helm.sh/chart: {{ include "artifact-server.chart" . }}
{{ include "artifact-server.selectorLabels" . }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end -}}

{{- define "artifact-server.serviceAccountName" -}}
{{- if .Values.serviceAccount.create -}}
{{- default (include "artifact-server.fullname" .) .Values.serviceAccount.name -}}
{{- else -}}
{{- required "serviceAccount.name is required when serviceAccount.create is false" .Values.serviceAccount.name -}}
{{- end -}}
{{- end -}}

{{- define "artifact-server.image" -}}
{{- if .Values.image.digest -}}
{{- printf "%s@%s" .Values.image.repository .Values.image.digest -}}
{{- else if .Values.image.allowMutableTag -}}
{{- printf "%s:%s" .Values.image.repository .Values.image.tag -}}
{{- else -}}
{{- fail "image.digest is required; mutable tags are allowed only for local chart development with image.allowMutableTag=true" -}}
{{- end -}}
{{- end -}}

{{- define "artifact-server.validation" -}}
{{- $hasAccessKey := ne .Values.secret.keys.s3AccessKeyId "" -}}
{{- $hasSecretKey := ne .Values.secret.keys.s3SecretAccessKey "" -}}
{{- if ne $hasAccessKey $hasSecretKey -}}
{{- fail "secret.keys.s3AccessKeyId and secret.keys.s3SecretAccessKey must be configured together" -}}
{{- end -}}
{{- if and (eq .Values.configuration.objectStorage.provider "gcs") $hasAccessKey -}}
{{- fail "secret.keys.s3AccessKeyId and secret.keys.s3SecretAccessKey must be empty when configuration.objectStorage.provider is gcs" -}}
{{- end -}}
{{- $hasWorkosClient := ne .Values.identity.workosClientId "" -}}
{{- $hasWorkosIssuer := ne .Values.identity.workosIssuer "" -}}
{{- $hasWorkosKey := ne .Values.secret.keys.workosApiKey "" -}}
{{- if not (or (and (not $hasWorkosClient) (not $hasWorkosIssuer) (not $hasWorkosKey)) (and $hasWorkosClient $hasWorkosIssuer $hasWorkosKey)) -}}
{{- fail "identity.workosClientId, identity.workosIssuer, and secret.keys.workosApiKey must be configured together" -}}
{{- end -}}
{{- $hasOidcClient := ne .Values.identity.oidcClientId "" -}}
{{- $hasOidcIssuer := ne .Values.identity.oidcIssuer "" -}}
{{- if ne $hasOidcClient $hasOidcIssuer -}}
{{- fail "identity.oidcClientId and identity.oidcIssuer must be configured together" -}}
{{- end -}}
{{- if and (not $hasOidcIssuer) (or (ne .Values.identity.oidcScopes "") (ne .Values.identity.oidcSubjectClaim "") (ne .Values.identity.oidcMcpAudience "") (ne .Values.identity.oidcMcpScopes "") (ne .Values.secret.keys.oidcClientSecret "")) -}}
{{- fail "identity.oidcScopes, identity.oidcSubjectClaim, identity.oidcMcpAudience, identity.oidcMcpScopes, and secret.keys.oidcClientSecret require identity.oidcClientId and identity.oidcIssuer" -}}
{{- end -}}
{{- $oidcGroupsClaim := default "" .Values.identity.oidcGroupsClaim -}}
{{- $hasOidcGroups := or (gt (len (default (list) .Values.identity.oidcMemberGroups)) 0) (gt (len (default (list) .Values.identity.oidcAdministratorGroups)) 0) -}}
{{- if and (not $hasOidcIssuer) (or $hasOidcGroups (ne $oidcGroupsClaim "")) -}}
{{- fail "identity.oidcGroupsClaim, identity.oidcMemberGroups, and identity.oidcAdministratorGroups require identity.oidcClientId and identity.oidcIssuer" -}}
{{- end -}}
{{- if and (ne $oidcGroupsClaim "") (not $hasOidcGroups) -}}
{{- fail "identity.oidcGroupsClaim requires identity.oidcMemberGroups or identity.oidcAdministratorGroups" -}}
{{- end -}}
{{- $oidcDirectoryClientId := default "" .Values.identity.oidcDirectoryClientId -}}
{{- $oidcDirectorySecret := default "" .Values.secret.keys.oidcDirectoryClientSecret -}}
{{- $hasOidcDirectory := or (ne $oidcDirectoryClientId "") (ne $oidcDirectorySecret "") (ne (default "" .Values.identity.oidcDirectoryProvider) "") -}}
{{- if and $hasOidcDirectory (or (not $hasOidcIssuer) (not $hasOidcGroups)) -}}
{{- fail "identity.oidcDirectoryProvider, identity.oidcDirectoryClientId, and secret.keys.oidcDirectoryClientSecret require identity.oidcClientId, identity.oidcIssuer, and identity.oidcMemberGroups or identity.oidcAdministratorGroups" -}}
{{- end -}}
{{- if and $hasOidcDirectory (or (eq $oidcDirectoryClientId "") (eq $oidcDirectorySecret "")) -}}
{{- fail "identity.oidcDirectoryClientId and secret.keys.oidcDirectoryClientSecret must be configured together" -}}
{{- end -}}
{{- if and (not $hasOidcIssuer) (or .Values.identity.oidcAutoAdmit (gt (len .Values.identity.oidcAllowedEmailDomains) 0)) -}}
{{- fail "identity.oidcAutoAdmit and identity.oidcAllowedEmailDomains require identity.oidcClientId and identity.oidcIssuer" -}}
{{- end -}}
{{- if and $hasOidcGroups (or .Values.identity.oidcAutoAdmit (gt (len .Values.identity.oidcAllowedEmailDomains) 0)) -}}
{{- fail "identity.oidcAutoAdmit and identity.oidcAllowedEmailDomains cannot be combined with identity.oidcMemberGroups or identity.oidcAdministratorGroups: the groups decide admission" -}}
{{- end -}}
{{- if and $hasOidcIssuer $hasWorkosIssuer -}}
{{- fail "one installation has one browser-login provider: configure the identity.workos values or the identity.oidc values, not both" -}}
{{- end -}}
{{- if and (not $hasOidcIssuer) (not $hasWorkosIssuer) -}}
{{- fail "private-team deployments require exactly one browser-login provider: configure identity.oidc or identity.workos" -}}
{{- end -}}
{{- $drainMilliseconds := add .Values.configuration.readinessWithdrawalMilliseconds .Values.configuration.shutdownDeadlineMilliseconds -}}
{{- if le (mul .Values.terminationGracePeriodSeconds 1000) $drainMilliseconds -}}
{{- fail "terminationGracePeriodSeconds must be longer than readinessWithdrawalMilliseconds plus shutdownDeadlineMilliseconds" -}}
{{- end -}}
{{- $migrationConnections := ternary 1 0 .Values.migration.enabled -}}
{{- $cleanupConnections := ternary 1 0 .Values.cleanup.enabled -}}
{{- $directorySyncConnections := ternary 1 0 (ne $oidcDirectoryClientId "") -}}
{{- $requiredConnections := add (mul (int .Values.replicaCount) (int .Values.configuration.postgresPoolSize)) $migrationConnections $cleanupConnections $directorySyncConnections -}}
{{- if lt (int .Values.configuration.postgresConnectionBudget) $requiredConnections -}}
{{- fail (printf "configuration.postgresConnectionBudget must be at least %d for %d replicas and the enabled migration, cleanup, and directory sync Jobs" $requiredConnections (int .Values.replicaCount)) -}}
{{- end -}}
{{- range $key := keys .Values.podLabels -}}
{{- if or (hasPrefix "app.kubernetes.io/" $key) (hasPrefix "helm.sh/" $key) (hasPrefix "artifactserver.com/" $key) -}}
{{- fail (printf "podLabels cannot replace the chart-owned label %s" $key) -}}
{{- end -}}
{{- end -}}
{{- range $key := keys .Values.podAnnotations -}}
{{- if hasPrefix "artifactserver.com/" $key -}}
{{- fail (printf "podAnnotations cannot replace the chart-owned annotation %s" $key) -}}
{{- end -}}
{{- end -}}
{{- if .Values.ingress.enabled -}}
{{- if not (hasPrefix "https://" .Values.configuration.applicationOrigin) -}}
{{- fail "ingress requires an https configuration.applicationOrigin" -}}
{{- end -}}
{{- if not (regexMatch "^https://[A-Za-z0-9.-]+$" .Values.configuration.applicationOrigin) -}}
{{- fail "ingress requires an application origin with no path or explicit port" -}}
{{- end -}}
{{- $_ := required "ingress.applicationTlsSecretName is required when ingress is enabled" .Values.ingress.applicationTlsSecretName -}}
{{- $_ := required "ingress.contentTlsSecretName is required when ingress is enabled" .Values.ingress.contentTlsSecretName -}}
{{- end -}}
{{- $_ := include "artifact-server.image" . -}}
{{- end -}}

{{- define "artifact-server.configurationChecksum" -}}
{{- dict "configuration" .Values.configuration "identity" .Values.identity "secretKeys" .Values.secret.keys | toJson | sha256sum -}}
{{- end -}}

{{- define "artifact-server.secretItems" -}}
- key: {{ .Values.secret.keys.apiToken | quote }}
  path: api-token
- key: {{ .Values.secret.keys.databaseUrl | quote }}
  path: database-url
{{- if .Values.secret.keys.s3AccessKeyId }}
- key: {{ .Values.secret.keys.s3AccessKeyId | quote }}
  path: s3-access-key-id
- key: {{ .Values.secret.keys.s3SecretAccessKey | quote }}
  path: s3-secret-access-key
{{- end }}
{{- if .Values.secret.keys.workosApiKey }}
- key: {{ .Values.secret.keys.workosApiKey | quote }}
  path: workos-api-key
{{- end }}
{{- if .Values.secret.keys.oidcClientSecret }}
- key: {{ .Values.secret.keys.oidcClientSecret | quote }}
  path: oidc-client-secret
{{- end }}
{{- end -}}

{{/*
The directory client can read every realm user, so only the directory sync
CronJob receives its settings and secret; serving pods never do.
*/}}
{{- define "artifact-server.directorySyncSecretItems" -}}
- key: {{ .Values.secret.keys.oidcDirectoryClientSecret | quote }}
  path: oidc-directory-client-secret
{{- end -}}

{{- define "artifact-server.directorySyncEnvironment" -}}
- name: ARTIFACT_SERVER_OIDC_DIRECTORY_PROVIDER
  value: {{ default "keycloak" .Values.identity.oidcDirectoryProvider | quote }}
- name: ARTIFACT_SERVER_OIDC_DIRECTORY_CLIENT_ID
  value: {{ .Values.identity.oidcDirectoryClientId | quote }}
- name: ARTIFACT_SERVER_OIDC_DIRECTORY_CLIENT_SECRET_FILE
  value: /run/secrets/artifact-server/oidc-directory-client-secret
{{- end -}}

{{/* Non-empty when the Keycloak directory sync CronJob should exist. */}}
{{- define "artifact-server.directorySyncEnabled" -}}
{{- if .Values.identity.oidcDirectoryClientId -}}true{{- end -}}
{{- end -}}

{{- define "artifact-server.runtimeEnvironment" -}}
- name: ARTIFACT_SERVER_API_TOKEN_FILE
  value: /run/secrets/artifact-server/api-token
- name: ARTIFACT_SERVER_BOOTSTRAP_ADMIN_EMAIL
  value: {{ .Values.configuration.bootstrapAdministratorEmail | quote }}
- name: ARTIFACT_SERVER_CONTENT_DOMAIN
  value: {{ .Values.configuration.contentDomain | quote }}
- name: ARTIFACT_SERVER_DATABASE_URL_FILE
  value: /run/secrets/artifact-server/database-url
{{- if eq .Values.configuration.postgresAuth "rds-iam" }}
- name: ARTIFACT_SERVER_DATABASE_AUTH
  value: "rds-iam"
{{- end }}
- name: ARTIFACT_SERVER_INSTALLATION_ID
  value: {{ .Values.configuration.installationId | quote }}
- name: ARTIFACT_SERVER_ORIGIN
  value: {{ .Values.configuration.applicationOrigin | quote }}
- name: ARTIFACT_SERVER_OBJECT_STORAGE_PROVIDER
  value: {{ .Values.configuration.objectStorage.provider | quote }}
- name: ARTIFACT_SERVER_POSTGRES_MAX_CONNECTIONS
  value: {{ .Values.configuration.postgresPoolSize | quote }}
- name: ARTIFACT_SERVER_READINESS_WITHDRAWAL_MS
  value: {{ .Values.configuration.readinessWithdrawalMilliseconds | quote }}
- name: ARTIFACT_SERVER_REQUEST_LOG_SAMPLE_RATE
  value: {{ .Values.configuration.requestLogSampleRate | quote }}
- name: ARTIFACT_SERVER_SESSION_LIFETIME_HOURS
  value: {{ .Values.configuration.sessionLifetimeHours | quote }}
{{- if eq .Values.configuration.objectStorage.provider "s3" }}
- name: ARTIFACT_SERVER_S3_BUCKET
  value: {{ .Values.configuration.s3.bucket | quote }}
- name: ARTIFACT_SERVER_S3_FORCE_PATH_STYLE
  value: {{ .Values.configuration.s3.forcePathStyle | quote }}
- name: ARTIFACT_SERVER_S3_REGION
  value: {{ .Values.configuration.s3.region | quote }}
{{- else }}
- name: ARTIFACT_SERVER_GCS_BUCKET
  value: {{ .Values.configuration.gcs.bucket | quote }}
- name: ARTIFACT_SERVER_GCS_PROJECT_ID
  value: {{ .Values.configuration.gcs.projectId | quote }}
{{- end }}
- name: ARTIFACT_SERVER_SHUTDOWN_DEADLINE_MS
  value: {{ .Values.configuration.shutdownDeadlineMilliseconds | quote }}
- name: ARTIFACT_SERVER_STAGING_CLEANUP_BATCH_SIZE
  value: {{ .Values.cleanup.batchSize | quote }}
- name: ARTIFACT_SERVER_STAGING_CLEANUP_CONCURRENCY
  value: {{ .Values.cleanup.concurrency | quote }}
- name: ARTIFACT_SERVER_STAGING_CLEANUP_SCHEDULE
  value: "external"
- name: ARTIFACT_SERVER_STAGING_CLEANUP_SETTLE_DELAY_MS
  value: {{ .Values.cleanup.settleDelayMilliseconds | quote }}
{{- if and (eq .Values.configuration.objectStorage.provider "s3") .Values.configuration.s3.endpoint }}
- name: ARTIFACT_SERVER_S3_ENDPOINT
  value: {{ .Values.configuration.s3.endpoint | quote }}
{{- end }}
{{- if .Values.secret.keys.s3AccessKeyId }}
- name: ARTIFACT_SERVER_S3_ACCESS_KEY_ID_FILE
  value: /run/secrets/artifact-server/s3-access-key-id
- name: ARTIFACT_SERVER_S3_SECRET_ACCESS_KEY_FILE
  value: /run/secrets/artifact-server/s3-secret-access-key
{{- end }}
{{- if .Values.identity.oidcIssuer }}
- name: ARTIFACT_SERVER_OIDC_AUTO_ADMIT
  value: {{ .Values.identity.oidcAutoAdmit | quote }}
- name: ARTIFACT_SERVER_OIDC_ALLOWED_EMAIL_DOMAINS
  value: {{ join "," .Values.identity.oidcAllowedEmailDomains | quote }}
{{- if .Values.secret.keys.oidcClientSecret }}
- name: ARTIFACT_SERVER_OIDC_CLIENT_SECRET_FILE
  value: /run/secrets/artifact-server/oidc-client-secret
{{- end }}
- name: ARTIFACT_SERVER_OIDC_CLIENT_ID
  value: {{ .Values.identity.oidcClientId | quote }}
- name: ARTIFACT_SERVER_OIDC_ISSUER
  value: {{ .Values.identity.oidcIssuer | quote }}
{{- if .Values.identity.oidcScopes }}
- name: ARTIFACT_SERVER_OIDC_SCOPES
  value: {{ .Values.identity.oidcScopes | quote }}
{{- end }}
{{- if .Values.identity.oidcSubjectClaim }}
- name: ARTIFACT_SERVER_OIDC_SUBJECT_CLAIM
  value: {{ .Values.identity.oidcSubjectClaim | quote }}
{{- end }}
{{- if .Values.identity.oidcMcpAudience }}
- name: ARTIFACT_SERVER_OIDC_MCP_AUDIENCE
  value: {{ .Values.identity.oidcMcpAudience | quote }}
{{- end }}
{{- if .Values.identity.oidcMcpScopes }}
- name: ARTIFACT_SERVER_OIDC_MCP_SCOPES
  value: {{ .Values.identity.oidcMcpScopes | quote }}
{{- end }}
{{- if .Values.identity.oidcGroupsClaim }}
- name: ARTIFACT_SERVER_OIDC_GROUPS_CLAIM
  value: {{ .Values.identity.oidcGroupsClaim | quote }}
{{- end }}
{{- if .Values.identity.oidcMemberGroups }}
- name: ARTIFACT_SERVER_OIDC_MEMBER_GROUPS
  value: {{ join "," .Values.identity.oidcMemberGroups | quote }}
{{- end }}
{{- if .Values.identity.oidcAdministratorGroups }}
- name: ARTIFACT_SERVER_OIDC_ADMINISTRATOR_GROUPS
  value: {{ join "," .Values.identity.oidcAdministratorGroups | quote }}
{{- end }}
{{- end }}
{{- if .Values.identity.workosClientId }}
- name: ARTIFACT_SERVER_WORKOS_API_KEY_FILE
  value: /run/secrets/artifact-server/workos-api-key
- name: ARTIFACT_SERVER_WORKOS_CLIENT_ID
  value: {{ .Values.identity.workosClientId | quote }}
- name: ARTIFACT_SERVER_WORKOS_ISSUER
  value: {{ .Values.identity.workosIssuer | quote }}
{{- end }}
{{- end -}}

{{/*
Placement for pods that are not the serving Deployment (migration Job, CronJobs, chart test).
Takes (list <root context> [<affinity>]). nodeSelector, tolerations, and priorityClassName follow the
Deployment, because they decide which nodes a pod may run on at all. Affinity does not: it is usually written
against the serving pods' own labels, which these pods share, so each workload sets its own.
*/}}
{{- define "artifact-server.batchPlacement" -}}
{{- $root := index . 0 -}}
{{- $placement := dict -}}
{{- with $root.Values.priorityClassName }}{{- $_ := set $placement "priorityClassName" . }}{{- end -}}
{{- with $root.Values.nodeSelector }}{{- $_ := set $placement "nodeSelector" . }}{{- end -}}
{{- with $root.Values.tolerations }}{{- $_ := set $placement "tolerations" . }}{{- end -}}
{{- if gt (len .) 1 }}{{- with index . 1 }}{{- $_ := set $placement "affinity" . }}{{- end }}{{- end -}}
{{- if $placement }}{{- toYaml $placement -}}{{- end -}}
{{- end -}}
