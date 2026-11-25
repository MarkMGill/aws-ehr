import dotenv from 'dotenv';

dotenv.config();

export const config = {
  port: Number(process.env.PORT ?? 4000),
  databaseUrl:
    process.env.DATABASE_URL ?? 'postgresql://ehr:ehrpass@localhost:5432/ehr',
  databaseSsl: process.env.DATABASE_SSL === 'true',
  // S3 lives in this AWS region. Credentials are resolved separately by the SDK
  // from the AWS profile/role; Cognito's client secret is not an AWS credential.
  // An empty bucket lets the app run while uploads return a setup/unavailable error.
  awsRegion: process.env.AWS_REGION ?? 'us-east-2',
  documentsBucket: process.env.S3_DOCUMENTS_BUCKET ?? '',
  cognitoUserPoolId: process.env.COGNITO_USER_POOL_ID ?? 'us-east-2_mFzgDiirM',
  cognitoClientId: process.env.COGNITO_CLIENT_ID ?? '6k2due58lgrstqapb93q2rpcsf',
};
