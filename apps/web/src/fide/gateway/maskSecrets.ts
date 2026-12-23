const MASK = "••••••••";
/** A value to hide. `${NAME}` references hold no secret, and a scheme word is not the credential. */
const VALUE = String.raw`(?!\$\{|•|(?:bearer|basic)\s)[^\s&"']+`;
const SECRET_NAME = String.raw`[\w.-]*(?:key|token|secret|password|passwd|auth|credential|cookie)[\w.-]*`;

const RULES = [
  // https://user:password@host
  /(:\/\/)[^\s/@]+(?=@)/g,
  new RegExp(String.raw`(\b(?:bearer|basic)\s+)${VALUE}`, "gi"),
  // --header "X-Anything: value"
  new RegExp(String.raw`((?:--header|-H)[\s=]+["']?[\w-]+:\s*)${VALUE}`, "gi"),
  // API_KEY=value, ?token=value, --api-key=value, Authorization: value
  new RegExp(String.raw`((?:^|[\s?&"'])${SECRET_NAME}\s*[:=]\s*["']?)${VALUE}`, "gi"),
  // --api-key value
  new RegExp(String.raw`((?:^|\s)--?${SECRET_NAME}\s+["']?)(?!-)${VALUE}`, "gi"),
  // Keys passed with nothing naming them: a known prefix, or a long run mixing letters and digits.
  /()\b(?:sk|pk|rk|gh[a-z]|github_pat|xox[a-z]|ph[a-z])[-_][\w-]{12,}/g,
  /()\b(?=\w*\d)(?=\w*[a-z])\w{24,}/gi,
];

/** Hides likely secrets in a server's address or command. It can hide too much, so let people reveal it. */
export function maskSecrets(text: string): string {
  return RULES.reduce((masked, rule) => masked.replace(rule, `$1${MASK}`), text);
}
