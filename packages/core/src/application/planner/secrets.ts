const SECRET_PATH_PATTERNS = [
  /(^|\/)\.env(\..+)?$/i,
  /(^|\/)secrets?\./i,
  /\.pem$/i,
  /\.key$/i,
  /id_rsa/i,
  /credentials\.json$/i,
  /(^|\/)auth\.json$/i,
];

const SECRET_CONTENT_PATTERNS = [
  /-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----/,
  /AKIA[0-9A-Z]{16}/,
  /ghp_[A-Za-z0-9]{36}/,
  /xox[baprs]-[A-Za-z0-9-]{10,}/,
  /api[_-]?key\s*[:=]\s*['"]?[A-Za-z0-9_-]{16,}/i,
  /secret\s*[:=]\s*['"]?[A-Za-z0-9_-]{12,}/i,
  /password\s*[:=]\s*['"]?\S+/i,
];

export function isSecretPath(filePath: string): boolean {
  return SECRET_PATH_PATTERNS.some((re) => re.test(filePath.replaceAll("\\", "/")));
}

export function contentMatchesSecret(content: string): boolean {
  return SECRET_CONTENT_PATTERNS.some((re) => re.test(content));
}
