export const QLIK_API_KEY_PAYLOAD: {
  aud: string;
  iss: string;
  sub: string;
  subType: string;
  tenantId: string;
  jti: string;
  exp: number;
};

export function qlikApiKeyJwt(overrides?: Record<string, unknown>): string;
