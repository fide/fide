// Adapted from Executor's new-app prompt. See LICENSE.
export function newAppPrompt(input: {
  description: string;
  workspace: string;
  endpoint: string | null;
}) {
  const description = input.description.trim();
  return [
    `Help me build a new Fide app in my "${input.workspace}" workspace.`,
    description ? `What it should do: ${description}` : "Ask me what the app should do.",
    'Start with the Fide app\'s "executor" skill, then follow its "app-authoring" skill. The Fide app\'s slug is "executor". Ask me anything you need, including which accounts the app uses. Then write and deploy it, and help me connect my accounts. Never ask me to paste a key or password into this chat.',
    `If you can't find Fide's tools, stop and tell me. I may need to turn on Full access for this project in Settings → Tools${input.endpoint ? `, or connect you to ${input.endpoint}` : ""}.`,
  ].join("\n\n");
}
