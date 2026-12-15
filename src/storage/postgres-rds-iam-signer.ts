import {Signer} from "@aws-sdk/rds-signer";

import type {
  RdsIamAuthenticationTarget,
  RdsIamTokenGenerator,
} from "./postgres-iam-auth.js";

/**
 * Sign RDS IAM tokens locally with the AWS default credential provider chain
 * (EKS Pod Identity, IRSA, ECS task role, instance profile, or environment
 * credentials). Signing does not call RDS or any other network service.
 *
 * This is the only file that imports the AWS RDS signer; the rest of the
 * Postgres adapter sees a `RdsIamTokenGenerator`.
 */
export function createRdsIamTokenGenerator(
  target: RdsIamAuthenticationTarget,
): RdsIamTokenGenerator {
  const signer = new Signer({
    hostname: target.hostname,
    port: target.port,
    region: target.region,
    username: target.username,
  });
  return () => signer.getAuthToken();
}
